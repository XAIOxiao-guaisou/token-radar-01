// Sensitivity probe for token-radar-01 (NOT part of the graded entry:
// main.ts never imports it and it is never copied to /output).
//
// Re-runs lib/model.ts on the sealed snapshot with one knob varied at a
// time and reports how the board moves. Baseline is the shipped model
// (v2: maturity capped at 1.00). Two tables, matching MODEL-NOTES.md:
//
//   1. single-knob variants — damp, growth, maturity, fallback size;
//   2. section 6 — the fallback alternatives the v6 audit rejected
//      (hierarchical shrinkage, winsorizing peer ratios, median age).
//
// For each variant: top-10 = baseline top 10 still in the variant top 10
// (and in its top 20); top-20 = baseline top 20 still in the variant top
// 20; rho = Spearman rank correlation over all 198 rows.
//
//   node scripts/sensitivity.mjs [--snapshot <snapshot.json>]
import { readFileSync } from 'node:fs';
import {
  buildRadar, comparables, impliedValue, medianOf, MODEL,
  parseSnapshot, round4, tokenizedPeers,
} from '../lib/model.ts';

const flagValue = (name, fallback) => {
  const argv = process.argv.slice(2);
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === `--${name}` && i + 1 < argv.length) return argv[i + 1];
    const prefix = `--${name}=`;
    if (argv[i].startsWith(prefix)) return argv[i].slice(prefix.length);
  }
  return fallback;
};
const snapPath = flagValue(
  'snapshot',
  new URL('../../token-radar-01-kit/input/snapshot.json', import.meta.url).pathname,
);
const snapshot = parseSnapshot(readFileSync(snapPath, 'utf8'));
const baseline = buildRadar(snapshot, MODEL).board;
const baseSlugs = baseline.map((r) => r.slug);
const baseTop10 = new Set(baseSlugs.slice(0, 10));
const baseTop20 = new Set(baseSlugs.slice(0, 20));
const baseValues = baseline.map((r) => r.implied_value_usd);
const protocolsBySlug = new Map(snapshot.protocols.map((p) => [p.slug, p]));

// Average ranks, 1 = largest value; tied values share the average rank.
function ranksOf(values) {
  const order = values.map((v, i) => [v, i]).sort((a, b) => b[0] - a[0]);
  const ranks = new Array(values.length);
  let i = 0;
  while (i < order.length) {
    let j = i;
    while (j + 1 < order.length && order[j + 1][0] === order[i][0]) j++;
    const avg = (i + j) / 2 + 1;
    for (let k = i; k <= j; k++) ranks[order[k][1]] = avg;
    i = j + 1;
  }
  return ranks;
}
function pearson(xs, ys) {
  const n = xs.length;
  const mx = xs.reduce((a, b) => a + b, 0) / n;
  const my = ys.reduce((a, b) => a + b, 0) / n;
  let sxy = 0;
  let sxx = 0;
  let syy = 0;
  for (let i = 0; i < n; i++) {
    const dx = xs[i] - mx;
    const dy = ys[i] - my;
    sxy += dx * dy;
    sxx += dx * dx;
    syy += dy * dy;
  }
  return sxy / Math.sqrt(sxx * syy);
}

// Score one variant board against the baseline. `rows` is one entry per
// baseline row, in baseline order: { slug, name, value }.
function scoreVariant(rows) {
  const sorted = [...rows].sort((a, b) => b.value - a.value || (a.name < b.name ? -1 : 1));
  const top10 = sorted.slice(0, 10);
  const top20 = sorted.slice(0, 20);
  const rho = pearson(ranksOf(baseValues), ranksOf(rows.map((r) => r.value)));
  return {
    top10: top10.filter((r) => baseTop10.has(r.slug)).length,
    top10in20: top20.filter((r) => baseTop10.has(r.slug)).length,
    top20: top20.filter((r) => baseTop20.has(r.slug)).length,
    rank1: sorted[0].name,
    rho,
  };
}
function variantByModel(patch) {
  const board = buildRadar(snapshot, { ...MODEL, ...patch }).board;
  const bySlug = new Map(board.map((r) => [r.slug, r.implied_value_usd]));
  // Keep baseline order: rho compares the same row's two ranks.
  return scoreVariant(baseline.map((r) => ({ slug: r.slug, name: r.name, value: bySlug.get(r.slug) })));
}
function variantByTable(table, model = MODEL) {
  const rows = baseline.map((r) => {
    const v = impliedValue(protocolsBySlug.get(r.slug), snapshot.as_of, table, model);
    return { slug: r.slug, name: r.name, value: v.implied };
  });
  return scoreVariant(rows);
}
function cloneTable(t) {
  const byCategory = new Map();
  for (const [cat, e] of t.byCategory) {
    byCategory.set(cat, { ...e, ratios: e.ratios.map((r) => ({ ...r })) });
  }
  return { global: t.global, rawGlobalMedian: t.rawGlobalMedian, byCategory };
}

