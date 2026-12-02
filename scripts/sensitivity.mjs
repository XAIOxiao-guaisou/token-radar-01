// Sensitivity probe for the radar-2 comparables model (NOT part of the
// graded entry: main.ts never imports this file, and it is never copied to
// /output. It re-runs lib/model.ts against the sealed snapshot with one
// knob varied at a time and reports how much the board moves.
//
//   node scripts/sensitivity.mjs [--input <snapshot.json>]
//
// Metrics per variant, all against the baseline board built from MODEL:
//   top10  how many of the baseline top 10 stay in the variant top 10
//          (and, in brackets, how many stay in the top 20)
//   top20  how many of the baseline top 20 stay in the variant top 20
//   rank1  the variant's rank-1 protocol
//   rho    Spearman rank correlation of the full 198-row ranking
import { readFileSync } from 'node:fs';
import {
  buildBoard,
  comparables,
  impliedValue,
  isRankable,
  MODEL,
  parseSnapshot,
} from '../lib/model.ts';

const inputArg = process.argv.indexOf('--input');
const inputFile =
  inputArg >= 0 && inputArg + 1 < process.argv.length
    ? process.argv[inputArg + 1]
    : new URL(
        '../../token-radar-01-kit/input/snapshot.json',
        import.meta.url,
      ).pathname;
const snapshot = parseSnapshot(readFileSync(inputFile, 'utf8'));

function rankMap(board) {
  return new Map(board.map((r) => [r.slug, r.rank]));
}

function spearman(base, variant) {
  const rb = rankMap(base);
  const rv = rankMap(variant);
  const slugs = base.map((r) => r.slug);
  const n = slugs.length;
  const mb = (n + 1) / 2;
  let num = 0;
  let db = 0;
  let dv = 0;
  for (const s of slugs) {
    const a = rb.get(s) - mb;
    const c = rv.get(s) - mb;
    num += a * c;
    db += a * a;
    dv += c * c;
  }
  return num / Math.sqrt(db * dv);
}

function report(label, base, variant) {
  const top10 = base.slice(0, 10).map((r) => r.slug);
  const top20 = base.slice(0, 20).map((r) => r.slug);
  const v10 = new Set(variant.slice(0, 10).map((r) => r.slug));
  const v20 = new Set(variant.slice(0, 20).map((r) => r.slug));
  const in10 = top10.filter((s) => v10.has(s)).length;
  const in10in20 = top10.filter((s) => v20.has(s)).length;
  const in20 = top20.filter((s) => v20.has(s)).length;
  return {
    label,
    top10: `${in10}/10 (in top 20: ${in10in20}/10)`,
    top20: `${in20}/20`,
    rank1: variant[0].name,
    rho: spearman(base, variant).toFixed(4),
  };
}

/** A board scored from an explicit comparables table (for fallback modes). */
function boardWithTable(table, model = MODEL) {
  const index = new Map(snapshot.protocols.map((p) => [p.slug, p]));
  const chosen = new Map();
  for (const slug of snapshot.watchlist) {
    const p = index.get(slug);
    if (p !== undefined) chosen.set(slug, p);
  }
  for (const p of snapshot.protocols) {
    if (!chosen.has(p.slug) && isRankable(p)) chosen.set(p.slug, p);
  }
  const scored = [...chosen.values()].map((p) => ({
    slug: p.slug,
    name: p.name,
    implied: impliedValue(p, snapshot.as_of, table, model).implied,
  }));
  scored.sort(
    (a, b) => b.implied - a.implied || (a.slug < b.slug ? -1 : 1),
  );
  return scored.map((s, i) => ({ rank: i + 1, slug: s.slug, name: s.name }));
}

const base = buildBoard(snapshot);
console.log(
  `baseline: ${base.length} rows, rank 1 ${base[0].name} $${base[0].implied_value_usd.toLocaleString('en-US')}`,
);
console.log(`top 10: ${base.slice(0, 10).map((r) => r.name).join(' | ')}`);

const variants = [];
const withModel = (label, override) =>
  variants.push([label, buildBoard(snapshot, { ...MODEL, ...override })]);

