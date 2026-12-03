// Sensitivity probe for token-radar-01 (NOT part of the graded entry:
// main.ts never imports it and it is never copied to /output).
//
//   node scripts/sensitivity.mjs [--input <snapshot.json>]
//
// Re-runs lib/model.ts on the sealed snapshot with one knob varied at a
// time and reports how the board moves: top-10 overlap (and how many of
// the baseline top 10 survive in the variant top 20), top-20 overlap,
// rank 1, and Spearman rho over all 198 rows. The acceptance bar, from
// MODEL-NOTES.md, is that a single-knob move keeps the top 10 (10/10)
// with rho >= 0.99; the one sensitive knob is the sector fallback, where
// letting a single peer price a sector collapses the board.
import { readFileSync } from 'node:fs';
import {
  parseSnapshot,
  comparables,
  impliedValue,
  passesBoardGate,
  MODEL,
} from '../lib/model.ts';

const arg = (name, fallback) => {
  const at = process.argv.indexOf(`--${name}`);
  if (at >= 0 && at + 1 < process.argv.length) return process.argv[at + 1];
  const eq = process.argv.find((a) => a.startsWith(`--${name}=`));
  return eq === undefined ? fallback : eq.slice(name.length + 3);
};
const snapFile = arg(
  'input',
  new URL('../../token-radar-01-kit/input/snapshot.json', import.meta.url).pathname,
);
const snapshot = parseSnapshot(readFileSync(snapFile, 'utf8'));

const r4 = (n) => Math.round(n * 1e4) / 1e4;
const medianOf = (vs) => {
  const s = [...vs].sort((a, b) => a - b);
  const m = Math.floor(s.length / 2);
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
};

// Rank the board under one model + comparables table: every protocol
// that passes the board gate, priced and sorted by implied value.
function rankBoard(snapshot, model, table) {
  const rows = [];
  for (const p of snapshot.protocols) {
    if (!passesBoardGate(p)) continue;
    const v = impliedValue(p, snapshot.as_of, table, model);
    rows.push({ slug: p.slug, name: p.name, implied: v.implied });
  }
  rows.sort((a, b) => b.implied - a.implied || (a.name < b.name ? -1 : 1));
  return rows;
}

// Spearman rank correlation over the whole board (no ties in implied
// value, so the textbook difference-of-ranks form applies).
function spearman(baseline, variant) {
  const baseRank = new Map(baseline.map((r, i) => [r.slug, i + 1]));
  const varRank = new Map(variant.map((r, i) => [r.slug, i + 1]));
  let sumSq = 0;
  for (const [slug, br] of baseRank) {
    const d = br - varRank.get(slug);
    sumSq += d * d;
  }
  const n = baseline.length;
  return 1 - (6 * sumSq) / (n * (n * n - 1));
}

const baselineTable = comparables(snapshot, MODEL);
const baseline = rankBoard(snapshot, MODEL, baselineTable);
const baseTop10 = new Set(baseline.slice(0, 10).map((r) => r.slug));
const baseTop20 = new Set(baseline.slice(0, 20).map((r) => r.slug));
console.log(
  `baseline: ${baseline.length} rows, rank 1 ${baseline[0].name} $${baseline[0].implied.toLocaleString('en-US')}`,
);

// One variant: a model override, and optionally a comparables table with
// per-category multiples replaced. Returns the headline numbers.
function runVariant(name, modelOverride, tableOverride) {
  const model = { ...MODEL, ...modelOverride };
  const table = tableOverride ?? comparables(snapshot, model);
  const rows = rankBoard(snapshot, model, table);
  const top10 = rows.slice(0, 10);
  const top20 = rows.slice(0, 20);
  return {
    name,
    top10: top10.filter((r) => baseTop10.has(r.slug)).length,
    inTop20: top20.filter((r) => baseTop10.has(r.slug)).length,
    top20: top20.filter((r) => baseTop20.has(r.slug)).length,
    rank1: top10[0].name,
    rho: spearman(baseline, rows),
  };
}

// A comparables table with per-category multiples replaced by blend(e, cat).
// The table is copied, never mutated, so the baseline stays intact.
function blendedTable(base, blend) {
  const byCategory = new Map();
  for (const [cat, e] of base.byCategory) {
    byCategory.set(cat, { ...e, multiple: blend(e, cat) });
  }
  return { global: base.global, rawGlobalMedian: base.rawGlobalMedian, byCategory };
}

// Hierarchical shrinkage (v6): a thin sector's multiple is a blend of its
// own raw median and the global median, weighted by peer count. Applied
// to thin sectors only unless pooled is set, in which case every sector
// is shrunk toward the global.
function shrinkTable(base, k, pooled) {
  const g = base.global;
  return blendedTable(base, (e) => {
    if (!pooled && e.peers >= MODEL.min_peers) return e.multiple;
    return r4((e.peers * e.rawMedian + k * g) / (e.peers + k));
  });
}

