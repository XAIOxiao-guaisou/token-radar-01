# Token Radar — model notes (Round 2: robustness)

Model: `radar-2-comparables`, `implied = TVL × sector multiple × size damp × growth × maturity`.
Probe: `scripts/sensitivity.mjs` (not part of the graded entry — `main.ts`
never imports it and it is never copied to `/output`). It re-runs
`lib/model.ts` on the sealed snapshot with one knob varied at a time.
Snapshot: 2026-11-14, 758 protocols, 40 on the watchlist, 198 board rows.

## Sensitivity (baseline = v1 defaults, rank 1 Steakhouse Financial $479,300,901)

`top-10` = baseline top 10 still in the variant top 10 (and in its top 20);
`top-20` = baseline top 20 still in the variant top 20; `rho` = Spearman
rank correlation over all 198 rows.

| Variant | Top-10 | Top-20 | Rank 1 | rho |
|---|---|---|---|---|
| damp exponent −0.10 | 10/10 (10 in top 20) | 19/20 | Steakhouse Financial | 0.9995 |
| damp exponent −0.20 | 10/10 (10 in top 20) | 20/20 | Steakhouse Financial | 0.9999 |
| damp exponent −0.25 | 10/10 (10 in top 20) | 19/20 | Steakhouse Financial | 0.9999 |
| growth weight 0.20 | 10/10 (10 in top 20) | 20/20 | Steakhouse Financial | 0.9995 |
| growth weight 0.50 | 10/10 (10 in top 20) | 20/20 | Sentora Curator | 0.9995 |
| maturity days 730 | 10/10 (10 in top 20) | 20/20 | Steakhouse Financial | 1.0000 |
| maturity days 1460 | 10/10 (10 in top 20) | 20/20 | Steakhouse Financial | 1.0000 |
| maturity floor 0.45 (span 0.55) | 10/10 (10 in top 20) | 19/20 | Steakhouse Financial | 0.9997 |
| maturity floor 0.65 (span 0.35) | 10/10 (10 in top 20) | 20/20 | Sentora Curator | 0.9998 |
| fallback: category-only (min_peers 1) | **4/10 (4 in top 20)** | **6/20** | **Polymarket International** | **0.5372** |
| fallback: min_peers 3 | 9/10 (10 in top 20) | 19/20 | Steakhouse Financial | 0.9944 |
| fallback: min_peers 4 | 9/10 (10 in top 20) | 19/20 | Steakhouse Financial | 0.9953 |
| fallback: min_peers 6 | 10/10 (10 in top 20) | 20/20 | Steakhouse Financial | 1.0000 |
| fallback: min_peers 8 | 9/10 (10 in top 20) | 18/20 | Steakhouse Financial | 0.9873 |
| fallback: always global (min_peers 1e9) | 9/10 (10 in top 20) | 17/20 | Steakhouse Financial | 0.9652 |
| fallback: pooled, shrink to global (k=5) | 6/10 (10 in top 20) | 12/20 | Polymarket International | 0.8635 |
| joint: damp −0.20 + growth 0.50 + floor 0.45 + days 730 | 9/10 (10 in top 20) | 19/20 | Steakhouse Financial | 0.9993 |

## Decisions

- **Kept: damp exponent −0.15, growth weight 0.35, maturity 1095 days /
  0.55 floor.** Every single-knob move leaves the top 10 untouched
  (10/10) and rho ≥ 0.9995; even moving all four at once keeps 9/10 and
  rho 0.9993. The defaults sit in a flat region, not on a cliff, so there
  is nothing to gain by moving them — moving a knob to chase a ranking
  would be overfitting to this snapshot.
- **Kept: sector fallback at min_peers 5.** This is the one sensitive
  knob, and 5 is where it is stable: min_peers 5 and 6 build identical
  boards (no category has exactly 5 tokenized peers), 3–4 and 8 each lose
  a top-10 row, always-global loses one (rho 0.9652), and category-only
  collapses the board (4/10, rho 0.5372, rank 1 flips). The collapse has
  a single cause (below): one peer at ×400. The 5-peer rule is the guard
  that stops one peer pricing a whole sector.