// A shrunken multiple blends a sector's own median with the global one:
// (peers x sector median + k x global) / (peers + k). `thinOnly` blends
// only sectors below the 5-peer guard; otherwise every sector is blended.
// `fromMultiple` blends from the entry's current multiple (used after a
// winsorize pass); otherwise from the sector's raw median.
function shrinkTable(k, thinOnly, fromMultiple = false) {
  const t = cloneTable(comparables(snapshot, MODEL));
  for (const [, e] of t.byCategory) {
    if (thinOnly && e.peers >= MODEL.min_peers) continue;
    const sector = fromMultiple ? e.multiple : e.rawMedian;
    e.multiple = round4((e.peers * sector + k * t.global) / (e.peers + k));
  }
  return t;
}
// Winsorizing caps every peer ratio at capX x the global median before the
// sector medians are taken, so one extreme peer cannot lift a sector.
function winsorizeTable(capX) {
  const t = cloneTable(comparables(snapshot, MODEL));
  const cap = capX * t.global;
  const all = tokenizedPeers(snapshot, MODEL).map((p) => Math.min(p.raw, cap));
  t.global = round4(medianOf(all));
  for (const [, e] of t.byCategory) {
    e.multiple = round4(medianOf(e.ratios.map((r) => Math.min(r.raw, cap))));
  }
  return t;
}
function winsorizeShrinkTable(capX, k) {
  const t = winsorizeTable(capX);
  for (const [, e] of t.byCategory) {
    if (e.peers >= MODEL.min_peers) continue;
    e.multiple = round4((e.peers * e.multiple + k * t.global) / (e.peers + k));
  }
  return t;
}

const fmt = (s) => `${s.top10}/10 (${s.top10in20} in top 20)`;
const line = (label, s) =>
  `${label.padEnd(44)} ${fmt(s).padEnd(18)} ${String(s.top20).padEnd(5)}/20  ${s.rank1.padEnd(26)} ${s.rho.toFixed(4)}`;
const header = `${'Variant'.padEnd(44)} ${'Top-10'.padEnd(18)} Top-20  Rank 1${' '.repeat(20)} rho`;

console.log('Baseline: rank 1 Steakhouse Financial $479,300,901 (198 rows)');
console.log(`\n${header}`);
const knobVariants = [
  ['damp exponent -0.10', () => variantByModel({ damp_exponent: -0.10 })],
  ['damp exponent -0.20', () => variantByModel({ damp_exponent: -0.20 })],
  ['damp exponent -0.25', () => variantByModel({ damp_exponent: -0.25 })],
  ['growth weight 0.20', () => variantByModel({ growth_weight: 0.20 })],
  ['growth weight 0.50', () => variantByModel({ growth_weight: 0.50 })],
  ['maturity days 730', () => variantByModel({ maturity_days: 730 })],
  ['maturity days 1460', () => variantByModel({ maturity_days: 1460 })],
  ['maturity floor 0.45 (span 0.55)', () => variantByModel({ maturity_floor: 0.45, maturity_span: 0.55 })],
  ['maturity floor 0.65 (span 0.35)', () => variantByModel({ maturity_floor: 0.65, maturity_span: 0.35 })],
  ['fallback: category-only (min_peers 1)', () => variantByModel({ min_peers: 1 })],
  ['fallback: min_peers 3', () => variantByModel({ min_peers: 3 })],
  ['fallback: min_peers 4', () => variantByModel({ min_peers: 4 })],
  ['fallback: min_peers 6', () => variantByModel({ min_peers: 6 })],
  ['fallback: min_peers 8', () => variantByModel({ min_peers: 8 })],
  ['fallback: always global (min_peers 1e9)', () => variantByModel({ min_peers: 1e9 })],
  ['fallback: pooled, shrink to global (k=5)', () => variantByTable(shrinkTable(5, false), { ...MODEL, min_peers: 1 })],
  ['joint: damp -0.20 + growth 0.50 + floor 0.45 + days 730', () => variantByModel({ damp_exponent: -0.20, growth_weight: 0.50, maturity_floor: 0.45, maturity_span: 0.55, maturity_days: 730 })],
];
const knobResults = [];
for (const [label, run] of knobVariants) {
  const s = run();
  knobResults.push([label, s]);
  console.log(line(label, s));
}

