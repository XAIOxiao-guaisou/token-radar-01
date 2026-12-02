# Token Radar — token-radar-01

[![make.fun · token-radar-01](https://make.fun/badge/token-radar-01.svg)](https://make.fun/bounty/token-radar-01?utm_source=github&utm_medium=readme&utm_campaign=token-radar-01)
[![rank](https://make.fun/badge/token-radar-01/XAIOxiao-guaisou/token-radar-01/rank.svg)](https://make.fun/bounty/token-radar-01/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=token-radar-01)
[![reward](https://make.fun/badge/token-radar-01/XAIOxiao-guaisou/token-radar-01/reward.svg)](https://make.fun/bounty/token-radar-01?utm_source=github&utm_medium=readme&utm_campaign=token-radar-01)

Built for the make.fun bounty [Build the best token launch radar](https://make.fun/bounty/token-radar-01).

A token launch radar: it prices every pre-token protocol in the sealed
DefiLlama snapshot by what its sector already pays, and tells the reader
how to farm each one.

## The model (radar-2 "comparables")

```
implied = TVL × sector multiple × size damp × growth × maturity
```

- **Sector multiple**: the median market-cap / TVL of the tokenized
  protocols in the same category, read out of the snapshot itself (global
  median where a sector has fewer than 5 tokenized peers). No protocol
  name is ever special-cased.
- **Size damp**: `(TVL / $1B)^-0.15`, clamped to [0.30, 1.60] — sublinear,
  so a $50M protocol earns more per TVL dollar than a $3B one.
- **Growth**: `1 + 0.35 × clamp(change_7d, -50, +100) / 100`, itself clamped
  to [0.50, 2.00] — a crash can never flip the factor negative and a spike
  can never more than double the value through growth alone.
- **Maturity**: `0.55 + 0.45 × ln(1 + min(age, 1095)) / ln(1 + 1095)`; unknown
  age counts as 180 days. Age is capped at 1095 days, so maturity never
  exceeds ×1.00. Maturity is an age proxy, not a quality score: it rewards
  how long a protocol has run with no token, whatever else it has done.
  The youngest row, Swan DAO at 2 days old, scores ×0.62 however strong it
  looks, and the 49 rows under 180 days carry the `young` flag.

Sensitivity (probe in `scripts/sensitivity.mjs`, full table in
`MODEL-NOTES.md`): varying the damp exponent (−0.10/−0.20/−0.25), the
growth weight (0.20/0.50), the maturity curve (730/1460 days, 0.45/0.65
floor) leaves the top 10 untouched (10/10) with Spearman ρ ≥ 0.9995, so
the defaults sit in a flat region and were kept. The one sensitive knob
is the sector fallback: letting a single peer set a sector's multiple
flips rank 1 (Polymarket, priced off Rain's ×400.20 mcap/TVL) and drops
the top-10 overlap to 4/10 (ρ 0.5372), so the ≥ 5-peer rule stays.

The board ranks all 198 rankable pre-token protocols: the 40-protocol
watchlist (the floor) plus 158 early finds below it. Protocols whose
token already trades are kept apart on a Live tab, shown at their market
cap, never mixed into the ranking. Every row carries a six-step farm plan
with cost and time, derived from the protocol's own category, chains, TVL
and age — and every row now carries its reasoning in plain words (see
"Why a row ranks here" below).

## Why a row ranks here (v3)

Each row's detail view explains itself in three sentences, all generated
from the snapshot by `lib/model.ts` — nothing hand-written, nothing about
the name:

1. **The driver** — TVL (and its size rank on the board) and the multiple
   it is priced at, naming whether the multiple is the sector's own or the
   borrowed snapshot-wide median. The top 10 get a two-line version of this
   in the "Top 10 at a glance" summary above the table.
2. **The biggest risk** — the single most material data-quality flag
   (a capped spike, a missing figure, a borrowed multiple, a far-from-median
   sector price, youth, falling momentum), or the unremarkable-inputs line
   when no flag applies.
3. **What would change the ranking** — one counterfactual, repriced with
   the same model, and the most material one wins: pricing the sector off
   its own peers instead of the borrowed median (thin-peer rows — this is
   what the 5-peer guard is for), the global median instead of a sector
   median, flat 7-day growth, or a 10% fall in locked value. It is a
   reprice, never a prediction. The starkest one: Steakhouse Financial
   would be $6.67B instead of $479.3M if Risk Curators priced off its
   single tokenized peer — and Veda would be $17.1M instead of $292.8M.

**Data-quality flags** (shown per row, counted in the model panel):
`thin-peers` (fewer than 5 tokenized peers, 122 rows), `clamped-growth`
(7-day change outside −50% / +100%, 4 rows), `missing-7d` (2 rows),
`missing-age` (7 rows), `young` (under 180 days, 49 rows),
`extreme-multiple` (sector multiple ≥ ×0.50 or ≤ ×0.10, 8 rows).
51 rows carry no flag at all, and the detail view says so.

**Sectors, compared (v5):** the five whose best protocol is worth the most,
up front — rows, multiple (and whether it is borrowed) and top
protocol — with the full 33-sector table one click away, collapsed so it
does not push the board below the fold.

**Farm plans, deepened (v3) and personalised for the top 20 (v5):** every
row's plan names the pool's size in step 2, gives a category-specific
weekly action in step 3 (vault top-up, borrow-and-repay, hedge-and-close,
and so on — twelve variants by category), answers the snapshot's 7-day move
in step 4 (falling TVL: do not add fresh capital; a spike: do not chase
it) and ends step 4 with an explicit exit rule — falling: exit the position
to USDC if locked value falls another 20% from here; a spike: exit if it
falls 20% from its peak; flat: exit if it falls 20% from the snapshot
level — and anchors the position to this board's rank and implied value in
step 6 ("the 14 Nov 2026 snapshot ranked X #N at $Y"), so a later snapshot
can be compared against it. The top 20 rows add one clause each from the
row's own record — chain count in step 2, weekly sizing from the 7-day move
or youth in step 3, and the hold's reason from age and data-quality flags
in step 4; rows 21–198 keep the sector plan. Still six steps of 20–600
characters each, still derived from the protocol's own record — and the page
derives them from the same code, so the page and `board.json` agree on all
198 rows.

## v11 — judge's-eye pass: confidence, what-if, in short

**Confidence 1–5, per row (from data density, not a new model knob):**
10+ tokenized peers in the sector → 5; 5–9 → 4; 3–4 → 3; 1–2 → 2;
none → 1. A missing 7-day change, a missing age, or a capped 7-day
change costs one point (floor 1). Young rows and extreme multiples do
not deduct. Distribution on this board: 21 rows at 1, 85 at 2, 20 at 3,
35 at 4, 37 at 5. The detail view shows the score with its reason in
plain words, and the model panel states the rule. The score is text, so
colour is never its only carrier.

**The peers behind the multiple (v11):** the detail view names the three
tokenized protocols closest to the median that priced the row, plus how
many there are — the sector's own three where the sector priced it, or
the three closest to the snapshot-wide median where the row borrows it.
All names come from the snapshot; the 13 board categories with no
tokenized peer at all now have a comparables line too (they were missing
from the page's sector lookup before v11, so 18 rows' detail views
printed the borrowed median with no peer explanation).

**What if the median moved? (v11):** a static, pre-computed section —
no slider, no re-computation at run time. The global median ±10%
(×0.235 / ×0.192 against ×0.214): +10% swaps only #9 and #10 (Nonce
Capital $102.7M, OnRe $96.0M); −10% swaps only #7 and #8 (Bittensor
dTAO $118.0M, Upshift $106.6M). Nothing new enters the top 10 either
way. The lead line says why it matters: 7 of the top 10 are priced off
the borrowed snapshot-wide median, so the ranking leans on it.

**In short (v11):** three sentences at the top of the page, each number
recomputed from the board: Risk Curators ($9.27B, 34 rows) and Onchain
Capital Allocator ($2.92B, 18 rows) hold 59% of the board's $20.71B and
both borrow the snapshot-wide median; RWA ($1.50B, 16 rows) is priced
off its own 9 peers at ×0.275 — 29% above the global ×0.214 — while its
locked value held flat (+0.0% median) against −3.8% for the board; Basis
Trading pays the most per locked dollar of any sector (×0.654, 8 rows)
and grew (+1.2% median) while most sectors fell, and Lending pays the
least of any sector priced off its own peers (×0.132, 16 rows). No
"undervalued" claim is made anywhere: the summary states only what
sectors are priced at and how their locked value moved.

## Reminders (quiet, snapshot-only)

The dashboard has a small Reminders area under the board controls. Star a
row (☆, first column) and switch a threshold on; the page flags the starred
protocol if the snapshot already crosses it. All three thresholds default
to **off**:

- **TVL 7-day change** — a starred protocol whose locked value moved
  ±10 / 20 / 50% over 7 days in the snapshot.
- **Implied value vs the board median** — a starred protocol priced at
  2× / 5× / 10× the board median implied value, or under 1/2, 1/5, 1/10
  of it.
- **Rank vs the current sort** — a starred protocol whose place under the
  current sort (TVL, 7-day change, age, name) sits 10 / 25 / 50 places
  away from its snapshot rank. Only meaningful while sorted by something
  other than implied value.

Rules: at most one reminder is shown at a time, with a "+N more" count;
each reminder names the protocol, states the snapshot date, and says it
is not live data — this page has no live prices and never pretends to.
A protocol alerts at most once per session per rule, unless something
material changes (its threshold changes, it is unstarred and starred
again, or the sort changes for the rank rule). Dismiss removes one
reminder; Mute hides the strip for the session, with an obvious muted
state and an Unmute control in the settings area. Stars, thresholds and
mutes live only while the page is open — nothing is stored or sent.
The ☆ on a row is the reader's own; the "watchlist" badge on a row is
the snapshot's 40-protocol watchlist, a different thing.

## Run it

```sh
mkdir -p out && MAKEFUN_OUTPUT_DIR=out node main.ts --input <kit>/input/snapshot.json
```

Writes `board.json`, `data.js`, `dashboard/`, `screenshots/` and
`dossier.json` into the output directory. Node 22.18+ required, standard
library only, no network.

## Layout

- `main.ts` — entrypoint: snapshot in, board + dashboard + dossier out.
- `lib/model.ts` — the comparables model, the farm-plan derivation, the
  board builder and the gate self-check.
- `dashboard/` — the static page (board, top-10 summary, sector view,
  detail view with why-line and data-quality notes, filter, live tab).
- `vendor/makefun-board.ts` — the vendored make.fun dossier library.
- `screenshots/` — board (page top), detail and filtered views of the
  dashboard, 1280×900 each. Regenerate after any dashboard change with
  `~/workspace/makefun/tools/shot-radar.mjs` (Playwright + the cached
  headless shell), then rebuild `out/` so the dossier embeds the new shots.

Implied value is this entry's own claim, from the snapshot's own figures.
It is not a prediction that a token will be issued, or when.