- **Changed (guard, not a tuning move): maturity is now capped at 1.00.**
  In v1 the age term was uncapped, so 11 rows older than 1095 days scored
  maturity above full value (worst: Polymarket International, 1845 days,
  ×1.0335). Age is now `min(age, 1095)`, so maturity ∈ [0.55, 1.00].
  Effect on v1 numbers: those 11 rows fall by at most 3.35%; no top-10
  row moves (Polymarket, rank 11, $83,612,590 → $80,902,361, still above
  rank 12 OpenTrade $79,371,671). Re-running the probe on the capped
  model (v2) gives the same picture: every damp/growth/maturity variant
  still 10/10 on the top 10, rho ≥ 0.9994; category-only still collapses
  to 4/10, rho 0.5374; the joint move is 10/10, rho 0.9994.

## Outlier rules (enforced in `lib/model.ts` `impliedValue`, mirrored in `dashboard/app.js`)

| Case | Rule | Extreme rows checked (snapshot 2026-11-14) |
|---|---|---|
| One peer pricing a sector | Median, never mean; category needs ≥ 5 tokenized peers, else the global median ×0.2138. 122/198 rows use the fallback; 18 have 0 peers in-category. | Rain, the only tokenized Prediction Market protocol: mcap/TVL ×400.20 ($2.65B mcap on $6.6M TVL). Under category-only, Polymarket International would price at ×400 and take rank 1. Also Nexo ×69.42, Bitway Earn ×36.17 — all neutralised by the median + the 5-peer rule. |
| Huge TVL | Damp clamped to [0.30, 1.60]. | Largest board TVL $2.76B (Sentora Curator), damp ×0.859; the 0.30 floor would only bind above ~$3T TVL. Top-10 damp range ×0.859–×0.992, so the head is not TVL alone. |
| Tiny protocols | Damp cap ×1.60 binds below ~$43.6M TVL: 130/198 rows sit at the cap, so below that size damp stops differentiating and the multiple/growth/maturity decide. | Smallest board TVL $5,007,171 (Nucleus, damp ×1.60, rank 194). A missing/zero/negative TVL scores as $1 of TVL, never NaN (no such row in this snapshot — all 758 TVLs are finite and > 0). |
| Negative 7d change | Clamped to −50% before the weight applies; growth factor ≥ ×0.825, never negative. | Anemoy Capital −72.71% counts as −50% → ×0.825, rank 79. Next worst: b14g −28.53% → ×0.9001. |
| Extreme positive 7d change | Clamped to +100%; growth factor ≤ ×1.35. | Shift DeFi +4448.47% counts as +100% → ×1.35, rank 61. Monolith Market +162.86% and NUVA +160.80% likewise → ×1.35. |
| Missing 7d change | Counts as 0% → growth ×1.000. | Estate Protocol, Swan DAO (2 rows). |
| Missing age | Counts as 180 days → maturity ×0.8842. | 7 board rows (113 of 758 snapshot protocols have no listing date). |
| Very old protocols | Age capped at 1095 days → maturity ≤ ×1.00. | Polymarket International 1845d (was ×1.0335), Katana DEX 1833d, MetalX Swap 1685d — 11 rows in total. Youngest: Swan DAO 2d → ×0.6206. |
| No factor ≤ 0 or exploding | Multiple is a median of positive ratios (fallback ×0.20 if none); damp, growth ([0.50, 2.00]) and maturity ([0.55, 1.00]) are clamped; implied value is clamped to [$1, $1T]. | Factor ranges over the 198 rows: damp ×0.859–×1.60, growth ×0.825–×1.35, maturity ×0.6206–×1.00, sector multiple ×0.1324–×0.6544. |

## Coverage (unchanged by this round)

198 rows, ranks 1–198, 40/40 watchlist covered, farm plans 6 steps of
20–600 characters each. Parameter changes move `board.json` numbers —
that is expected; the dashboard recomputes them exactly (max drift $0).

## v3 (2026-12-01): reasoning, flags, sectors, deep farm plans

The model is untouched — the sensitivity table above still reproduces
exactly, and the top 10 implied values are byte-identical to v2. What
changed is what the reader can see and check:

- **Why-lines** (`whyLine` / `whyShort` in `lib/model.ts`, one per row,
  ≤ 600 chars): driver + biggest risk + the most material counterfactual.
  The counterfactual is picked by repricing, not by a rule of thumb: the
  candidates are sector-own multiple (thin-peer rows), global median
  (sector-priced rows), flat 7-day growth, and a 10% TVL fall; the one
  that moves the value most is the sentence. Starkest cases: Steakhouse
  Financial $479.3M → $6.67B sector-priced, Veda $292.8M → $17.1M,
  Polymarket International $80.9M → $151.44B (Rain's ×400.20 peer) — the
  5-peer guard is doing most of the work at the head of the board.
- **Flags** (`rowFlags`): thin-peers 122, clamped-growth 4, missing-7d 2,
  missing-age 7, young 49, extreme-multiple 8 (multiple ≥ ×0.50 or
  ≤ ×0.10); 51 rows clean. Counts are shown in the model panel and each
  row's own flags in its detail view, in plain words.
- **Sector view** (`sector_view`, 33 sectors, sums to 198): rows, effective
  multiple, fallback or not, top protocol and its implied value, sorted by
  the top protocol. Risk Curators is the biggest sector (34 rows) and also
  the thinnest-priced (1 peer) — the table makes that visible instead of
  hiding it in the chips.
- **Farm plans, deep on every row** (was: top 20 in the first v3 pass,
  extended to all 198 in the second): step 2 names the pool size, step 3
  is a category-specific weekly action (12 variants), step 4 answers the
  7-day move, step 6 anchors to the snapshot's rank and implied value.
  Longest step 350 chars; the page's derivation still matches board.json
  on 198/198 rows (verify check 8).
- **Farm plans, personalised for the top 20 (v5):** steps 2–4 gain one
  clause each from the row's own record — chain count (step 2), weekly
  sizing from the 7-day move or youth (step 3), and the hold's reason from
  age and flags (step 4, thin-peers / over-3-years / missing-age in that
  order). Rows 21–198 keep the sector plan. Implied values are unchanged:
  the clauses are words, not model inputs.
- **Top-10 summary**: one line per top-10 row (rank, name, value, driver
  fragment) above the table, so the 30-second skim lands the method, the
  top 10 and the farm angle without scrolling. The cover screenshot is now
  the page top, not the table mid-scroll.
- **Model panel**: split from one wall of text into three short paragraphs
  (formula, knobs + guard, input quality).
- **Hash navigation**: a `#detail=` link pasted while the page is open now
  re-reads the hash (hashchange listener); v2 needed a reload.

Verification: `scripts/verify.mjs` grew six v3 checks (23 total, all
passing); two fresh `main.ts` runs are byte-identical; the page recomputes
every row's implied value with max drift $0. Dashboard source 64,550 bytes
of the 65,536 cap — 986 bytes of headroom, so the next round of dashboard
copy must be paid for by trimming something else.

## v6 (2026-12-01): algorithm audit, hierarchical shrinkage tested, model kept

Track A was an audit, not a tune: read every edge case the model claims to
handle, and test the one principled alternative the v2 notes left open — a
hierarchical fallback that shrinks a thin sector's multiple toward the global
median in proportion to its peer count, instead of the hard ≥5-peers cliff.
The probe (`scripts/sensitivity.mjs`, section 6) now carries all of it.
Baseline for every variant below is the v5 board, which is the v2 board —
the model has not moved since v2, so the v2 table above still reproduces.

| Variant | Top-10 | Top-20 | Rank 1 | rho |
|---|---|---|---|---|
| shrink thin only k=1 | 4/10 (in top 20: 6/10) | 8/20 | Polymarket International | 0.7199 |
| shrink thin only k=2 | 4/10 (8/10) | 10/20 | Polymarket International | 0.7815 |
| shrink thin only k=5 | 6/10 (10/10) | 12/20 | Polymarket International | 0.8704 |
| shrink thin only k=10 | 7/10 (10/10) | 14/20 | Polymarket International | 0.9267 |
| shrink thin only k=50 | 8/10 (10/10) | 16/20 | Polymarket International | 0.9784 |
| winsorize peers at 5× global | 10/10 (10/10) | 20/20 | Steakhouse Financial | 1.0000 |
| winsorize peers at 10× global | 10/10 (10/10) | 20/20 | Steakhouse Financial | 1.0000 |
| winsorize 5× + shrink thin k=5 | 8/10 (10/10) | 16/20 | Steakhouse Financial | 0.9598 |
| winsorize 10× + shrink thin k=5 | 7/10 (10/10) | 14/20 | Steakhouse Financial | 0.9123 |
| unknown age = median age 677d (was 180d) | 10/10 (10/10) | 20/20 | Steakhouse Financial | 0.9999 |

Decisions — all four candidates rejected, the model unchanged:

- **Hierarchical shrinkage REJECTED.** Every k fails the bar (≥9/10,
  rho ≥ 0.99), and the failure is structural, not a k choice: the single
  Prediction Market peer trades at ×400.20, so even k=50 — the peer worth
  1/51 of the blend, a multiple of ≈×8.06, still 38× the global median —
  puts Polymarket International at rank 1 and loses 2 top-10 rows
  (8/10, rho 0.9784). A linear blend cannot tame a peer 1,870× the median;
  the hard ≥5-peers fallback is the guard that can, and the probe now shows
  it across the whole k range instead of only k=5.
- **Winsorizing peer ratios REJECTED as a no-op.** Capping every peer ratio
  at 5× or 10× the global median leaves the board exactly as it is
  (10/10, rho 1.0000): every sector median on this snapshot is ≤×0.6544,
  below the 5× cap of ×1.069, and the global median ×0.2138 is below it
  too, so no multiple moves. Adopting it would buy nothing measurable here
  and would force a choice about the why-line counterfactual — winsorize
  the counterfactual too and it understates what the guard prevents
  (Polymarket's $151.44B), or carry two comparables tables. The median
  already neutralises a single extreme peer in any sector with ≥5 peers.
- **Winsorize + shrinkage REJECTED.** Capping the outlier first does not
  rescue the blend: 8/10 and 7/10, rho 0.9598 and 0.9123. The capped peer
  is still 5–10× the global median, so any weight on it lifts Polymarket
  far enough to displace top-10 rows.
- **Median-age imputation REJECTED on principle, though it passes the bar**
  (10/10, rho 0.9999). The snapshot's median age is 677 days; imputing it
  for the 7 missing-age rows (highest: #19 Defi Saver Asset Management)
  would lift their maturity from ×0.8842 to ≈×0.94. That is the wrong
  direction for a prior: missing data would earn more maturity credit than
  a measured 180-day-old protocol. The fixed 180-day prior is deliberately
  conservative, and it does not couple the imputation to the snapshot's
  composition.

Edge cases audited and kept as-is (no change, because there is nothing to
fix): missing/zero/negative TVL scores as $1 in `impliedValue` (no such row
in this snapshot — all 758 TVLs are finite and > 0); `parseSnapshot` still
refuses a non-finite TVL outright, which is deliberate — a sealed snapshot
with a missing TVL should fail loudly at parse, not silently score $1.
Negative `mcap_usd` is excluded from the peer set; a future `listed_at`
clamps to age 0; the growth [0.50, 2.00] clamp never binds given the
[−50%, +100%] input clamp, and stays as a guard; the damp ×1.60 cap binds
for 130/198 rows below ~$43.6M TVL, which is the documented behaviour, not
a bug — below that size the multiple, growth and maturity decide. No
category has exactly 5 tokenized peers (peer-count histogram: twelve 1s,
eight 2s, three 3s, two 4s, then 6+), so min_peers 5 and 6 build identical
boards; the cliff the shrinkage was meant to smooth sits between 4 and 5,
where Cross Chain Bridge and Yield Aggregator (4 peers each) borrow the
global median.

Verification: `scripts/verify.mjs` grew one v6 check (28 total, all
passing) — every row with fewer than 5 sector peers is priced at the
global median ×0.2138, which pins the fallback rule in the shipped output.
Two fresh `main.ts` runs are byte-identical, and `board.json` /
`data.js` are byte-identical to v5 (sha256 `3c2d65af…`, `5e6269d9…`): the
model did not move, so the top 10 values are unchanged since v2.

Track B (code): dashboard `app.js` 46,091 → 45,792 bytes (−299), total
63,409 → 63,110, headroom 2,127 → 2,426 bytes. What was deduped, all
structure and repetition, no copy touched: the three top-20 personalisation
functions became one `top20(p)` returning `[chain, weekly, hold]`;
`fmtUsd` delegates its tiers to `fmtShort`; the sector summary and the
full sector table share one `peerNote(s)`; `factorsOf` no longer returns
the clamped growth pct and the capped age, which nothing read. A sweep
found no dead CSS class and no dead id (the `reminders` id is a section
wrapper, not code). Profiling re-measured: `main.ts` 0.59 s end to end
(parse 14.5 ms, `buildRadar` 77.5 ms for 198 rows including the
counterfactual reprices); in-page handler medians — search input 3.7 ms,
sort click 8.2 ms, category change 11.3 ms, open detail 85 ms (the full
198-row re-render plus the detail; under 100 ms, no waste worth the risk
of branching the verified render path). Same conclusion as v4: nothing to
optimise at this scale. Screenshots regenerated (dashboard changed);
dossier rebuilt, 847 KiB, under the 1.5 MiB cap.


## v8: correctness, accessibility, small screens (2026-12-02)

Track 1 — accuracy audit, independent of model.ts and app.js: a fresh
script recomputed all 198 rows from input/snapshot.json with its own
arithmetic — medians, factors, flags, why/why_short strings, farm steps,
data.js aggregates, sectors, sector_view, data_quality, live rows —
6,155 checks, 0 errors. Sample: the full top 20 plus a random 20 lower rows
read line by line, plus farm steps for Shift DeFi #61, Anemoy #79, Granite
#198. One reading trap caught: the audit's "TVL top 3" print was the
implied-value top 3; the actual TVL order is Sentora $2,757,585,593,
Steakhouse $2,753,981,495, Gauntlet $1,577,685,462. No model or board
change: board.json sha256 `3c2d65af…` unchanged since v6, top 10 unchanged
since v2. The audit is now pinned in verify.mjs as check 32: an independent
recomputation (inline arithmetic, only parseSnapshot reused for parsing)
over all 198 rows — slug, name, category, chains, TVL, 7d, listed_at, age,
implied, multiple, peers, flags — 0 rows differ.

Track 2 — accessibility: the keyboard walkthrough found two real failures
and fixed both. (1) Focus loss: opening a detail left focus on BODY, and
Esc left it on BODY. Fixed with openDetail/closeDetail: opening focuses
the detail Close button; closing returns focus to the originating row
(returnRow, set only for row-opened details; top-10/sector/alert opens have
no return row). (2) Farm-plan ticks vanished on any re-render (renderDetail
rebuilds the detail on every render): ticks are now recorded in
checkedSteps[slug] via a change listener and re-applied when the detail
renders; verified tick → star-triggered re-render still checked, and tick →
Esc close → reopen still checked. Also fixed: tab buttons now carry
type="button" and aria-controls="board". Everything else already held —
tab order, visible focus (2px teal outline on :focus-visible), Enter/Space
on rows and tabs, Esc closes detail, arrow keys on tabs, aria-sort on
headers, per-protocol star labels + aria-pressed, detail aria-live polite,
palette re-checked (worst 6.20:1). Known limitation, not fixed: 459 tab
stops (198 rows × row + star). Roving tabindex would cut it, but it is a
moderate refactor with real regression risk and the byte budget was already
tight; every control stays reachable with visible focus, and search/filter/
sort cut the walk. If a later round touches row navigation, do roving
tabindex then, with a Playwright check.

Track 3 — small screens: headless renders at 360px and 700px, before and
after the fixes: zero horizontal overflow at both widths (docScrollWidth ==
innerWidth), detail math cards 2 per row at 360, 4 per row at 700, controls
usable, Top-10 and sector summary readable, detail readable. No layout
fixes needed. Captures kept as extra evidence at
~/workspace/makefun/token-radar-01/small-screens/ (4 PNGs); the 3
submission screenshots stay the 1280×900 set.

Bytes: dashboard 63,512 → 63,144 (app.js 47,188 → 45,438; app.css unchanged
10,966; index.html 6,740, +60 for the tab attributes), headroom 2,024 →
2,392. The fixes cost ~1,230 bytes; recovered by trimming comments only
(copy untouched) — the same lesson as v6/v7: comments are bytes, and the
section-marker comments ('// ---- Farm plans', '// ---- Header and model
panel') are verify slice boundaries and must stay byte-identical.

Verification: scripts/verify.mjs 33/33 (31 v7 + 2 new v8: independent
recomputation, detail-focus/tick persistence). Two main.ts runs
byte-identical; out/ matches; screenshots regenerated (dashboard changed);
dossier rebuilt 873,313 bytes (<1.5 MiB), text 63,266 chars (<65,536).

## v9 — Top 10 at a glance, one shape per row (user-flagged from the v8 preview)

Bug: row #1 (Steakhouse Financial) wrapped its why-text onto a second line
starting at the far left edge, while #2–#10 stayed on one line — the list
looked uneven. Cause: the glance button was one flex row with wrap, so a
why-text that did not fit dropped to a new flex line at the container edge.

Fix: every glance row now has the same two-line structure — line 1 is a
flex row (rank + name + value) inside `.t-line1`; line 2 is the why-text as
a block with `padding-left: 38px` (rank min-width 28px + 10px gap), so it
hangs under the name column on every row. The rank span also gained the
`tier1`/`tier2` class the board table already used, so #1–3 show gold and
#4–10 teal in the glance list too (previously the glance ranks were all
teal). Intro line corrected "One line each" → "Two lines each"; why-lines
themselves untouched.

Sweep of the same defect class: sector summary rows measured at 1280px and
700px — all 5 share one left edge and one height at both widths, no fix
needed. Detail math cards share one grid shape and farm steps one list
shape by construction; unchanged.

Measured: at 1280px all 10 glance rows 56px tall, why-left 91px and
name-left 129px on every row (38px apart); at 700px why-left 41px and
name-left 79px on every row, line 1 never wraps, zero horizontal overflow
at both widths. 700px capture: small-screens/v9-700-top10.png.

Bytes: dashboard 63,144 → 63,426 (app.js 45,438 → 45,666; app.css 10,966 →
11,020; index.html unchanged), headroom 2,392 → 2,110 — the fix first cost
492 bytes and broke the 2,000-byte floor, so ~270 bytes were recovered by
shortening comments and merging the tier1 colour rule into the existing
`td.tier1` selector (copy untouched).

Verification: scripts/verify.mjs 34/34 (33 v8 + 1 new v9: glance rows share
one two-line structure with aligned why-text). Two main.ts runs
byte-identical; board.json unchanged (sha256 3c2d65af…); screenshots
regenerated (dashboard changed); dossier rebuilt 828,041 bytes (<1.5 MiB).

## v10 — every other section to the v9 standard (user: "其它的版面也更新一下")

Audit: headless Playwright measurements at 1280px and 700px, before and
after, of every section's text left edge and every repeated row's height.

Found two defect classes. (1) The board's Chains cell showed two chains
and wrapped on long pairs: 21 of 198 rows were 59px tall at 1280px
(177 at 57px); at 700px 79 rows were 59px and 10 rows 80px (three-line
wrap). Every other cell was already uniform — name is two lines by
design (name + slug), category/numbers one line. Fix: the cell now shows
the first chain + how many more (`Ethereum +14` for Upshift's 15 chains,
`Ethereum` for single-chain rows) via a `chainCell()` helper in app.js;
the full chain list is one click away in the detail view's facts line,
and the `td:nth-child(5)` wrap rule is deleted. The Live tab shares the
render path, so its 24 rows are fixed too. (2) Five 2px left-edge
drifts, all from a stray 2px of padding somewhere: intro text at 91px
(border-left 3px on top of 16px padding — padding-left now 14px),
controls bar at 87px (12px/14px padding — now 14px/16px like every other
panel), glance ranks and sector rows at 91px (2px button/li padding —
now 0), reminder/live strips' text at 87px (14px padding — now 16px).
Header/count/footer text stays at 72px, the body edge, aligned with the
panel borders — a second, consistent tier, not a drift.

Measured after: at 1280px every panel's text sits at 89px (intro,
glossary 89/369/649, Top 10, model, sectors, sector rows, controls,
reminders) and all 198 board rows are exactly 57px, 0 outliers; sector
table rows all 37px, glossary items all 59px, detail math cards all
169px, checklist labels all at 123px. At 700px every panel's text sits
at 39px and all 198 board rows are 57px. At 360px zero horizontal
overflow and all rows 57px. Live tab: 24 rows all 57px. Detail view
unchanged in structure (math cards 203px x4 + 151px x2 at 700px —
uniform within each grid row; facts wrap to the same left edge).

Bytes: dashboard 63,426 → 63,446 (app.js 45,666 → 45,729; app.css
11,020 → 10,977; index.html unchanged), headroom 2,110 → 2,090. The
helper first cost ~270 bytes and broke the 2,000-byte floor again, so
~250 bytes came back from trimming comments only (copy untouched).
Lesson, fourth time: the byte budget is spent on comments now, not
features — keep new comments to one line.

Verification: scripts/verify.mjs 36/36 (34 v9 + 2 new v10: one shared
text left edge, chains cell one line). Two main.ts runs byte-identical;
board.json unchanged (sha256 3c2d65af…); screenshots regenerated
(dashboard changed); dossier rebuilt 827,662 bytes (<1.5 MiB).

## v11 — judge's-eye pass + Gemini second opinion (user: "再打磨一轮"; Gemini ideas merged 2026-12-02 16:37)

Track 1 compliance sweep (kit re-read file by file): every requirement
passes — main.ts in root, vendor/makefun-board.ts byte-identical,
dashboard static with no network, board.json 198 rows ranks 1–198,
watchlist 40/40, farm plan per row, 3 screenshots 1280×900 ≤ 512 KiB,
dossier 866,391 bytes (< 1.5 MiB), text 63,614 bytes (< 65,536), LICENSE
MIT. One real gap: `DATA.sectors` in `buildRadar` filtered to
peers ≥ 1, so the 13 board categories with 0 tokenized peers were
missing from the page's sector lookup and 18 rows' detail views printed
the borrowed median with no peer explanation (the why-lines were
correct). Fix: sectors now includes all 13 zero-peer categories — 47
sector lines, every board category covered, each with its top peers
(0 for zero-peer). Still submit-time, parent handles: agent transcripts,
public GitHub repo, README badges + repo About + `.makefun/owner.json`.

Track 2 fresh-reader clarity: 8 sentences fixed in place, numbers
identical — "Size is sublinear" → "Size counts less than one-for-one";
"growth weight 0.35" → "each 1% of 7-day growth moves the price 0.35%";
crash/spike caps gained "at that weight"; "158 early finds" →
"158 below the $50M floor"; sector summary "by their best row" →
"whose best protocol is worth the most"; search "name or slug" →
"name"; detail recomputation line → "re-does this row's maths";
"flat region, not a tuned edge" → "small changes to these values
don't move the board — they weren't picked to flatter one protocol".

Gemini ideas (gemini-3.1-flash-lite via local FCC; `ideas-gemini-v11.md`):
(1) What-If — static, pre-computed with the model's own functions at
global ×1.1 / ×0.9: +10% swaps only #9/#10 (Nonce $102.7M, OnRe
$96.0M); −10% swaps only #7/#8 (dTAO $118.0M, Upshift $106.6M);
nothing new enters either way. Lead line: 7 of the top 10 borrow the
median. (2) Confidence 1–5 — peers ≥10 → 5, 5–9 → 4, 3–4 → 3, 1–2 → 2,
0 → 1; −1 for missing-7d / missing-age / clamped-growth, floor 1;
young and extreme-multiple do not deduct. Distribution {1:21, 2:85,
3:20, 4:35, 5:37}; top 10: 2,2,2,2,3,4,2,5,4,2. Stored as `confidence`
on board.json and data.js rows; definition in the model panel; the score
is text, so colour is never its only carrier. (3) Executive summary —
"In short", 3 sentences after the intro; every figure recomputed from
the board and asserted by verify §11: Risk Curators $9.27B/34 +
Onchain Capital Allocator $2.92B/18 = 59% of $20.71B, both borrow; RWA
$1.50B/16 at ×0.275 (+29% vs ×0.214, 9 peers, median 7d +0.0% vs board
−3.8%); Basis ×0.654/8, median +1.2%, most per locked dollar; Lending
×0.132/16, least of any sector priced off its own peers. No
"undervalued" claim anywhere: only 6 sectors have median 7d > 0, and
only 5 own-peer sectors exist (Lending ×0.132, Yield ×0.191, RWA
×0.275, Dexs ×0.342, Basis ×0.654). (4) Peers behind the multiple —
detail view names the 3 tokenized protocols nearest the median that
priced the row, plus the count; the sector's own three where it priced
the row, the 3 closest to the global median where the row borrows it.
All names from the snapshot. (5) Farm-plan exit audit — seeded sample
of 10 (seed 20261202): 0/10 had an explicit exit condition. Fix: every
step 4 now ends with an exit rule (falling: exit to USDC if locked
value falls another 20%; spike: exit if it falls 20% from its peak;
flat: exit if it falls 20% from the snapshot level), in model.ts and
app.js word for word. Longest farm step 431 → 512 chars, still < 600;
198/198 pass the exit check. (6) Maturity definition — model panel +
dossier + README: an age proxy, not a quality score; Swan DAO 2 days
→ ×0.62.

Bytes: dashboard 63,446 → 67,016 after the features (+3,570), over the
cap by 1,480 — recovered 3,684 by trimming app.js comments only
(5,528 comment bytes inventoried; comments that restated the code were
deleted, the valuable explanations kept; the three verify slice markers
`function r4(n)`, `// ---- Farm plans`, `// ---- Header and model panel`
untouched) → 63,345 (app.js 45,295, app.css 11,260, index.html 6,790),
headroom 2,191. Lesson, fifth time: comments are now the only
compressible material — every new feature must budget its bytes in
comments or copy.

Verification: scripts/verify.mjs 42/42 (36 v10 + 6 new v11: confidence
rule, sector coverage, what-if movers, summary figures, farm exit,
README numbers). Two main.ts runs byte-identical; implied values, ranks
and slugs byte-identical to v10 (board.json sha256 eaf5018e…); the only
board.json changes are the added `confidence` field and the step-4 exit
sentences. Screenshots regenerated (215,956 / 230,737 / 153,799 bytes);
dossier rebuilt 866,391 bytes, text 63,614. 1280/700/360px: zero
horizontal overflow; exec section at 89px/39px; all 198 rows 57px.
Preview `preview/token-radar-v11.html` (245,746 bytes) renders 198
rows with no page errors. Model parameters unchanged.

## v12 — section index + shorter page (user: section index for quick jumping + a shorter page)

Nav: a sticky jump bar under the header, one link per section in page
order — Glossary, In short, What if the median moved?, Top 10 at a
glance, Model, Sectors, compared, Board, Live. It reuses the shared
panel look (same border, padding, left edge) and wraps instead of
scrolling sideways: 46px tall at 1280px, 69px at 700px, 116px at 360px,
zero horizontal overflow at all three widths. Clicking a link opens the
target if it is a collapsed <details>, switches to the Live tab for the
Live link, and moves focus to the target (tabindex -1, preventScroll) so
keyboard and screen-reader users land where the link promised. The
sticky offset is scroll-margin-top 60px at desktop and 130px below
760px — the first version used 60px everywhere and the probe caught
section headings sliding under the taller wrapped nav at 700/360px
(target top 60px vs nav 69/116px); fixed with one media query, then
re-probed: all 24 link clicks (8 links x 3 widths) land focus on the
target with the target fully below the nav.

Shorter page: glossary, model panel and What-If default to collapsed
<details> (the full sector table already was); Board and Top 10 stay
fully visible, Reminders stays visible — it is interactive controls,
not reading material. Vertical spacing tightened 18px -> 14px section
gaps, 14px -> 12px panel padding (horizontal padding untouched: the
v10 left-edge check pins it). Measured page height at 1280px: 13,878
-> 13,392 (-486px; nav itself adds 46px, collapses save ~502px,
spacing ~30px). Per section at 1280px: intro 283 -> 221, exec 346 ->
222, model 369 -> 53, top10 641 -> 637, sectors 291, controls 69,
reminders 187 -> 183, board 11,319 -> 11,315. At 700px: 14,819 ->
14,050 (-769px). Left edges re-measured: still 89px at 1280px, 39px
at 700px; all 198 board rows still 57px.

One label change, forced by the collapse: the glossary's lead
"Words used here:" became the summary "Glossary". Board and Live have
no heading of their own, so their nav labels match the board tabs
("Pre-token board", "Live tokens") — pinned by verify.

Bytes: dashboard 63,345 -> 63,413 (app.js 45,295 -> 44,488, app.css
11,260 -> 11,766, index.html 6,790 -> 7,159), headroom 2,191 -> 2,123.
The nav + collapses cost ~1,750 bytes; recovered by trimming app.js
comments only (copy untouched) — the verify slice markers
`// ---- Farm plans` and `// ---- Header and model panel` untouched.

Verification: scripts/verify.mjs 45/45 (42 v11 + 3 new v12: nav links
land on real sections with matching labels, glossary/model/what-if are
collapsed details with summaries, jump handler opens/switches/focuses).
Two main.ts runs byte-identical; board.json sha256 eaf5018e… unchanged
from v11; top 10 unchanged. Screenshots regenerated (196,062 /
219,308 / 157,518 bytes); dossier rebuilt 829,678 bytes, text 63,445.
Model parameters unchanged.