// Winsorized peer medians (v6): every tokenized peer's raw ratio capped
// at capMult x the global median, then the sector median recomputed from
// the capped ratios. The cap sits above every sector median on this
// snapshot, so the medians — and the board — should not move at all.
function winsorizedMedians(snapshot, capMult) {
  const cap = capMult * baselineTable.global;
  const byCat = new Map();
  for (const p of snapshot.protocols) {
    if (p.mcap_usd === null || p.mcap_usd <= 0 || p.tvl_usd <= 0) continue;
    const ratio = p.mcap_usd / p.tvl_usd;
    if (!Number.isFinite(ratio) || ratio <= 0) continue;
    if (p.category === null) continue;
    const l = byCat.get(p.category) ?? [];
    l.push(Math.min(ratio, cap));
    byCat.set(p.category, l);
  }
  const med = new Map();
  for (const [cat, rs] of byCat) med.set(cat, medianOf(rs));
  return med;
}

function winsorizeTable(base, capMult, shrinkK) {
  const med = winsorizedMedians(snapshot, capMult);
  const g = base.global;
  return blendedTable(base, (e, cat) => {
    const w = med.get(cat);
    if (w === undefined) return e.multiple;
    if (shrinkK === undefined) {
      // Pure winsorize: only sectors priced off their own peers move,
      // and none of them does — the cap is above every sector median.
      return e.peers >= MODEL.min_peers ? r4(w) : e.multiple;
    }
    // Winsorize + shrink: the capped median is the blend's sector end.
    return e.peers >= MODEL.min_peers
      ? r4(w)
      : r4((e.peers * w + shrinkK * g) / (e.peers + shrinkK));
  });
}

// ---- Variants (MODEL-NOTES.md tables, v1 + v6) ----
// Expected numbers are the recorded ones; the checks below allow a small
// rho tolerance because the v1 table was measured on the uncapped model
// and this probe runs the capped one (v2 note: same picture, joint 10/10
// rho 0.9994, category-only rho 0.5374).
const variants = [
  // Single-knob moves (v1 table): damp, growth, maturity.
  { name: 'damp exponent -0.10', model: { damp_exponent: -0.1 }, expect: { top10: 10, rho: 0.9995 } },
  { name: 'damp exponent -0.20', model: { damp_exponent: -0.2 }, expect: { top10: 10, rho: 0.9999 } },
  { name: 'damp exponent -0.25', model: { damp_exponent: -0.25 }, expect: { top10: 10, rho: 0.9999 } },
  { name: 'growth weight 0.20', model: { growth_weight: 0.2 }, expect: { top10: 10, rho: 0.9995 } },
  { name: 'growth weight 0.50', model: { growth_weight: 0.5 }, expect: { top10: 10, rho: 0.9995 } },
  { name: 'maturity days 730', model: { maturity_days: 730 }, expect: { top10: 10, rho: 1.0 } },
  { name: 'maturity days 1460', model: { maturity_days: 1460 }, expect: { top10: 10, rho: 1.0 } },
  { name: 'maturity floor 0.45 (span 0.55)', model: { maturity_floor: 0.45, maturity_span: 0.55 }, expect: { top10: 10, rho: 0.9997 } },
  { name: 'maturity floor 0.65 (span 0.35)', model: { maturity_floor: 0.65, maturity_span: 0.35 }, expect: { top10: 10, rho: 0.9998 } },
  // The sector fallback (v1 table): the sensitive knob.
  { name: 'fallback: category-only (min_peers 1)', model: { min_peers: 1 }, expect: { top10: 4, rho: 0.5374 } },
  { name: 'fallback: min_peers 3', model: { min_peers: 3 }, expect: { top10: 9, rho: 0.9944 } },
  { name: 'fallback: min_peers 4', model: { min_peers: 4 }, expect: { top10: 9, rho: 0.9953 } },
  { name: 'fallback: min_peers 6', model: { min_peers: 6 }, expect: { top10: 10, rho: 1.0 } },
  { name: 'fallback: min_peers 8', model: { min_peers: 8 }, expect: { top10: 9, rho: 0.9873 } },
  { name: 'fallback: always global (min_peers 1e9)', model: { min_peers: 1e9 }, expect: { top10: 9, rho: 0.9652 } },
  { name: 'fallback: pooled, shrink to global (k=5)', model: { min_peers: 1 }, table: shrinkTable(baselineTable, 5, true), expect: { top10: 6, rho: 0.8635 } },
  // All four knobs at once.
  { name: 'joint: damp -0.20 + growth 0.50 + floor 0.45 + days 730', model: { damp_exponent: -0.2, growth_weight: 0.5, maturity_floor: 0.45, maturity_span: 0.55, maturity_days: 730 }, expect: { top10: 10, rho: 0.9994 } },
  // Hierarchical shrinkage, thin sectors only (v6 table).
  { name: 'shrink thin only k=1', model: { min_peers: 1 }, table: shrinkTable(baselineTable, 1, false), expect: { top10: 4, rho: 0.7199 } },
  { name: 'shrink thin only k=2', model: { min_peers: 1 }, table: shrinkTable(baselineTable, 2, false), expect: { top10: 4, rho: 0.7815 } },
  { name: 'shrink thin only k=5', model: { min_peers: 1 }, table: shrinkTable(baselineTable, 5, false), expect: { top10: 6, rho: 0.8704 } },
  { name: 'shrink thin only k=10', model: { min_peers: 1 }, table: shrinkTable(baselineTable, 10, false), expect: { top10: 7, rho: 0.9267 } },
  { name: 'shrink thin only k=50', model: { min_peers: 1 }, table: shrinkTable(baselineTable, 50, false), expect: { top10: 8, rho: 0.9784 } },
  // Winsorizing peer ratios (v6 table).
  { name: 'winsorize peers at 5x global', model: {}, table: winsorizeTable(baselineTable, 5), expect: { top10: 10, rho: 1.0 } },
  { name: 'winsorize peers at 10x global', model: {}, table: winsorizeTable(baselineTable, 10), expect: { top10: 10, rho: 1.0 } },
  { name: 'winsorize 5x + shrink thin k=5', model: { min_peers: 1 }, table: winsorizeTable(baselineTable, 5, 5), expect: { top10: 8, rho: 0.9598 } },
  { name: 'winsorize 10x + shrink thin k=5', model: { min_peers: 1 }, table: winsorizeTable(baselineTable, 10, 5), expect: { top10: 7, rho: 0.9123 } },
  // Median-age imputation (v6 table).
  { name: 'unknown age = median age 677d (was 180d)', model: { unknown_age_days: 677 }, expect: { top10: 10, rho: 0.9999 } },
];

