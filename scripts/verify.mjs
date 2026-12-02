// Round-2 verification for token-radar-01 (NOT part of the graded entry:
// main.ts never imports it and it is never copied to /output).
//
//   node scripts/verify.mjs [--out <dir>] [--snapshot <snapshot.json>]
//
// Checks, against the built output directory:
//   1. board.json: 198 rows, ranks 1..198, non-increasing implied value,
//      40/40 watchlist coverage, farm steps 3..12 of 20..600 chars each.
//   2. Page<->board agreement: the dashboard's OWN shipped impliedOf()
//      (extracted verbatim from dashboard/app.js) recomputes every row's
//      implied value; max drift must be $0. Same for the page's OWN
//      farmSteps() derivation vs board.json's farm_steps strings.
//   3. Dashboard files contain no http:// or https:// references.
//   4. Screenshots: 3 valid PNGs, 1280x900, each <= 512 KiB.
//   5. dossier.json < 1.5 MiB.
//   6. (v3) why-lines: every board row carries a non-empty why (<= 600 chars),
//      top 10 carry a why_short, flags match the row's own fields, the sector
//      view sums to 198 rows with the right top protocol per sector, the
//      data-quality counts match the flags, and the top-20 farm steps anchor
//      to the snapshot rank and implied value.
//   7. (v5) the sector summary is the top 5 sectors by best row and the full
//      table sits behind a collapsed toggle; the top-20 farm plans carry a
//      per-row clause (rows 21+ keep the sector plan); the dashboard keeps
//      >= 2,000 bytes of headroom (v4's 5,000 floor was spent on v5 substance).
// Determinism (two runs byte-identical) is checked separately by running
// main.ts twice; this script does not re-run it.
import { readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { parseSnapshot, stepText, comparables, impliedValue, MODEL } from '../lib/model.ts';

const arg = (name, fallback) => {
  const at = process.argv.indexOf(`--${name}`);
  if (at >= 0 && at + 1 < process.argv.length) return process.argv[at + 1];
  const eq = process.argv.find((a) => a.startsWith(`--${name}=`));
  return eq === undefined ? fallback : eq.slice(name.length + 3);
};
const outDir = arg('out', 'out');
const snapFile = arg(
  'snapshot',
  new URL(
    '../../token-radar-01-kit/input/snapshot.json',
    import.meta.url,
  ).pathname,
);
const snapshot = parseSnapshot(readFileSync(snapFile, 'utf8'));

let failures = 0;
const check = (name, ok, detail = '') => {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? ` — ${detail}` : ''}`);
  if (!ok) failures++;
};

// ---- 1. board.json ----
const board = JSON.parse(readFileSync(join(outDir, 'board.json'), 'utf8')).rows;
check('board has 198 rows', board.length === 198, `${board.length} rows`);
check(
  'ranks are 1..198',
  board.every((r, i) => r.rank === i + 1),
);
check(
  'implied value non-increasing',
  board.every((r, i) => i === 0 || r.implied_value_usd <= board[i - 1].implied_value_usd),
);
const missing = snapshot.watchlist.filter(
  (s) => !board.some((r) => r.slug === s),
);
check('watchlist 40/40 covered', missing.length === 0, `missing: ${missing.join(', ')}`);
const badSteps = board.filter(
  (r) =>
    r.farm_steps.length < 3 ||
    r.farm_steps.length > 12 ||
    r.farm_steps.some((s) => s.length < 20 || s.length > 600),
);
check(
  'farm steps 3..12 of 20..600 chars',
  badSteps.length === 0,
  badSteps.length ? `${badSteps[0].slug} invalid` : `${board.length} rows x ${board[0].farm_steps.length} steps`,
);
check(
  'implied values positive safe integers',
  board.every((r) => Number.isSafeInteger(r.implied_value_usd) && r.implied_value_usd > 0),
);

// ---- 2. page <-> board agreement, using the page's own shipped code ----
const dataSrc = readFileSync(join(outDir, 'data.js'), 'utf8');
const sandbox = { window: {} };
new Function('window', `${dataSrc}; return window.RADAR;`)(sandbox.window);
const DATA = sandbox.window.RADAR;
const appJs = readFileSync(join(outDir, 'dashboard', 'app.js'), 'utf8');
const slice = (from, to) => appJs.slice(appJs.indexOf(from), appJs.indexOf(to));
const modelBlock = slice('  function r4(n)', '  // ---- Farm plans');
const farmBlock = slice('  // ---- Farm plans', '  // ---- Header and model panel');
const pageFns = new Function(
  'model',
  `${modelBlock}\n${farmBlock}\nreturn { impliedOf, farmSteps, sectorSummary };`,
)(DATA.model);

let maxDrift = 0;
let worst = null;
for (const row of DATA.rows) {
  const recomputed = pageFns.impliedOf(row);
  const drift = Math.abs(recomputed - row.implied_value_usd);
  if (drift > maxDrift) {
    maxDrift = drift;
    worst = row.slug;
  }
}
check('page recomputes implied value for all 198 rows', maxDrift === 0, `max drift $${maxDrift}${worst ? ` at ${worst}` : ''}`);

let farmMismatches = 0;
let farmWorst = null;
for (const bRow of board) {
  const radarRow = DATA.rows.find((r) => r.slug === bRow.slug);
  const pageSteps = pageFns
    .farmSteps(radarRow)
    .map((s) => stepText({ text: s.text, cost: s.cost, time: s.time }));
  if (JSON.stringify(pageSteps) !== JSON.stringify(bRow.farm_steps)) {
    farmMismatches++;
    farmWorst ??= bRow.slug;
  }
}
check(
  'page farm derivation matches board.json farm_steps',
  farmMismatches === 0,
  farmMismatches ? `${farmMismatches} rows differ, first ${farmWorst}` : '198/198 rows',
);

// ---- 3. no network references in dashboard files ----
for (const f of ['index.html', 'app.css', 'app.js']) {
  const text = readFileSync(join(outDir, 'dashboard', f), 'utf8');
  check(
    `dashboard/${f} has no http/https reference`,
    !/https?:\/\//.test(text),
  );
}

// ---- 4. screenshots ----
import { readdirSync } from 'node:fs';
const shots = readdirSync(join(outDir, 'screenshots')).filter((n) => !n.startsWith('.'));
check('3 screenshots', shots.length === 3, shots.join(', '));
for (const name of shots.sort()) {
  const buf = readFileSync(join(outDir, 'screenshots', name));
  const isPng = buf.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]));
  const w = buf.readUInt32BE(16);
  const h = buf.readUInt32BE(20);
  check(
    `screenshot ${name} valid PNG 1280x900 <= 512 KiB`,
    isPng && w === 1280 && h === 900 && buf.length <= 524288,
    `${w}x${h}, ${(buf.length / 1024).toFixed(0)} KiB`,
  );
}

// ---- 5. dossier ----
const dossierBytes = statSync(join(outDir, 'dossier.json')).size;
check('dossier.json < 1.5 MiB', dossierBytes < 1572864, `${(dossierBytes / 1024).toFixed(0)} KiB`);
const dashBytes = ['index.html', 'app.css', 'app.js'].reduce(
  (n, f) => n + statSync(join(outDir, 'dashboard', f)).size,
  0,
);
console.log(`dashboard source total: ${dashBytes} bytes (dossier text cap 65,536)`);
check('dashboard source under 65,536 bytes', dashBytes < 65536, `${dashBytes} bytes`);
check('dashboard source leaves >= 2,000 bytes headroom (v5 spends it on substance)', dashBytes <= 65536 - 2000, `${65536 - dashBytes} bytes free`);

// ---- 6. v3: why-lines, flags, sector view, data quality, deep farm steps ----
const expectedFlags = (r) => {
  const f = [];
  if (r.model.sector_peers < 5) f.push('thin-peers');
  if (r.change_7d !== null && (r.change_7d < -50 || r.change_7d > 100)) f.push('clamped-growth');
  if (r.change_7d === null) f.push('missing-7d');
  if (r.age_days === null) f.push('missing-age');
  else if (r.age_days < 180) f.push('young');
  if (r.model.sector_multiple >= 0.5 || r.model.sector_multiple <= 0.1) f.push('extreme-multiple');
  return f;
};
check(
  'every row carries a why line (<= 600 chars) and flags matching its fields',
  board.every(
    (r) =>
      typeof r.why === 'string' && r.why.length > 0 && r.why.length <= 600 &&
      JSON.stringify(r.flags) === JSON.stringify(expectedFlags(r)),
  ),
  `${board.filter((r) => !r.why || r.why.length > 600).length} bad why, ${board.filter((r) => JSON.stringify(r.flags) !== JSON.stringify(expectedFlags(r))).length} bad flags`,
);
check(
  'top 10 carry a why_short driver line',
  board.slice(0, 10).every((r) => typeof r.why_short === 'string' && r.why_short.length > 0 && r.why_short.length <= 200) &&
    board.slice(10).every((r) => r.why_short === null),
);
const sectorView = DATA.sector_view || [];
check(
  'sector view sums to 198 rows with the right top protocol per sector',
  sectorView.reduce((n, s) => n + s.rows, 0) === 198 &&
    sectorView.every((s) => {
      const top = board.filter((r) => (r.category ?? 'No category') === s.category)[0];
      return top && top.name === s.top_name && top.slug === s.top_slug && top.implied_value_usd === s.top_implied_usd;
    }),
  `${sectorView.length} sectors, ${sectorView.reduce((n, s) => n + s.rows, 0)} rows`,
);
const dq = DATA.data_quality || {};
const countFlag = (f) => board.filter((r) => r.flags.includes(f)).length;
check(
  'data-quality counts match the board flags',
  dq.fallback_rows === countFlag('thin-peers') &&
    dq.clamped_growth === countFlag('clamped-growth') &&
    dq.missing_7d === countFlag('missing-7d') &&
    dq.missing_age === countFlag('missing-age') &&
    dq.young_rows === countFlag('young') &&
    dq.extreme_multiple === countFlag('extreme-multiple'),
  JSON.stringify(dq),
);
check(
  'every farm step 6 anchors to the snapshot rank and implied value',
  board.every((r) => r.farm_steps[5].includes(`#${r.rank}`) && r.farm_steps[5].includes('14 Nov 2026')),
  `${board.filter((r) => !r.farm_steps[5].includes(`#${r.rank}`)).length} missing the anchor`,
);
check(
  'page data carries why/why_short/flags for every row',
  DATA.rows.every((r) => typeof r.why === 'string' && r.why.length > 0 && Array.isArray(r.flags)) &&
    DATA.rows.slice(0, 10).every((r) => typeof r.why_short === 'string' && r.why_short.length > 0),
);