// 1. Size damp exponent (baseline -0.15).
for (const e of [-0.1, -0.2, -0.25]) {
  withModel(`damp exponent ${e}`, { damp_exponent: e });
}
// 2. Growth weight (baseline 0.35).
for (const w of [0.2, 0.5]) {
  withModel(`growth weight ${w}`, { growth_weight: w });
}
// 3. Maturity curve: age cap / denominator (baseline 1095) and floor
//    (baseline 0.55, span 0.45).
for (const d of [730, 1460]) {
  withModel(`maturity days ${d}`, { maturity_days: d });
}
withModel('maturity floor 0.45 (span 0.55)', {
  maturity_floor: 0.45,
  maturity_span: 0.55,
});
withModel('maturity floor 0.65 (span 0.35)', {
  maturity_floor: 0.65,
  maturity_span: 0.35,
});
// 4. Sector-multiple fallback (baseline: category median if >=5 peers,
//    else the global median).
variants.push([
  'fallback: category-only (min_peers 1)',
  buildBoard(snapshot, { ...MODEL, min_peers: 1 }),
]);
for (const n of [3, 4, 6, 8]) {
  variants.push([
    `fallback: min_peers ${n}`,
    buildBoard(snapshot, { ...MODEL, min_peers: n }),
  ]);
}
variants.push([
  'fallback: always global (min_peers 1e9)',
  buildBoard(snapshot, { ...MODEL, min_peers: 1000000000 }),
]);
{
  // Pooled (shrunk) multiple: (peers * category median + 5 * global) /
  // (peers + 5). A thin sector leans on the global median instead of
  // either taking its own noisy median or discarding it entirely.
  const cat = comparables(snapshot, { ...MODEL, min_peers: 1 });
  const pooled = new Map();
  for (const [c, v] of cat.byCategory) {
    pooled.set(c, {
      multiple:
        (v.peers * v.multiple + 5 * cat.global) / (v.peers + 5),
      peers: v.peers,
    });
  }
  variants.push([
    'fallback: pooled (shrink to global, k=5)',
    boardWithTable({ global: cat.global, byCategory: pooled }),
  ]);
}
// 5. Joint move: every knob pushed the same way at once.
variants.push([
  'joint: damp -0.20 + growth 0.50 + maturity floor 0.45 + days 730',
  buildBoard(snapshot, {
    ...MODEL,
    damp_exponent: -0.2,
    growth_weight: 0.5,
    maturity_floor: 0.45,
    maturity_span: 0.55,
    maturity_days: 730,
  }),
]);
// 6. v6 candidates (2026-12-01): hierarchical shrinkage and winsorizing.
//    tableWith rebuilds the comparables table with two options:
//      winsorCap  cap every peer ratio at winsorCap x the global median
//                 before taking medians (the median itself is untouched
//                 unless it sits above the cap).
//      shrinkK    blend a category's own median toward the global median
//                 with weight peers / (peers + k); shrinkThinOnly limits
//                 the blend to categories below min_peers, so a sector with
//                 enough peers still sets its own price.
function tableWith({ winsorCap = null, shrinkK = null, shrinkThinOnly = true } = {}) {
  const med = (vs) => {
    const s = [...vs].sort((a, b) => a - b);
    const m = Math.floor(s.length / 2);
    return s.length % 2 === 1 ? s[m] : (s[m - 1] + s[m]) / 2;
  };
  const byCategory = new Map();
  const all = [];
  for (const p of snapshot.protocols) {
    if (p.mcap_usd === null || p.mcap_usd <= 0 || p.tvl_usd <= 0) continue;
    const ratio = p.mcap_usd / p.tvl_usd;
    if (!Number.isFinite(ratio) || ratio <= 0) continue;
    all.push(ratio);
    if (p.category !== null) {
      const list = byCategory.get(p.category) ?? [];
      list.push(ratio);
      byCategory.set(p.category, list);
    }
  }
  const global = med(all);
  const out = new Map();
  for (const [cat, ratios] of byCategory) {
    const rs =
      winsorCap === null
        ? ratios
        : ratios.map((r) => Math.min(r, winsorCap * global));
    const catMed = med(rs);
    let multiple;
    if (rs.length >= MODEL.min_peers) {
      multiple =
        shrinkK === null || shrinkThinOnly
          ? catMed
          : (rs.length * catMed + shrinkK * global) / (rs.length + shrinkK);
    } else {
      multiple =
        shrinkK === null
          ? global
          : (rs.length * catMed + shrinkK * global) / (rs.length + shrinkK);
    }
    out.set(cat, { multiple, peers: rs.length });
  }
  return { global, byCategory: out };
}
// 6a. Hierarchical shrinkage, thin categories only: the required v6
//     candidate. A thin sector leans on the global median in proportion
//     to its peer count instead of discarding its own median outright.
for (const k of [1, 2, 5, 10, 50]) {
  variants.push([
    `shrink thin only k=${k}`,
    boardWithTable(tableWith({ shrinkK: k })),
  ]);
}
// 6b. Winsorized peer ratios, hard >=5 rule kept: caps the ratio of any
//     single peer before the median is taken.
for (const c of [5, 10]) {
  variants.push([
    `winsorize peers at ${c}x global`,
    boardWithTable(tableWith({ winsorCap: c })),
  ]);
}
// 6c. Winsorize + shrink thin: does capping the outlier first rescue the
//     shrinkage?
for (const c of [5, 10]) {
  variants.push([
    `winsorize ${c}x + shrink thin k=5`,
    boardWithTable(tableWith({ winsorCap: c, shrinkK: 5 })),
  ]);
}
// 6d. Missing age imputed at the snapshot's own median age (677 days)
//     instead of the fixed 180-day prior.
{
  const ages = snapshot.protocols
    .map((p) =>
      p.listed_at
        ? Math.floor(
            (Date.parse(`${snapshot.as_of}T00:00:00Z`) -
              Date.parse(`${p.listed_at}T00:00:00Z`)) /
              86400000,
          )
        : null,
    )
    .filter((a) => a !== null)
    .sort((a, b) => a - b);
  const medianAge = ages[Math.floor(ages.length / 2)];
  variants.push([
    `unknown age = median age ${medianAge}d (was 180d)`,
    buildBoard(snapshot, { ...MODEL, unknown_age_days: medianAge }),
  ]);
}

const rows = variants.map(([label, board]) => report(label, base, board));
const width = Math.max(...rows.map((r) => r.label.length));
console.log('');
console.log(
  `${'variant'.padEnd(width)}  top-10           top-20  rank 1                         rho`,
);
for (const r of rows) {
  console.log(
    `${r.label.padEnd(width)}  ${r.top10.padEnd(16)}  ${r.top20.padEnd(5)}  ${r.rank1.padEnd(30)}  ${r.rho}`,
  );
}