const results = [];
for (const v of variants) {
  results.push({ ...runVariant(v.name, v.model, v.table), expect: v.expect });
}

const pad = (s, n) => String(s).padEnd(n);
console.log('');
console.log(`${pad('Variant', 52)} ${pad('Top-10', 12)} ${pad('Top-20', 7)} ${pad('Rank 1', 28)} rho`);
for (const r of results) {
  console.log(
    `${pad(r.name, 52)} ${pad(`${r.top10}/10 (${r.inTop20} in top 20)`, 12)} ${pad(`${r.top20}/20`, 7)} ${pad(r.rank1, 28)} ${r.rho.toFixed(4)}`,
  );
}

// ---- Acceptance: the conclusions MODEL-NOTES.md records ----
let failures = 0;
const check = (label, ok, detail = '') => {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}${detail ? ` — ${detail}` : ''}`);
  if (!ok) failures++;
};
const close = (a, b, tol) => Math.abs(a - b) <= tol;
for (const r of results) {
  const topOk = r.top10 === r.expect.top10;
  const rhoOk = close(r.rho, r.expect.rho, 0.002);
  check(
    `${r.name}: top-10 ${r.expect.top10}/10, rho ~${r.expect.rho.toFixed(4)}`,
    topOk && rhoOk,
    `got ${r.top10}/10, rho ${r.rho.toFixed(4)}`,
  );
}
// The headline bar, stated on its own: single-knob moves keep the top 10
// with rho >= 0.99; the fallback is the one sensitive knob.
const singleKnob = results.slice(0, 9);
check(
  'single-knob moves keep the top 10 (10/10) with rho >= 0.99',
  singleKnob.every((r) => r.top10 === 10 && r.rho >= 0.99),
  singleKnob.map((r) => `${r.rho.toFixed(4)}`).join(', '),
);
const catOnly = results.find((r) => r.name.startsWith('fallback: category-only'));
check(
  'category-only collapses the board (4/10, rho ~0.54)',
  catOnly.top10 === 4 && catOnly.rho < 0.6,
  `got ${catOnly.top10}/10, rho ${catOnly.rho.toFixed(4)}`,
);
const joint = results.find((r) => r.name.startsWith('joint:'));
check(
  'joint move keeps the top 10 (10/10) with rho >= 0.99',
  joint.top10 === 10 && joint.rho >= 0.99,
  `got ${joint.top10}/10, rho ${joint.rho.toFixed(4)}`,
);
const shrinkBest = results.filter((r) => r.name.startsWith('shrink thin only'));
check(
  'every shrinkage fails the bar (<9/10 or rho < 0.99)',
  shrinkBest.every((r) => r.top10 < 9 || r.rho < 0.99),
  `best shrink: ${Math.max(...shrinkBest.map((r) => r.top10))}/10, rho ${Math.max(...shrinkBest.map((r) => r.rho)).toFixed(4)}`,
);

if (failures > 0) {
  console.log(`${failures} check(s) FAILED`);
  process.exit(1);
}
console.log('all sensitivity checks passed');