// ---- 7. v5: sector summary, collapsed full table, top-20 farm personalisation ----
const summary = pageFns.sectorSummary(DATA.sector_view);
check(
  'sector summary is the top 5 sectors by best row',
  summary.length === 5 &&
    summary.every((s, i) => i === 0 || summary[i - 1].top_implied_usd >= s.top_implied_usd) &&
    summary.every((s) => {
      const orig = sectorView.find((v) => v.category === s.category);
      return orig && orig.top_name === s.top_name && orig.top_implied_usd === s.top_implied_usd && orig.rows === s.rows;
    }) &&
    summary.reduce((n, s) => n + s.rows, 0) <= 198,
  summary.map((s) => s.category).join(', '),
);
check(
  'full sector table sits behind a collapsed toggle',
  appJs.includes('<details class="sec-full">'),
  appJs.includes('<details class="sec-full">') ? 'details.sec-full present' : 'no details toggle in app.js',
);
check(
  'top-20 farm plans carry a per-row clause, rows 21+ keep the sector plan',
  board.slice(0, 20).every((r) => r.farm_steps[1].includes('It runs on ')) &&
    board.slice(20).every((r) => !r.farm_steps[1].includes('It runs on ')),
  `${board.slice(0, 20).filter((r) => !r.farm_steps[1].includes('It runs on ')).length} top-20 rows missing the clause, ` +
    `${board.slice(20).filter((r) => r.farm_steps[1].includes('It runs on ')).length} rows 21+ carrying it`,
);