console.log(`\nSection 6 — fallback alternatives (v6 audit)`);
console.log(header);
const altVariants = [
  ['shrink thin only k=1', () => variantByTable(shrinkTable(1, true), { ...MODEL, min_peers: 1 })],
  ['shrink thin only k=2', () => variantByTable(shrinkTable(2, true), { ...MODEL, min_peers: 1 })],
  ['shrink thin only k=5', () => variantByTable(shrinkTable(5, true), { ...MODEL, min_peers: 1 })],
  ['shrink thin only k=10', () => variantByTable(shrinkTable(10, true), { ...MODEL, min_peers: 1 })],
  ['shrink thin only k=50', () => variantByTable(shrinkTable(50, true), { ...MODEL, min_peers: 1 })],
  ['winsorize peers at 5x global', () => variantByTable(winsorizeTable(5))],
  ['winsorize peers at 10x global', () => variantByTable(winsorizeTable(10))],
  ['winsorize 5x + shrink thin k=5', () => variantByTable(winsorizeShrinkTable(5, 5), { ...MODEL, min_peers: 1 })],
  ['winsorize 10x + shrink thin k=5', () => variantByTable(winsorizeShrinkTable(10, 5), { ...MODEL, min_peers: 1 })],
  ['unknown age = median age 677d (was 180d)', () => variantByModel({ unknown_age_days: 677 })],
];
const altResults = [];
for (const [label, run] of altVariants) {
  const s = run();
  altResults.push([label, s]);
  console.log(line(label, s));
}

// Conclusions — the decisions recorded in MODEL-NOTES.md. The bar for a
// surviving variant is top-10 >= 9/10 and rho >= 0.99.
const byLabel = new Map([...knobResults, ...altResults]);
const conclusions = [];
const assert = (name, ok, detail) => {
  conclusions.push([name, ok, detail]);
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name} — ${detail}`);
};
console.log('\nConclusions');
const singleKnob = knobResults.slice(0, 9);
assert(
  'single-knob moves leave the top 10 untouched (10/10, rho >= 0.99)',
  singleKnob.every(([, s]) => s.top10 === 10 && s.rho >= 0.99),
  singleKnob.map(([, s]) => `${s.top10}/10 rho ${s.rho.toFixed(4)}`).join(', '),
);
assert(
  'joint move of all four knobs keeps 9+/10 and rho >= 0.99',
  byLabel.get('joint: damp -0.20 + growth 0.50 + floor 0.45 + days 730').top10 >= 9 &&
    byLabel.get('joint: damp -0.20 + growth 0.50 + floor 0.45 + days 730').rho >= 0.99,
  fmt(byLabel.get('joint: damp -0.20 + growth 0.50 + floor 0.45 + days 730')),
);
assert(
  'min_peers 5 and 6 build identical boards',
  byLabel.get('fallback: min_peers 6').top10 === 10 &&
    byLabel.get('fallback: min_peers 6').top20 === 20 &&
    byLabel.get('fallback: min_peers 6').rho === 1,
  fmt(byLabel.get('fallback: min_peers 6')),
);
assert(
  'category-only collapses the board (rank 1 flips, rho < 0.6)',
  byLabel.get('fallback: category-only (min_peers 1)').top10 <= 5 &&
    byLabel.get('fallback: category-only (min_peers 1)').rho < 0.6 &&
    byLabel.get('fallback: category-only (min_peers 1)').rank1 === 'Polymarket International',
  fmt(byLabel.get('fallback: category-only (min_peers 1)')),
);
assert(
  'hierarchical shrinkage fails the bar at every k',
  altResults.slice(0, 5).every(([, s]) => s.top10 <= 8 && s.rho < 0.99),
  altResults.slice(0, 5).map(([, s]) => `${s.top10}/10 rho ${s.rho.toFixed(4)}`).join(', '),
);
assert(
  'winsorizing peer ratios is a no-op (10/10, rho 1.0000)',
  altResults.slice(5, 7).every(([, s]) => s.top10 === 10 && s.rho === 1),
  altResults.slice(5, 7).map(([, s]) => fmt(s)).join(', '),
);
assert(
  'winsorize + shrinkage still fails the bar',
  altResults.slice(7, 9).every(([, s]) => s.top10 <= 8),
  altResults.slice(7, 9).map(([, s]) => fmt(s)).join(', '),
);
assert(
  'median-age imputation passes the bar (10/10, rho >= 0.999)',
  byLabel.get('unknown age = median age 677d (was 180d)').top10 === 10 &&
    byLabel.get('unknown age = median age 677d (was 180d)').rho >= 0.999,
  fmt(byLabel.get('unknown age = median age 677d (was 180d)')),
);

if (conclusions.some(([, ok]) => !ok)) {
  console.log(`${conclusions.filter(([, ok]) => !ok).length} conclusion(s) FAILED`);
  process.exit(1);
}
console.log('all conclusions hold');