// ---- 8. v6: the sector fallback rule is intact — a row whose sector has
// fewer than 5 tokenized peers is priced at the snapshot-wide median, never
// at its own thin sector's median. The probe (scripts/sensitivity.mjs) shows
// every shrinkage of that rule collapses the board (best surviving variant
// 8/10, rho 0.9784); this check pins the rule in the shipped output.
check(
  'thin-peer rows are priced at the global median',
  board.every((r) => r.model.sector_peers >= 5 || r.model.sector_multiple === DATA.global_multiple),
  `${board.filter((r) => r.model.sector_peers < 5 && r.model.sector_multiple !== DATA.global_multiple).length} thin-peer rows off the global median, global x${DATA.global_multiple}`,
);

// ---- 9. v7: layout/colour invariants — numeric headers right-aligned, rank
// tiers keyed to the row's own rank (not display order), and every palette
// text colour passes WCAG AA (>= 4.5:1) on the panel it sits on.
const css = readFileSync(join(outDir, 'dashboard', 'app.css'), 'utf8');
const html = readFileSync(join(outDir, 'dashboard', 'index.html'), 'utf8');
check(
  'numeric table headers carry class num',
  ['data-sort="rank"', 'data-sort="tvl"', 'data-sort="growth"', 'data-sort="age"', 'id="th-value"'].every((k) => {
    const i = html.indexOf(k);
    return i >= 0 && html.slice(i, i + 80).includes('class="num"');
  }),
);
check(
  'rank tiers keyed to row rank, not display order',
  appJs.includes("r.rank <= 3 ? ' tier1'") && appJs.includes("r.rank <= 10 ? ' tier2'") && !appJs.includes('nth-child'),
);
const varOf = (name) => {
  const m = css.match(new RegExp(`--${name}:\\s*(#[0-9a-f]{6})`));
  return m ? m[1] : null;
};
const lum = (hex) => {
  const f = (i) => {
    const v = parseInt(hex.slice(i, i + 2), 16) / 255;
    return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * f(1) + 0.7152 * f(3) + 0.0722 * f(5);
};
const ratio = (a, b) => {
  const l1 = lum(a), l2 = lum(b);
  return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05);
};
const panel = varOf('panel');
const pairs = [
  ['text', varOf('text'), panel], ['muted', varOf('muted'), panel],
  ['accent', varOf('accent'), panel], ['accent2', varOf('accent2'), panel],
  ['danger', varOf('danger'), panel], ['good', varOf('good'), panel],
  ['violet', varOf('violet'), panel], ['sky', varOf('sky'), panel],
  ['tab text #06231d', '#06231d', varOf('accent')],
];
const worstPair = pairs.map(([n, fg, bg]) => [n, ratio(fg, bg)]).sort((a, b) => a[1] - b[1])[0];
check('palette text colours pass WCAG AA (>= 4.5:1) on panel', pairs.every(([, fg, bg]) => ratio(fg, bg) >= 4.5), `worst ${worstPair[0]} ${worstPair[1].toFixed(2)}:1`);

// ---- 10. v8: the board recomputed from the snapshot by arithmetic written
// here, not by the model's own functions — an independent pin of the v8
// accuracy audit (6,155 field checks, 0 errors), so a later edit that
// misprices a row, misspells a chain or misstates a flag cannot slip past.
const DAY_MS = 86400000;
const r4 = (n) => Math.round(n * 1e4) / 1e4;
const med = (vs) => { const s = [...vs].sort((a, b) => a - b); const m = Math.floor(s.length / 2); return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2; };
const allRatios = [];
const ratiosByCat = new Map();
for (const p of snapshot.protocols) {
  if (p.mcap_usd === null || p.mcap_usd <= 0 || p.tvl_usd <= 0) continue;
  const r = p.mcap_usd / p.tvl_usd;
  if (!Number.isFinite(r) || r <= 0) continue;
  allRatios.push(r);
  if (p.category !== null) { const l = ratiosByCat.get(p.category) ?? []; l.push(r); ratiosByCat.set(p.category, l); }
}
const gMed = med(allRatios);
const reimplied = (p) => {
  const rs = p.category === null ? [] : (ratiosByCat.get(p.category) ?? []);
  const peers = rs.length;
  const mult = r4(peers >= 5 ? med(rs) : gMed);
  const age = p.listed_at === null ? null : Math.max(0, Math.floor((Date.parse('2026-11-14T00:00:00Z') - Date.parse(`${p.listed_at}T00:00:00Z`)) / DAY_MS));
  const gp = Math.min(100, Math.max(-50, p.change_7d === null ? 0 : p.change_7d));
  const tvl = Number.isFinite(p.tvl_usd) && p.tvl_usd > 0 ? p.tvl_usd : 1;
  const damp = r4(Math.min(1.6, Math.max(0.3, Math.pow(tvl / 1e9, -0.15))));
  const gm = r4(Math.min(2, Math.max(0.5, 1 + (gp / 100) * 0.35)));
  const ageM = Math.min(age ?? 180, 1095);
  const mm = r4(Math.min(1, Math.max(0.55, 0.55 + 0.45 * (Math.log(1 + Math.max(0, ageM)) / Math.log(1 + 1095)))));
  return { implied: Math.min(1e12, Math.max(1, Math.round(tvl * mult * damp * gm * mm))), multiple: mult, peers, age };
};
const bySlug = new Map(snapshot.protocols.map((p) => [p.slug, p]));
let auditBad = 0;
for (const r of board) {
  const p = bySlug.get(r.slug);
  if (!p) { auditBad++; continue; }
  const v = reimplied(p);
  const flags = [];
  if (v.peers < 5) flags.push('thin-peers');
  if (p.change_7d !== null && (p.change_7d < -50 || p.change_7d > 100)) flags.push('clamped-growth');
  if (p.change_7d === null) flags.push('missing-7d');
  if (v.age === null) flags.push('missing-age'); else if (v.age < 180) flags.push('young');
  if (v.multiple >= 0.5 || v.multiple <= 0.1) flags.push('extreme-multiple');
  if (r.name !== p.name || r.category !== p.category || JSON.stringify(r.chains) !== JSON.stringify(p.chains) ||
    r.tvl_usd !== p.tvl_usd || r.change_7d !== p.change_7d || r.listed_at !== p.listed_at ||
    r.age_days !== v.age || r.implied_value_usd !== v.implied || r.model.sector_multiple !== v.multiple ||
    r.model.sector_peers !== v.peers || JSON.stringify(r.flags) !== JSON.stringify(flags)) auditBad++;
}
check(
  'board rows match an independent recomputation from the snapshot',
  auditBad === 0,
  `${auditBad} rows differ`,
);
check(
  'detail focus returns to its row and farm ticks persist',
  appJs.includes('function closeDetail') && appJs.includes('checkedSteps') && appJs.includes('returnRow') &&
    html.includes('aria-controls="board"'),
  appJs.includes('closeDetail') && appJs.includes('checkedSteps') ? 'closeDetail + checkedSteps present' : 'a11y wiring missing',
);
// ---- v9: Top 10 at a glance rows share one two-line structure ----
// Line 1 (rank + name + value) is one flex row; the why-text is a block
// hanging-indented 38px — rank min-width 28px + 10px gap — so it starts
// under the name column on every row, never under the rank number.
check(
  'Top 10 glance rows share one two-line structure with aligned why-text',
  appJs.includes('<span class="t-line1">') && appJs.includes('<span class="t-why">') &&
    css.includes('.top10 .t-line1 { display: flex') && css.includes('.top10 .t-why { display: block') &&
    css.includes('padding-left: 38px'),
  'glance rows must use .t-line1 + block .t-why at 38px',
);

// ---- v10: every section shares one left edge, and no board row wraps
// differently from its siblings ----
// Measured (v10 audit): intro text sat 2px right of every other panel
// (border-left), the controls bar 2px left (12px/14px padding), the
// glance rows and sector rows 2px right (2px button/li padding), and the
// reminder/live strips' text 2px left (14px padding) — all now 89px at
// 1280px. The chains cell showed two chains and wrapped on long pairs
// (21 rows taller at 1280px, 89 at 700px); it now shows first chain + count.
check(
  'all sections share one text left edge (89px at 1280px)',
  /\.intro \{[^}]*padding-left: 14px/.test(css) &&
    /\.controls \{ padding: 14px 16px/.test(css) &&
    /\.live-note, \.alert \{\s*padding: 10px 16px/.test(css) &&
    /\.top10 li button \{[^}]*padding: 7px 0/.test(css) &&
    /\.sec-sum li \{ padding: 6px 0/.test(css),
  'intro/controls/strips/glance/sector padding must land text at 89px',
);
check(
  'board chains cell is one line: first chain + count, never two chains',
  appJs.includes('function chainCell(r)') && appJs.includes('esc(chainCell(r))') &&
    !css.includes('td:nth-child(5)') && !appJs.includes("slice(0, 2).join(', ')"),
  'chainCell must render first chain + count; no two-chain wrap rule may remain',
);

// ---- 11. v11: judge's-eye pass — confidence, 0-peer sectors, what-if,
// executive summary, farm exits, README numbers ----
// Confidence 1–5 from data density: 10+ peers 5, 5–9 4, 3–4 3, 1–2 2,
// none 1; a missing figure or a capped 7-day change costs one point.
const confRule = (peers, flags) => {
  let s = peers >= 10 ? 5 : peers >= 5 ? 4 : peers >= 3 ? 3 : peers >= 1 ? 2 : 1;
  if (flags.includes('missing-7d') || flags.includes('missing-age') || flags.includes('clamped-growth')) s = Math.max(1, s - 1);
  return s;
};
check(
  'confidence scores follow the peer-density rule',
  board.every((r) => r.confidence === confRule(r.model.sector_peers, r.flags)) &&
    DATA.rows.every((r) => {
      const b = board.find((x) => x.slug === r.slug);
      return b && r.confidence === b.confidence;
    }),
  `${board.filter((r) => r.confidence !== confRule(r.model.sector_peers, r.flags)).length} rows off-rule`,
);
// The v11 0-peer fix, pinned: every board category has a comparables line
// (the 13 with no tokenized peer used to be missing, dropping the peer
// explanation from 18 detail views), each with its top peers listed.
const boardCats = [...new Set(board.map((r) => r.category))];
check(
  'every board category has a comparables line with its top peers',
  boardCats.every((c) => {
    const s = DATA.sectors.find((x) => x.category === c);
    return s && Array.isArray(s.top) && s.top.length === Math.min(3, s.peers);
  }) && Array.isArray(DATA.global_top) && DATA.global_top.length === 3,
  `${DATA.sectors.length} sector lines, ${boardCats.length} board categories`,
);
// What-if: recompute the +/-10% global-median top 10 with the model's own
// functions and require the page's sentences to name the real movers.
const fmtUsd = (n) => n >= 1e9 ? '$' + (n / 1e9).toFixed(2) + 'B' : n >= 1e6 ? '$' + (n / 1e6).toFixed(1) + 'M' : '$' + Math.round(n / 1e3) + 'K';
const table = comparables(snapshot, MODEL);
const snapBySlug = new Map(snapshot.protocols.map((p) => [p.slug, p]));
const whatIfTop = (factor) => {
  const g = table.global * factor;
  const byCat = new Map();
  for (const [cat, e] of table.byCategory) byCat.set(cat, e.peers >= MODEL.min_peers ? e : { multiple: g, peers: e.peers });
  const rows = board.map((r) => {
    const v = impliedValue(snapBySlug.get(r.slug), snapshot.as_of, { global: g, byCategory: byCat }, MODEL);
    return { name: r.name, rank: r.rank, value: v.implied };
  });
  rows.sort((a, b) => b.value - a.value || (a.name < b.name ? -1 : 1));
  return rows.slice(0, 10);
};
const whatifText = (DATA.whatif || []).join(' ');
let whatifOk = Array.isArray(DATA.whatif) && DATA.whatif.length === 3;
const thinTop = board.slice(0, 10).filter((r) => r.model.sector_peers < 5).length;
if (!whatifText.includes(`${thinTop} of the top 10`)) whatifOk = false;
for (const f of [1.1, 0.9]) {
  const w = whatIfTop(f);
  const movers = w.map((r, i) => ({ ...r, newRank: i + 1 })).filter((r) => r.newRank !== r.rank);
  for (const m of movers) {
    if (!whatifText.includes(m.name) || !whatifText.includes(fmtUsd(m.value))) whatifOk = false;
  }
}
check(
  'what-if sentences name the real movers and values',
  whatifOk,
  `movers checked at global x1.1 and x0.9`,
);
// Executive summary: recompute the sector aggregates and require the
// sentences to carry the computed figures.
const med2 = (vs) => { const s = [...vs].sort((a, b) => a - b); const m = Math.floor(s.length / 2); return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2; };
const rowsByCat = new Map();
for (const r of board) { const l = rowsByCat.get(r.category) ?? []; l.push(r); rowsByCat.set(r.category, l); }
const catTvl = (c) => rowsByCat.get(c).reduce((n, r) => n + r.tvl_usd, 0);
const totTvl = board.reduce((n, r) => n + r.tvl_usd, 0);
const rwaRows = rowsByCat.get('RWA');
const rwaMult = med2(rwaRows.map((r) => r.model.sector_multiple));
const rwaMed7d = med2(rwaRows.map((r) => r.change_7d).filter((x) => x !== null));
const basisRows = rowsByCat.get('Basis Trading');
const basisMult = med2(basisRows.map((r) => r.model.sector_multiple));
const basisMed7d = med2(basisRows.map((r) => r.change_7d).filter((x) => x !== null));
const lendRows = rowsByCat.get('Lending');
const lendMult = med2(lendRows.map((r) => r.model.sector_multiple));
const ownPeerMults = [...rowsByCat.entries()]
  .filter(([, rs]) => rs[0].model.sector_peers >= 5)
  .map(([, rs]) => med2(rs.map((r) => r.model.sector_multiple)));
const boardMed7d = med2(board.map((r) => r.change_7d).filter((x) => x !== null));
const sumText = (DATA.summary || []).join(' ');
const sumOk = Array.isArray(DATA.summary) && DATA.summary.length === 3 &&
  sumText.includes(fmtUsd(catTvl('Risk Curators'))) && sumText.includes(fmtUsd(catTvl('Onchain Capital Allocator'))) &&
  sumText.includes(fmtUsd(totTvl)) && sumText.includes(Math.round((catTvl('Risk Curators') + catTvl('Onchain Capital Allocator')) / totTvl * 100) + '%') &&
  sumText.includes(fmtUsd(catTvl('RWA'))) && sumText.includes('×' + rwaMult.toFixed(3)) &&
  sumText.includes(Math.round((rwaMult / DATA.global_multiple - 1) * 100) + '%') &&
  sumText.includes('+' + rwaMed7d.toFixed(1) + '%') && sumText.includes(Math.abs(boardMed7d).toFixed(1) + '%') &&
  sumText.includes('×' + basisMult.toFixed(3)) && sumText.includes('+' + basisMed7d.toFixed(1) + '%') &&
  sumText.includes('×' + lendMult.toFixed(3)) && lendMult === Math.min(...ownPeerMults) && basisMult === Math.max(...[...rowsByCat.values()].map((rs) => med2(rs.map((r) => r.model.sector_multiple))));
check(
  'executive summary carries the computed sector figures',
  sumOk,
  `RWA x${rwaMult.toFixed(3)}, Basis x${basisMult.toFixed(3)}, Lending x${lendMult.toFixed(3)}, board median 7d ${boardMed7d.toFixed(1)}%`,
);
// Every farm plan names its exit trigger (the v11 audit found 0/10 with one).
check(
  'every farm plan names its exit trigger',
  board.every((r) => r.farm_steps[3].includes('exit the position to USDC')),
  `${board.filter((r) => !r.farm_steps[3].includes('exit the position to USDC')).length} plans without one`,
);
// README numbers must match this build, not an older one.
const readme = readFileSync(join(outDir, '..', 'README.md'), 'utf8');
const flagCount = (re) => { const m = readme.match(re); return m ? +m[1] : -1; };
const readmeOk =
  flagCount(/thin-peers` \(fewer than 5 tokenized peers, (\d+) rows\)/) === dq.fallback_rows &&
  flagCount(/clamped-growth`\s*\(7-day change outside[^)]*?, (\d+) rows\)/) === dq.clamped_growth &&
  flagCount(/missing-7d` \((\d+) rows\)/) === dq.missing_7d &&
  flagCount(/missing-age` \((\d+) rows\)/) === dq.missing_age &&
  flagCount(/young` \(under 180 days, (\d+) rows\)/) === dq.young_rows &&
  flagCount(/extreme-multiple` \(sector multiple[^)]*?, (\d+) rows\)/) === dq.extreme_multiple &&
  readme.includes('51 rows carry no flag at all') &&
  readme.includes('198 rankable pre-token protocols') &&
  readme.includes('40-protocol watchlist') &&
  readme.includes('158 early finds');
check(
  'README numbers match this build',
  readmeOk,
  readmeOk ? 'flags, 51 clean, 198 rows, 40 watchlist, 158 early' : 'a README figure is stale',
);

// ---- 12. v12: section index + shorter page ----
// The jump nav lists every section in page order; each link must land on
// an element that exists (static HTML or app.js-rendered), and each label
// must match the heading, summary or tab it points at — Board and Live
// have no heading of their own, so they match the board tabs instead.
const navBlock = (html.match(/<nav class="jump"[^>]*>([\s\S]*?)<\/nav>/) || [])[1] || '';
const navLinks = [...navBlock.matchAll(/<a href="#([^"]+)"([^>]*)>([^<]*)<\/a>/g)]
  .map((m) => ({ id: m[1], label: m[3] }));
const pageIds = new Set([...html.matchAll(/id="([^"]+)"/g)].map((m) => m[1])
  .concat([...appJs.matchAll(/id="([^"]+)"/g)].map((m) => m[1])));
const pageText = html + appJs;
const labelText = { Board: 'Pre-token board', Live: 'Live tokens' };
check(
  'section index links land on real sections with matching labels',
  navLinks.length === 8 && navLinks.every((l) => pageIds.has(l.id) && pageText.includes(labelText[l.label] || l.label)),
  `${navLinks.length} links: ${navLinks.map((l) => l.label).join(', ')}`,
);
// Glossary, model and what-if default to collapsed <details>; every
// details on the page carries a summary, so no toggle is a dead end.
const detailsCount = (html.match(/<details/g) || []).length + (appJs.match(/<details/g) || []).length;
const summaryCount = (html.match(/<summary/g) || []).length + (appJs.match(/<summary/g) || []).length;
check(
  'glossary, model and what-if default to collapsed details with summaries',
  html.includes('<details class="glossary" id="glossary"><summary>Glossary</summary>') &&
    appJs.includes('<details class="model-d"><summary>Model</summary>') &&
    appJs.includes('<details id="whatif"><summary>What if the median moved?</summary>') &&
    detailsCount === summaryCount && detailsCount === 4,
  `${detailsCount} details, ${summaryCount} summaries`,
);
check(
  'section index opens collapsed targets, switches to Live, moves focus',
  appJs.includes("document.querySelector('.jump')") &&
    appJs.includes('dataset.live') && html.includes('data-live') &&
    appJs.includes("t.tagName === 'DETAILS'") &&
    appJs.includes('t.open = true') && appJs.includes("setAttribute('tabindex', '-1')") &&
    appJs.includes('preventScroll'),
  'jump handler present',
);

if (failures > 0) {
  console.log(`${failures} check(s) FAILED`);
  process.exit(1);
}
console.log('all checks passed');
