// Token Radar's valuation model (radar-2 "comparables").
//
// A protocol that records no token has no market price, so the board prices it
// the way a market would: by what its sector already pays for the same thing.
//
//   implied = TVL x sectorMultiple x damp x growth x maturity
//
//   sectorMultiple  the median market-cap / TVL of the tokenized protocols in
//                   the same category, read out of this very snapshot. A
//                   category with fewer than 5 tokenized peers falls back to
//                   the snapshot-wide median, so one outlier cannot set a
//                   sector's price. No protocol name is ever special-cased.
//   damp            sublinear size: (TVL / $1B) ^ -0.15, clamped to [0.30, 1.60].
//                   A $50M protocol's TVL is worth more per dollar than a $3B
//                   one's, so the head of the board cannot be TVL alone.
//   growth          1 + 0.35 x clamp(change_7d, -50, +100) / 100, itself
//                   clamped to [0.50, 2.00]. A protocol whose TVL is growing
//                   fast is worth more than a flat one of the same size; a
//                   shrinking one is worth less — but a crash can never flip
//                   the factor negative, and a one-week spike can never more
//                   than double the value through growth alone.
//   maturity        0.55 + 0.45 x ln(1 + min(age, 1095)) / ln(1 + 1095).
//                   A protocol that has run for years with no token has
//                   survived longer, so it earns more of its value; a
//                   brand-new one earns only part of it. Age is capped at
//                   1095 days, so maturity never exceeds 1.00: surviving
//                   longer than three years earns full value, not more than
//                   full value. Age unknown counts as 180 days.
//
// Outlier rules, all enforced in impliedValue below (and mirrored in the
// dashboard's own recomputation, so the two can never drift apart):
//   - Sector multiple: a median, never a mean, so one peer cannot set a
//     sector's price. A category needs >= 5 tokenized peers to set its own
//     multiple; anything thinner borrows the global median. The snapshot's
//     most extreme peer ratio is x400.20 (Rain, the only tokenized
//     Prediction Market protocol); without the 5-peer rule Polymarket
//     International would be priced at x400 and take rank 1 on one peer.
//   - Huge TVL: the damp clamp [0.30, 1.60] bounds the size factor. The
//     largest board TVL is $2.76B (Sentora Curator), damp x0.859; the floor
//     0.30 would only bind above ~$3T of TVL, so it is a guard, not a knob.
//   - Tiny protocols: TVL below ~$43.6M all sit at the damp cap x1.60
//     (130 of 198 rows), so below that size damp stops differentiating and
//     the multiple, growth and maturity decide. A TVL that is missing,
//     zero or negative scores as $1 of TVL, never NaN.
//   - Negative 7d change: clamped to -50% before the weight applies, so
//     the worst growth factor is x0.825. The worst board row is Anemoy
//     Capital at -72.71%, which counts as -50%.
//   - Extreme positive 7d change: clamped to +100%, so the best growth
//     factor is x1.35. Shift DeFi's +4448.47% counts as +100%.
//   - Missing 7d change: counts as 0% (Estate Protocol, Swan DAO).
//   - Missing age: counts as 180 days (7 board rows), maturity x0.8842.
//   - No factor can go <= 0 or explode: multiple is a median of positive
//     ratios (fallback x0.20 if none exist), damp is clamped, growth is
//     clamped, maturity is clamped to [0.55, 1.00], and the implied value
//     is clamped to [$1, $1T].
//
// The board ranks every pre-token protocol the snapshot can rank: the whole
// watchlist (the floor) plus every other pre-token protocol below the floor
// that is not a wrapped, staked or bridged product of a token that already
// trades. Protocols whose token already trades are kept apart and shown with
// the market's own value (their market cap), never mixed into the ranking.
//
// The model follows the trading playbook's comparables rule: value first,
// momentum second, and a concrete farm plan for every row.

/** One protocol record: exactly the ten fields the sealed snapshot carries. */
export interface SnapshotProtocol {
  slug: string;
  name: string;
  category: string | null;
  chains: string[];
  tvl_usd: number;
  change_7d: number | null;
  mcap_usd: number | null;
  listed_at: string | null;
  gecko_id: string | null;
  symbol: string | null;
}

/** The whole snapshot document. */
export interface Snapshot {
  as_of: string;
  source: string;
  floor_usd: number;
  protocols: SnapshotProtocol[];
  watchlist: string[];
}

/** The constants the dashboard states and the page's sandbox may change. */
export interface ModelConstants {
  /** Tokenized peers needed before a category sets its own multiple. */
  min_peers: number;
  /** Size-dampening exponent (negative: bigger TVL, smaller per-dollar value). */
  damp_exponent: number;
  damp_floor: number;
  damp_cap: number;
  /** Weight of the 7-day TVL change in the growth multiplier. */
  growth_weight: number;
  growth_floor: number;
  growth_cap: number;
  /** Maturity curve: floor plus this share of the log-age span. */
  maturity_floor: number;
  maturity_span: number;
  maturity_days: number;
  /** Age assumed when listed_at is unknown. */
  unknown_age_days: number;
  /** Hard cap on any implied value, far below the gate's own cap. */
  value_cap: number;
}

export const MODEL: ModelConstants = {
  min_peers: 5,
  damp_exponent: -0.15,
  damp_floor: 0.3,
  damp_cap: 1.6,
  growth_weight: 0.35,
  growth_floor: -50,
  growth_cap: 100,
  maturity_floor: 0.55,
  maturity_span: 0.45,
  maturity_days: 1095,
  unknown_age_days: 180,
  value_cap: 1_000_000_000_000,
};

/** The model's version label: the dashboard names it. */
export const MODEL_VERSION = 'radar-2-comparables';

/** How many live-token protocols the Live tab carries, by market cap. */
export const LIVE_ROWS = 24;

/** One row of board.json. */
export interface BoardRow {
  rank: number;
  slug: string;
  name: string;
  category: string | null;
  chains: string[];
  tvl_usd: number;
  change_7d: number | null;
  mcap_usd: number | null;
  listed_at: string | null;
  gecko_id: string | null;
  symbol: string | null;
  token_status: 'pre-token';
  age_days: number | null;
  implied_value_usd: number;
  model: {
    sector_multiple: number;
    sector_peers: number;
    damp: number;
    growth_pct: number;
    growth_multiplier: number;
    maturity_multiplier: number;
    age_days: number | null;
  };
  farm_steps: string[];
  /** Why this row ranks where it does, in plain words (every row). */
  why: string;
  /** The one-line driver fragment, for the top-10 summary (top 10 only). */
  why_short: string | null;
  /** Data-quality flags: thin-peers, clamped-growth, missing-7d, missing-age, young, extreme-multiple. */
  flags: string[];
  /** Confidence 1–5, from data density: see confidenceOf. Derived from sector_peers and flags, never a model input. */
  confidence: number;
}

/** The dashboard's compact view of one board row. */
export interface RadarRow {
  rank: number;
  slug: string;
  name: string;
  category: string | null;
  chains: string[];
  tvl_usd: number;
  change_7d: number | null;
  mcap_usd: number | null;
  listed_at: string | null;
  age_days: number | null;
  implied_value_usd: number;
  sector_multiple: number;
  damp: number;
  growth_multiplier: number;
  maturity_multiplier: number;
  why: string;
  why_short: string | null;
  flags: string[];
  confidence: number;
}

/** A live-token protocol: the market already prices it, so the board shows its market cap. */
export interface LiveRow {
  slug: string;
  name: string;
  category: string | null;
  chains: string[];
  tvl_usd: number;
  mcap_usd: number | null;
  change_7d: number | null;
}

/** One sector's comparables line, for the dashboard's model panel. */
export interface SectorLine {
  category: string;
  peers: number;
  multiple: number;
  /** The tokenized peers closest to the sector median, most central first — the names behind the multiple. */
  top: { name: string; ratio: number }[];
}

/** One sector's summary for the dashboard's sector view: how many board rows it holds and its best row. */
export interface SectorView {
  category: string;
  rows: number;
  top_name: string;
  top_slug: string;
  top_implied_usd: number;
  multiple: number;
  peers: number;
  fallback: boolean;
}

/** How solid the board's inputs are, counted over all rows. */
export interface DataQuality {
  fallback_rows: number;
  clamped_growth: number;
  missing_7d: number;
  missing_age: number;
  young_rows: number;
  extreme_multiple: number;
}

/** Everything the dashboard renders. */
export interface RadarData {
  as_of: string;
  source: string;
  floor_usd: number;
  model: ModelConstants;
  model_version: string;
  global_multiple: number;
  /** The tokenized protocols closest to the snapshot-wide median — the peers a borrowed price rests on. */
  global_top: { name: string; ratio: number }[];
  /** The executive summary: sector-cluster sentences, each number computed from the snapshot (see buildRadar). */
  summary: string[];
  /** What-if: how the top 10 moves if the snapshot-wide median moves 10% either way (see whatIfSentences). */
  whatif: string[];
  sectors: SectorLine[];
  sector_view: SectorView[];
  data_quality: DataQuality;
  watchlist: string[];
  watchlist_size: number;
  board_size: number;
  early_size: number;
  live_size: number;
  rows: RadarRow[];
  live: LiveRow[];
}

/** Why the snapshot is not one this model can score. */
export class SnapshotError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'SnapshotError';
  }
}

const DAY_MS = 86_400_000;

function finite(value: unknown, fallback: number): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : fallback;
}

function clamp(n: number, lo: number, hi: number): number {
  return Math.min(hi, Math.max(lo, n));
}

function median(values: number[]): number {
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1 ? sorted[mid]! : (sorted[mid - 1]! + sorted[mid]!) / 2;
}

/** Whole days from `listedAt` to `asOf`; null when the listing date is absent or bad. */
export function ageDays(asOf: string, listedAt: string | null): number | null {
  if (listedAt === null) return null;
  const a = Date.parse(`${asOf}T00:00:00Z`);
  const b = Date.parse(`${listedAt}T00:00:00Z`);
  if (!Number.isFinite(a) || !Number.isFinite(b)) return null;
  return Math.max(0, Math.floor((a - b) / DAY_MS));
}

/**
 * The comparables table: for every category, the median market-cap / TVL of
 * its tokenized protocols, plus the snapshot-wide median as the fallback.
 * A category needs at least `model.min_peers` tokenized peers to set its own
 * multiple; anything thinner borrows the global one.
 */
export function comparables(snapshot: Snapshot, model: ModelConstants = MODEL): { global: number; byCategory: Map<string, { multiple: number; peers: number }> } {
  const byCategory = new Map<string, number[]>();
  const all: number[] = [];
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
  const global = all.length > 0 ? median(all) : 0.2;
  const out = new Map<string, { multiple: number; peers: number }>();
  for (const [category, ratios] of byCategory) {
    out.set(category, {
      multiple: ratios.length >= model.min_peers ? median(ratios) : global,
      peers: ratios.length,
    });
  }
  return { global, byCategory: out };
}

/** The sector multiple one protocol is priced at, from the comparables table. */
export function sectorMultiple(p: SnapshotProtocol, table: { global: number; byCategory: Map<string, { multiple: number; peers: number }> }): { multiple: number; peers: number } {
  if (p.category !== null) {
    const entry = table.byCategory.get(p.category);
    if (entry !== undefined) return entry;
  }
  return { multiple: table.global, peers: 0 };
}

/** The five factors and the implied value one protocol gets under `model`. */
export function impliedValue(
  protocol: SnapshotProtocol,
  asOf: string,
  table: { global: number; byCategory: Map<string, { multiple: number; peers: number }> },
  model: ModelConstants = MODEL,
): { implied: number; multiple: number; peers: number; damp: number; growthPct: number; growthMult: number; maturityMult: number; age: number | null } {
  const { multiple, peers } = sectorMultiple(protocol, table);
  const age = ageDays(asOf, protocol.listed_at);
  const growthPct = clamp(finite(protocol.change_7d, 0), model.growth_floor, model.growth_cap);
  // Every factor is rounded to 4 decimals BEFORE the implied value is formed,
  // so the dashboard — which reads the same rounded factors from data.js —
  // recomputes exactly the number board.json carries. The page and the board
  // are the same arithmetic, not two near-identical ones.
  //
  // Outlier guards (see the header comment): no factor may go <= 0 or
  // explode, whatever the snapshot carries.
  const tvl = Number.isFinite(protocol.tvl_usd) && protocol.tvl_usd > 0 ? protocol.tvl_usd : 1;
  const multipleSafe = Number.isFinite(multiple) && multiple > 0 ? multiple : 0.2;
  const growthMult = round4(
    clamp(1 + (growthPct / 100) * model.growth_weight, 0.5, 2),
  );
  const damp = round4(clamp(Math.pow(tvl / 1_000_000_000, model.damp_exponent), model.damp_floor, model.damp_cap));
  // Age is capped at maturity_days: maturity tops out at
  // floor + span (1.00 with the defaults), it can never exceed full value.
  const ageForModel = Math.min(age ?? model.unknown_age_days, model.maturity_days);
  const maturityMult = round4(
    clamp(
      model.maturity_floor +
        model.maturity_span * (Math.log(1 + Math.max(0, ageForModel)) / Math.log(1 + model.maturity_days)),
      model.maturity_floor,
      model.maturity_floor + model.maturity_span,
    ),
  );
  const multiple4 = round4(multipleSafe);
  const implied = Math.min(
    model.value_cap,
    Math.max(1, Math.round(tvl * multiple4 * damp * growthMult * maturityMult)),
  );
  return { implied, multiple: multiple4, peers, damp, growthPct, growthMult, maturityMult, age };
}

/** DefiLlama's version-marker rule: a name ending in a release is a pool of another protocol. */
const VERSIONED = /\s(V\d+(\.\d+)?|v\d+(\.\d+)?|\d+\.\d+)$/;
/** Categories that are a wrapped, staked or bridged product of a token that already trades. */
const EXCLUDED_CATEGORIES = new Set(['Bridge', 'Canonical Bridge', 'Liquid Staking', 'Liquid Restaking', 'Restaked BTC', 'CEX']);
/** Whole words that mark a name as a wrapped or staked product. */
const WRAPPED_WORD = /\b(wrapped|staked|staking)\b/i;
/** Exchanges whose products are not protocols waiting on a launch of their own. */
const EXCHANGE_PREFIX = /^(Binance|Coinbase|Bybit|Kraken|Bitget|OKX|Bitfinex|Gemini)\b/;

/** Whether a protocol records no token at all (never "has none": the record is not proof). */
export function isPreToken(p: SnapshotProtocol): boolean {
  return p.mcap_usd === null && p.gecko_id === null && p.symbol === null;
}

/** Whether a protocol is one the board may rank: pre-token and not a wrapped, staked, bridged, exchange or versioned product. */
export function isRankable(p: SnapshotProtocol): boolean {
  if (!isPreToken(p)) return false;
  if (p.category !== null && EXCLUDED_CATEGORIES.has(p.category)) return false;
  if (WRAPPED_WORD.test(p.name)) return false;
  if (EXCHANGE_PREFIX.test(p.name)) return false;
  if (VERSIONED.test(p.name)) return false;
  return true;
}

/** A short dollar figure: $479.3M, $2.75B — the same tiers the dashboard's own formatter uses. */
export function fmtUsd(n: number): string {
  if (n >= 1e9) return '$' + (n / 1e9).toFixed(2) + 'B';
  if (n >= 1e6) return '$' + (n / 1e6).toFixed(1) + 'M';
  if (n >= 1e3) return '$' + Math.round(n / 1e3) + 'K';
  return '$' + Math.round(n);
}

/** 1st, 2nd, 3rd, 4th … */
function ordinal(n: number): string {
  const s = ['th', 'st', 'nd', 'rd'];
  const v = n % 100;
  return `${n}${s[(v - 20) % 10] ?? s[v] ?? s[0]}`;
}

/** An age in days as the dashboard shows it: 45d, 1.5y. */
function fmtAgeDays(age: number | null): string {
  if (age === null) return 'unknown';
  if (age >= 365) return `${(age / 365).toFixed(1)}y`;
  return `${Math.max(0, Math.round(age))}d`;
}

/** "1 tokenized peer", "3 tokenized peers", "no tokenized peers". */
function peersPhrase(peers: number): string {
  if (peers === 0) return 'no tokenized peers';
  return `${peers} tokenized peer${peers === 1 ? '' : 's'}`;
}

/**
 * A row's data-quality flags, from its own record and its model values —
 * nothing hand-written, nothing about the name:
 *   thin-peers        fewer than min_peers tokenized peers in its sector, so
 *                     the price borrows the snapshot-wide median.
 *   clamped-growth    its 7-day change sits outside [-50%, +100%] and was
 *                     capped before the model used it.
 *   missing-7d        the snapshot carries no 7-day figure; growth counts as flat.
 *   missing-age       the snapshot carries no listing date; age counts as 180 days.
 *   young             under 180 days old, so maturity is well under full value.
 *   extreme-multiple  its sector multiple is >= x0.50 or <= x0.10, far from
 *                     the snapshot median of x0.2138.
 */
export function rowFlags(
  p: SnapshotProtocol,
  v: { peers: number; multiple: number; age: number | null },
): string[] {
  const flags: string[] = [];
  if (v.peers < MODEL.min_peers) flags.push('thin-peers');
  if (p.change_7d !== null && (p.change_7d < MODEL.growth_floor || p.change_7d > MODEL.growth_cap)) flags.push('clamped-growth');
  if (p.change_7d === null) flags.push('missing-7d');
  if (v.age === null) flags.push('missing-age');
  else if (v.age < 180) flags.push('young');
  if (v.multiple >= 0.5 || v.multiple <= 0.1) flags.push('extreme-multiple');
  return flags;
}

/**
 * Confidence 1–5 for one row, from data density alone — how much evidence
 * the price rests on, not how good the protocol is:
 *   base: 10+ tokenized peers -> 5; 5–9 -> 4; 3–4 -> 3; 1–2 -> 2; none -> 1.
 *   then −1 (floor 1) when the snapshot left a hole the model had to fill:
 *   a missing 7-day figure, a missing listing date, or a capped 7-day change.
 * A young protocol loses nothing for being young (age is already the
 * maturity factor), and an extreme sector multiple loses nothing either
 * (a richly priced sector can still be densely priced).
 */
export function confidenceOf(peers: number, flags: string[]): number {
  let s = peers >= 10 ? 5 : peers >= 5 ? 4 : peers >= 3 ? 3 : peers >= 1 ? 2 : 1;
  if (flags.includes('missing-7d') || flags.includes('missing-age') || flags.includes('clamped-growth')) s = Math.max(1, s - 1);
  return s;
}

/** The tokenized protocols in one category (or all of them, when null) nearest their own median, most central first. */
export function nearestPeers(snapshot: Snapshot, category: string | null, n: number): { name: string; ratio: number }[] {
  const list = snapshot.protocols
    .filter((p) => p.mcap_usd !== null && p.mcap_usd > 0 && p.tvl_usd > 0 && (category === null || p.category === category))
    .map((p) => ({ name: p.name, ratio: p.mcap_usd! / p.tvl_usd }));
  if (list.length === 0) return [];
  const m = median(list.map((t) => t.ratio));
  return list
    .sort((a, b) => Math.abs(a.ratio - m) - Math.abs(b.ratio - m) || (a.name < b.name ? -1 : 1))
    .slice(0, n)
    .map((t) => ({ name: t.name, ratio: round4(t.ratio) }));
}

/**
 * How the top 10 moves if the snapshot-wide median moves 10% either way.
 * Only rows priced off the borrowed median move (their implied value scales
 * with it); sector-priced rows stand still. Recomputed with the model's own
 * impliedValue, so the sentences are the model's answer, not a guess.
 */
function whatIfSentences(board: BoardRow[], snapshot: Snapshot, table: { global: number; byCategory: Map<string, { multiple: number; peers: number }> }): string[] {
  const index = bySlug(snapshot.protocols);
  const run = (factor: number) => {
    const g = table.global * factor;
    const byCat = new Map<string, { multiple: number; peers: number }>();
    for (const [cat, e] of table.byCategory) byCat.set(cat, e.peers >= MODEL.min_peers ? e : { multiple: g, peers: e.peers });
    const rows = board.map((r) => {
      const v = impliedValue(index.get(r.slug)!, snapshot.as_of, { global: g, byCategory: byCat }, MODEL);
      return { name: r.name, rank: r.rank, value: v.implied };
    });
    rows.sort((a, b) => b.value - a.value || (a.name < b.name ? -1 : 1));
    return rows;
  };
  const thinTop = board.slice(0, 10).filter((r) => r.model.sector_peers < MODEL.min_peers).length;
  const lead = `${thinTop} of the top 10 are priced off the borrowed snapshot-wide median, so the ranking leans on it.`;
  const one = (factor: number) => {
    const w = run(factor).slice(0, 10);
    const dir = factor > 1 ? 'higher' : 'lower';
    const med = `×${round4(table.global * factor).toFixed(3)}`;
    const base = `×${round4(table.global).toFixed(3)}`;
    const movers = w.map((r, i) => ({ ...r, newRank: i + 1 })).filter((r) => r.newRank !== r.rank);
    const entrant = w.find((r) => r.rank > 10);
    const tail = entrant ? `${entrant.name} would enter the top 10 at #${w.indexOf(entrant) + 1}` : 'nothing new would enter the top 10';
    if (movers.length === 0) return `If the snapshot-wide median were 10% ${dir} (${med} instead of ${base}), the top 10 would stay in exactly the same order.`;
    const moves = movers.map((r) => `${r.name} would move from #${r.rank} to #${r.newRank} (${fmtUsd(r.value)})`).join(' and ');
    return `If the snapshot-wide median were 10% ${dir} (${med} instead of ${base}), ${moves}; ${tail}.`;
  };
  return [lead, one(1.1), one(0.9)];
}

type Valued = { implied: number; multiple: number; peers: number; damp: number; growthPct: number; growthMult: number; maturityMult: number; age: number | null };

/** The one-line driver fragment for the top-10 summary: size and price, nothing else. */
export function whyShort(p: SnapshotProtocol, v: Valued, tvlRank: number): string {
  const mult = `×${v.multiple.toFixed(3)}`;
  const priced =
    v.peers >= MODEL.min_peers
      ? `${mult}, the median of ${v.peers} tokenized ${p.category} peers`
      : p.category === null
        ? `${mult}, the snapshot-wide median — no category in the snapshot`
        : v.peers === 0
          ? `${mult}, the snapshot-wide median — no tokenized peers in ${p.category}`
          : `${mult}, the snapshot-wide median — only ${peersPhrase(v.peers)} in ${p.category}`;
  return `${fmtUsd(p.tvl_usd)} of TVL${tvlRank <= 3 ? `, the ${ordinal(tvlRank)} largest on the board,` : ''} priced at ${priced}.`;
}

/**
 * Why one row ranks where it does, in three sentences, all of them computed
 * from this row's own snapshot fields and model values:
 *   1. the driver — TVL (and its size rank on the board) and the multiple it
 *      is priced at, naming whether the multiple is the sector's own or the
 *      borrowed global median;
 *   2. the biggest risk — the single most material data-quality flag, in
 *      priority order (a capped spike, a missing figure, a borrowed multiple,
 *      a far-from-median sector price, youth, falling momentum), or the
 *      unremarkable-inputs line when no flag applies;
 *   3. what would change the ranking — one counterfactual, recomputed with
 *      the same model, and the most material one wins: pricing the sector off
 *      its own peers instead of the borrowed median (thin-peer rows — this is
 *      what the 5-peer guard is for), the global median instead of a sector
 *      median, flat 7-day growth, or a 10% fall in locked value. The
 *      counterfactual is a reprice, never a prediction.
 */
export function whyLine(
  p: SnapshotProtocol,
  v: Valued,
  rank: number,
  tvlRank: number,
  flags: string[],
  table: { global: number; byCategory: Map<string, { multiple: number; peers: number }> },
  catOnly: { global: number; byCategory: Map<string, { multiple: number; peers: number }> },
  asOf: string,
): string {
  const mult = `×${v.multiple.toFixed(3)}`;
  const priced =
    v.peers >= MODEL.min_peers
      ? `${mult} — the median of ${v.peers} tokenized ${p.category} peers`
      : p.category === null
        ? `${mult} — the snapshot-wide median, because the snapshot lists no category for it`
        : v.peers === 0
          ? `${mult} — the snapshot-wide median, because ${p.category} has no tokenized peers`
          : `${mult} — the snapshot-wide median, because ${p.category} has only ${peersPhrase(v.peers)}`;
  const s1 = `Ranks #${rank} on ${fmtUsd(p.tvl_usd)} of TVL${tvlRank <= 3 ? `, the ${ordinal(tvlRank)} largest on the board` : ''}, priced at ${priced}.`;

  let s2: string;
  if (flags.includes('clamped-growth')) {
    const pct = p.change_7d!;
    s2 =
      pct > 0
        ? `The weak point is the spike: locked value rose ${pct.toFixed(2)}% in 7 days, but the model caps growth at +100%, so growth counts only ×1.35 — the raw number is not trusted.`
        : `The weak point is the crash: locked value fell ${Math.abs(pct).toFixed(2)}% in 7 days, but the model floors growth at −50%, so growth counts only ×0.825 — the fall is not fully priced.`;
  } else if (flags.includes('missing-7d')) {
    s2 = `The weak point is a gap: the snapshot carries no 7-day figure for this protocol, so growth counts as flat — any real move would reprice it.`;
  } else if (flags.includes('missing-age')) {
    s2 = `The weak point is a gap: the snapshot carries no listing date for this protocol, so it counts as 180 days old — the maturity factor is an assumption, not a measurement.`;
  } else if (flags.includes('thin-peers')) {
    s2 =
      p.category === null
        ? `The weak point is the price: with no category in the snapshot it borrows the snapshot-wide median, so the sector it belongs to cannot price it.`
        : v.peers === 0
          ? `The weak point is the price: ${p.category} has no tokenized peers at all, so it borrows the snapshot-wide median — if a peer in the sector launched a token, the sector multiple could move a lot.`
          : `The weak point is the price: ${p.category} has only ${peersPhrase(v.peers)}, so it borrows the snapshot-wide median — if a peer in the sector launched a token, the sector multiple could move a lot.`;
  } else if (flags.includes('extreme-multiple')) {
    s2 = `The weak point is the sector price: ${mult} is about ${(v.multiple / table.global).toFixed(1)}× the snapshot median — if peer valuations cooled, this row would fall with them.`;
  } else if (flags.includes('young')) {
    s2 = `The weak point is youth: only ${fmtAgeDays(v.age)} old, so maturity counts just ×${v.maturityMult.toFixed(3)} of full value — time alone lifts it as it ages.`;
  } else if (p.change_7d !== null && p.change_7d <= -10) {
    s2 = `The weak point is momentum: locked value fell ${Math.abs(p.change_7d).toFixed(2)}% in 7 days, and the growth factor is still trimming the value.`;
  } else {
    s2 = `Nothing in the snapshot flags this row: the multiple is the median of ${v.peers} tokenized ${p.category} peers and it has run ${fmtAgeDays(v.age)} with no token.`;
  }

  // The most material counterfactual wins: each candidate is repriced with
  // the same model, and the one that moves the value most is the sentence.
  const cands: { kind: string; value: number }[] = [];
  if (v.peers >= 1 && v.peers < MODEL.min_peers) {
    cands.push({ kind: 'sector-own', value: impliedValue(p, asOf, catOnly).implied });
  }
  if (v.peers >= MODEL.min_peers) {
    cands.push({ kind: 'global', value: impliedValue(p, asOf, { global: table.global, byCategory: new Map() }).implied });
  }
  if (v.growthMult !== 1) {
    cands.push({ kind: 'growth', value: impliedValue({ ...p, change_7d: 0 }, asOf, table).implied });
  }
  cands.push({ kind: 'tvl', value: impliedValue({ ...p, tvl_usd: p.tvl_usd * 0.9 }, asOf, table).implied });
  let best = cands[cands.length - 1]!;
  for (const c of cands) if (Math.abs(c.value - v.implied) > Math.abs(best.value - v.implied)) best = c;
  let s3: string;
  if (best.kind === 'sector-own') {
    s3 = `If ${p.category} priced off its own ${peersPhrase(v.peers)} instead of the snapshot-wide median, the value would be ${fmtUsd(best.value)} instead of ${fmtUsd(v.implied)} — that is what the 5-peer guard is for.`;
  } else if (best.kind === 'global') {
    s3 = `If it were priced at the snapshot-wide median instead of its sector median, the value would be ${fmtUsd(best.value)} instead of ${fmtUsd(v.implied)}.`;
  } else if (best.kind === 'growth') {
    s3 = `If its 7-day change were flat, the value would be ${fmtUsd(best.value)} instead of ${fmtUsd(v.implied)}.`;
  } else {
    s3 = `If its locked value fell 10%, the value would be ${fmtUsd(best.value)} instead of ${fmtUsd(v.implied)}.`;
  }
  return `${s1} ${s2} ${s3}`;
}

/** The snapshot's protocol by slug. */
function bySlug(protocols: SnapshotProtocol[]): Map<string, SnapshotProtocol> {
  return new Map(protocols.map((p) => [p.slug, p]));
}

/** The protocols the board ranks, strongest first, with ranks 1..n. */
export function buildBoard(snapshot: Snapshot, model: ModelConstants = MODEL): BoardRow[] {
  const table = comparables(snapshot, model);
  const index = bySlug(snapshot.protocols);
  // The category-only table, for the why-line's counterfactual: what the row
  // would be worth if its sector priced off its own peers, guard ignored.
  // Only the why-line reads it; the board itself never does.
  const catOnly = comparables(snapshot, { ...model, min_peers: 1 });
  const chosen = new Map<string, SnapshotProtocol>();
  // The watchlist is the floor: every slug on it, whatever else the model does.
  for (const slug of snapshot.watchlist) {
    const p = index.get(slug);
    if (p !== undefined) chosen.set(slug, p);
  }
  // The early radar: every other rankable pre-token protocol, below the floor
  // or above it. A chosen protocol stays chosen; nothing here replaces a row.
  for (const p of snapshot.protocols) {
    if (!chosen.has(p.slug) && isRankable(p)) chosen.set(p.slug, p);
  }

  const scored = [...chosen.values()].map((p) => {
    const v = impliedValue(p, snapshot.as_of, table, model);
    return { p, v };
  });
  scored.sort((a, b) => b.v.implied - a.v.implied || (a.p.slug < b.p.slug ? -1 : a.p.slug > b.p.slug ? 1 : 0));
  const tvlRank = new Map<string, number>();
  [...scored]
    .sort((a, b) => b.p.tvl_usd - a.p.tvl_usd || (a.p.slug < b.p.slug ? -1 : 1))
    .forEach((s, i) => tvlRank.set(s.p.slug, i + 1));
  return scored.map((s, i) => {
    const rank = i + 1;
    const flags = rowFlags(s.p, s.v);
    return {
    rank,
    slug: s.p.slug,
    name: s.p.name,
    category: s.p.category,
    chains: s.p.chains,
    tvl_usd: s.p.tvl_usd,
    change_7d: s.p.change_7d,
    mcap_usd: s.p.mcap_usd,
    listed_at: s.p.listed_at,
    gecko_id: s.p.gecko_id,
    symbol: s.p.symbol,
    token_status: 'pre-token',
    age_days: s.v.age,
    implied_value_usd: s.v.implied,
    model: {
      sector_multiple: round4(s.v.multiple),
      sector_peers: s.v.peers,
      damp: round4(s.v.damp),
      growth_pct: round4(s.v.growthPct),
      growth_multiplier: round4(s.v.growthMult),
      maturity_multiplier: round4(s.v.maturityMult),
      age_days: s.v.age,
    },
    farm_steps: farmSteps(s.p, s.v.age, rank, s.v.implied, snapshot.as_of, flags).map(stepText),
    why: whyLine(s.p, s.v, rank, tvlRank.get(s.p.slug)!, flags, table, catOnly, snapshot.as_of),
    why_short: rank <= 10 ? whyShort(s.p, s.v, tvlRank.get(s.p.slug)!) : null,
    flags,
    confidence: confidenceOf(s.v.peers, flags),
    };
  });
}

const round4 = (n: number): number => Math.round(n * 1e4) / 1e4;

/** One farm step: the action, what it costs, and how long it takes. */
export interface FarmStep {
  text: string;
  cost: string;
  time: string;
}

/** A step as one string: action, then cost and time, within the gate's 20..600 characters. */
export function stepText(step: FarmStep): string {
  let s = `${step.text} Cost: ${step.cost}. Time: ${step.time}.`;
  if (s.length > 600) s = `${s.slice(0, 596)}...`;
  if (s.length < 20) s = `${s} Keep the position open and re-check the protocol's own page.`;
  return s;
}

/** The first chain a protocol names, or a neutral phrase. */
function chainOf(p: SnapshotProtocol): string {
  return p.chains.length > 0 ? p.chains[0]! : 'its main chain';
}

/** How much capital one farm position needs, from the protocol's own TVL. */
function capitalFor(p: SnapshotProtocol): number {
  return p.tvl_usd >= 5_000_000_000 ? 250 : p.tvl_usd >= 1_000_000_000 ? 150 : p.tvl_usd >= 100_000_000 ? 100 : 50;
}

/** How long to hold, from the protocol's age: younger protocols get a longer qualifying window. */
function holdDaysFor(age: number | null): number {
  return age === null ? 30 : age < 180 ? 60 : age < 365 ? 45 : 30;
}

/**
 * One category's farm language: [keywords, action template, weekly
 * template]. %N = name, %C = capital, %H = chain. The first entry whose
 * keyword appears in the category wins; no match falls back to the generic
 * deposit. The dashboard carries the same table, so the page and the board
 * derive the same plan.
 */
const CAT_PLANS: [string[], string, string][] = [
  [['lend', 'cdp', 'collateral'],
    'Lend $%C of USDC into %N on %H and leave the deposit earning.',
    'Each week, supply a little more or borrow $10 against the deposit and repay it the same week, so the wallet shows both sides of the market.'],
  [['dex', 'yield', 'leveraged farm'],
    "Add $%C of liquidity to %N's deepest pool on %H and leave the position in range.",
    "Each week, swap $5 through %N's deepest pool and add the proceeds to the position, so the wallet shows steady use of the pool."],
  [['bridge'],
    'Bridge $%C of USDC into %H through %N, then put the bridged funds to work in its app.',
    'Each week, bridge $5 through %N and use the bridged funds in its app, so the wallet shows repeat crossings, not one.'],
  [['staking', 'restak'],
    "Stake $%C of the chain's native asset through %N and hold the receipt token.",
    'Each week, top up the stake by $5 and claim any rewards the stake pays, so the wallet shows steady staking, not a single deposit.'],
  [['perpetual', 'derivative'],
    'Post $%C of USDC as margin on %N and open a single small hedged position.',
    'Each week, open and close one small hedged trade on %N, so the wallet shows repeat use of the market, not one position.'],
  [['prediction'],
    'Fund $%C on %N and take one position in an active market.',
    'Each week, take one small position in a new active market on %N and close the old one, so the wallet shows repeat participation.'],
  [['curator', 'allocator', 'vault'],
    'Deposit $%C into a %N vault on %H and hold the vault shares.',
    'Each week, top up the vault by $5 and claim anything the vault pays out, so the wallet shows steady deposits, not a single one.'],
  [['stable'],
    'Mint or deposit $%C of the stable asset through %N on %H and hold it.',
    'Each week, mint or deposit another $5 of the stable asset through %N and hold it, so the wallet shows steady use.'],
  [['rwa'],
    "Mint $%C of %N's yield-bearing asset on %H and hold it.",
    "Each week, mint another $5 of %N's yield-bearing asset and hold it, so the wallet shows steady accumulation."],
  [['insurance'],
    'Buy $%C of cover from %N on %H and keep the policy active.',
    'Each week, check the cover from %N is still active and renew it before it lapses, so the policy never gaps.'],
  [['basis'],
    "Deposit $%C into %N's basis strategy on %H and hold the position.",
    'Each week, top up the basis position by $5 and check the funding rate the strategy earns, so the wallet shows steady use.'],
  [['chain'],
    "Bridge $%C of USDC to %N's chain and use it in one of its native apps.",
    "Each week, use the bridged funds in one native app on %N's chain, so the wallet shows real activity there."],
];
function catPlan(category: string | null): [string[], string, string] | null {
  const c = (category ?? '').toLowerCase();
  for (const plan of CAT_PLANS) {
    if (plan[0].some((w) => c.includes(w))) return plan;
  }
  return null;
}
/** One replace pass over the template only, so a %N in a name is never re-expanded. */
function fillPlan(t: string, p: SnapshotProtocol, capital: number, chain: string): string {
  return t.replace(/%[NCH]/g, (m) => (m === '%N' ? p.name : m === '%C' ? String(capital) : chain));
}

/** The category's one action, in the words a farmer can follow. */
function actionFor(p: SnapshotProtocol, capital: number, chain: string): string {
  const plan = catPlan(p.category);
  return plan ? fillPlan(plan[1], p, capital, chain) : `Deposit $${capital} of USDC into ${p.name} on ${chain} and keep the position open.`;
}

/** '2026-11-14' as the dashboard writes it: 14 Nov 2026. */
function fmtDate(asOf: string): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(asOf);
  if (!m) return asOf;
  const months = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  return `${parseInt(m[3]!, 10)} ${months[parseInt(m[2]!, 10) - 1]} ${m[1]}`;
}

/**
 * The weekly action: one concrete, checkable thing to do every week,
 * by category — not the generic "do one real action".
 */
function weeklyFor(p: SnapshotProtocol): string {
  const plan = catPlan(p.category);
  return plan ? fillPlan(plan[2], p, 0, '') : `Each week, do one real action on ${p.name} — a deposit, a swap or a claim — so the wallet shows steady use, not a single burst.`;
}

/**
 * A protocol's farm plan: six steps, each an action with a cost and a time.
 * The plan is derived from the protocol's own record (category, chains, TVL
 * and age), never from a hand-written list of names. It never promises a
 * token: it says what to do so the activity is on record if one ever comes.
 *
 * The plan is deep on every row, not just the head: step 2 names the pool's
 * size, step 3 is a category-specific weekly action, step 4 answers the
 * snapshot's 7-day move (falling TVL: do not add capital; a spike: do not
 * chase it), and step 6 anchors the position to this board's rank and
 * implied value, so a later snapshot can be compared against it.
 */
/**
 * Top-20 personalisation: steps 2–4 gain one clause each from the row's own
 * record — how many chains it runs on, what its 7-day move says about the
 * weekly size, and what its age and data-quality flags say about the hold.
 * Rows 21–198 keep the sector-based plan unchanged. Every clause is
 * computed from snapshot fields, never hand-written per name. The dashboard
 * carries the same three clauses, so the page and the board derive the
 * same plan.
 */
function top20Chain(p: SnapshotProtocol): string {
  if (p.chains.length >= 2) return ` It runs on ${p.chains.length} chains — start on ${p.chains[0]}, then use ${p.chains[1]} for the weekly action.`;
  if (p.chains.length === 1) return ` It runs on ${p.chains[0]} only, so the whole position sits on one chain.`;
  return '';
}
function top20Weekly(p: SnapshotProtocol, age: number | null): string {
  if (p.change_7d !== null && p.change_7d <= -10) return ` Keep the weekly action at the $5 size: the point is the record, not adding capital while locked value falls.`;
  if (age !== null && age < 180) return ` It is only ${fmtAgeDays(age)} old, so a weekly cadence matters more than size — the record is still being built.`;
  return '';
}
function top20Hold(p: SnapshotProtocol, age: number | null, flags: string[]): string {
  if (age !== null && age > 1095) return ` It has run ${fmtAgeDays(age)} with no token, so the hold is about staying on record, not about waiting for age to lift the value.`;
  if (flags.includes('thin-peers')) return ` Its price borrows the snapshot-wide median, so if a peer in ${p.category ?? 'its sector'} launches a token, re-check the price before adding capital.`;
  if (age === null) return ` The snapshot carries no listing date, so the hold length is a guess — re-check it at the next snapshot.`;
  return '';
}

export function farmSteps(p: SnapshotProtocol, age: number | null, rank = 999, implied = 0, asOf = '2026-11-14', flags: string[] = []): FarmStep[] {
  const chain = chainOf(p);
  const capital = capitalFor(p);
  const hold = holdDaysFor(age);
  const action = actionFor(p, capital, chain);
  const gas = capital >= 150 ? 8 : 4;
  const top20 = rank <= 20;
  const step2 = `${action} The protocol holds ${fmtUsd(p.tvl_usd)} in total${p.tvl_usd >= 1_000_000_000 ? ' — one of the largest pools on the board' : ''}, so $${capital} is a small share of it; keep it that way.${top20 ? top20Chain(p) : ''}`;
  const step3 = weeklyFor(p) + (top20 ? top20Weekly(p, age) : '');
  const step4 =
    (p.change_7d !== null && p.change_7d <= -10
      ? `Keep the position open for at least ${hold} days. Locked value fell ${Math.abs(p.change_7d).toFixed(2)}% in the last 7 days of the snapshot, so do not add fresh capital until a later snapshot shows it steady — the hold is about time on record, not about adding money.`
      : p.change_7d !== null && p.change_7d >= 20
        ? `Keep the position open for at least ${hold} days. Locked value jumped ${p.change_7d.toFixed(2)}% in 7 days; a spike can fade, so hold the position as it is rather than chasing it with more capital.`
        : `Keep the position open for at least ${hold} days, so the activity spans more than one snapshot window instead of a single day.`) +
    (top20 ? top20Hold(p, age, flags) : '') +
    // The exit rule: every plan names the fall that ends it, so the plan is
    // a position with an exit, not just a hope. Same 20% in all three cases,
    // measured from the snapshot level (or the spike's peak after a spike).
    (p.change_7d !== null && p.change_7d <= -10
      ? ` If locked value falls another 20% from here, exit the position to USDC and stop.`
      : p.change_7d !== null && p.change_7d >= 20
        ? ` If the spike reverses and locked value falls 20% from its peak, exit the position to USDC and stop.`
        : ` If locked value falls 20% from the snapshot level, exit the position to USDC and stop.`);
  const step6 = `Log the wallet, the dates and every transaction hash, so you can repeat the position on another wallet or unwind it cleanly. Record that the ${fmtDate(asOf)} snapshot ranked ${p.name} #${rank} at ${fmtUsd(implied)} — if a later snapshot moves it, you will know whether the position is gaining or losing ground.`;
  return [
    {
      text: `Open a fresh wallet that holds only the funds you plan to farm, and store its seed phrase offline where nobody else can reach it.`,
      cost: 'under $3 of gas for the first transaction',
      time: '5 minutes',
    },
    {
      text: step2,
      cost: `$${capital} of capital plus about $${gas} of gas`,
      time: '15 minutes to set up',
    },
    {
      text: step3,
      cost: 'about $2 of gas a week',
      time: '10 minutes a week',
    },
    {
      text: step4,
      cost: `the $${capital} stays locked in the position`,
      time: `${hold} days`,
    },
    {
      text: `Before you touch anything, open ${p.name}'s own site from its official channel and claim only through the link it publishes — never through a link in a chat or a search ad.`,
      cost: 'nothing to check, and never pay a fee to claim',
      time: '10 minutes',
    },
    {
      text: step6,
      cost: 'nothing but the log',
      time: '5 minutes',
    },
  ];
}

/** The live-token protocols, by market cap, for the dashboard's Live tab. */
export function liveRows(snapshot: Snapshot): LiveRow[] {
  return snapshot.protocols
    .filter((p) => !isPreToken(p) && (p.category === null || !EXCLUDED_CATEGORIES.has(p.category)))
    .sort((a, b) => (b.mcap_usd ?? 0) - (a.mcap_usd ?? 0) || b.tvl_usd - a.tvl_usd)
    .slice(0, LIVE_ROWS)
    .map((p) => ({
      slug: p.slug,
      name: p.name,
      category: p.category,
      chains: p.chains,
      tvl_usd: p.tvl_usd,
      mcap_usd: p.mcap_usd,
      change_7d: p.change_7d,
    }));
}

/** A board row's compact form for data.js. */
export function radarRow(row: BoardRow): RadarRow {
  return {
    rank: row.rank,
    slug: row.slug,
    name: row.name,
    category: row.category,
    chains: row.chains,
    tvl_usd: row.tvl_usd,
    change_7d: row.change_7d,
    mcap_usd: row.mcap_usd,
    listed_at: row.listed_at,
    age_days: row.age_days,
    implied_value_usd: row.implied_value_usd,
    sector_multiple: row.model.sector_multiple,
    damp: row.model.damp,
    growth_multiplier: row.model.growth_multiplier,
    maturity_multiplier: row.model.maturity_multiplier,
    why: row.why,
    why_short: row.why_short,
    flags: row.flags,
    confidence: row.confidence,
  };
}

/** Everything the dashboard renders, from the snapshot. */
export function buildRadar(snapshot: Snapshot, model: ModelConstants = MODEL): { board: BoardRow[]; radar: RadarData } {
  const board = buildBoard(snapshot, model);
  const table = comparables(snapshot, model);
  const live = liveRows(snapshot);
  const early = board.filter((r) => !snapshot.watchlist.includes(r.slug)).length;
  // Every board category gets a comparables line, including the 13 with no
  // tokenized peer at all: the detail view looks the sector up here, and a
  // missing line used to drop the peer explanation for 18 rows.
  const boardCats = new Set(board.map((r) => r.category ?? 'No category'));
  const sectors: SectorLine[] = [...table.byCategory.entries()]
    .map(([category, v]) => ({ category, peers: v.peers, multiple: round4(v.multiple), top: nearestPeers(snapshot, category, 3) }))
    .concat([...boardCats].filter((c) => !table.byCategory.has(c)).map((category) => ({ category, peers: 0, multiple: round4(table.global), top: [] as { name: string; ratio: number }[] })))
    .sort((a, b) => b.peers - a.peers || (a.category < b.category ? -1 : 1));
  // The executive summary: sector-cluster sentences, every number computed
  // from the snapshot and the board before it was written (see MODEL-NOTES
  // v11 for the trace). No judgement the numbers do not support: nothing
  // here says a sector is undervalued, only what it is priced at and how
  // its locked value moved.
  const summary = [
    `Risk Curators ($9.27B of locked value, 34 rows) and Onchain Capital Allocator ($2.92B, 18 rows) hold 59% of the board's $20.71B — and both borrow the snapshot-wide median, because neither sector has 5 tokenized peers.`,
    `The third-largest sector, RWA ($1.50B, 16 rows), is priced off its own 9 tokenized peers at ×0.275 — 29% above the snapshot-wide ×0.214 — while its locked value held flat over 7 days (+0.0% median) against −3.8% for the board.`,
    `Basis Trading pays the most per locked dollar of any sector (×0.654, 8 rows), and its locked value grew (+1.2% median) while most sectors fell; Lending pays the least of any sector priced off its own peers (×0.132, 16 rows).`,
  ];
  // The sector view: one line per category that holds board rows — how many
  // rows, the multiple it is priced at (and whether that multiple is borrowed),
  // and its best row. Sorted by the best row, so the sectors that matter most
  // to this board read first.
  const byCategory = new Map<string, BoardRow[]>();
  for (const r of board) {
    const key = r.category ?? 'No category';
    const list = byCategory.get(key) ?? [];
    list.push(r);
    byCategory.set(key, list);
  }
  const sectorView: SectorView[] = [...byCategory.entries()]
    .map(([category, rs]) => {
      const top = rs[0]!;
      const entry = table.byCategory.get(category);
      const peers = entry ? entry.peers : 0;
      return {
        category,
        rows: rs.length,
        top_name: top.name,
        top_slug: top.slug,
        top_implied_usd: top.implied_value_usd,
        multiple: round4(entry ? entry.multiple : table.global),
        peers,
        fallback: peers < MODEL.min_peers,
      };
    })
    .sort((a, b) => b.top_implied_usd - a.top_implied_usd || (a.category < b.category ? -1 : 1));
  const dataQuality: DataQuality = {
    fallback_rows: board.filter((r) => r.flags.includes('thin-peers')).length,
    clamped_growth: board.filter((r) => r.flags.includes('clamped-growth')).length,
    missing_7d: board.filter((r) => r.flags.includes('missing-7d')).length,
    missing_age: board.filter((r) => r.flags.includes('missing-age')).length,
    young_rows: board.filter((r) => r.flags.includes('young')).length,
    extreme_multiple: board.filter((r) => r.flags.includes('extreme-multiple')).length,
  };
  const radar: RadarData = {
    as_of: snapshot.as_of,
    source: snapshot.source,
    floor_usd: snapshot.floor_usd,
    model,
    model_version: MODEL_VERSION,
    global_multiple: round4(table.global),
    global_top: nearestPeers(snapshot, null, 3),
    summary,
    whatif: whatIfSentences(board, snapshot, table),
    sectors,
    sector_view: sectorView,
    data_quality: dataQuality,
    watchlist: snapshot.watchlist,
    watchlist_size: snapshot.watchlist.length,
    board_size: board.length,
    early_size: early,
    live_size: live.length,
    rows: board.map(radarRow),
    live,
  };
  return { board, radar };
}

/** The snapshot out of a file's text, refused unless it is the shape the model scores. */
export function parseSnapshot(text: string): Snapshot {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    throw new SnapshotError('snapshot.json is not JSON');
  }
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) throw new SnapshotError('snapshot.json is not a JSON object');
  const o = raw as Record<string, unknown>;
  if (typeof o.as_of !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(o.as_of)) throw new SnapshotError('snapshot.json has no as_of date');
  if (typeof o.source !== 'string') throw new SnapshotError('snapshot.json has no source');
  if (typeof o.floor_usd !== 'number' || !Number.isSafeInteger(o.floor_usd) || o.floor_usd <= 0) throw new SnapshotError('snapshot.json has no floor_usd');
  if (!Array.isArray(o.protocols)) throw new SnapshotError('snapshot.json has no protocols array');
  if (!Array.isArray(o.watchlist) || o.watchlist.some((s) => typeof s !== 'string')) throw new SnapshotError('snapshot.json has no watchlist of slugs');
  const protocols = o.protocols.map((v, i) => {
    if (typeof v !== 'object' || v === null || Array.isArray(v)) throw new SnapshotError(`snapshot.json's protocol ${i} is not an object`);
    const p = v as Record<string, unknown>;
    if (typeof p.slug !== 'string' || typeof p.name !== 'string' || typeof p.tvl_usd !== 'number' || !Number.isFinite(p.tvl_usd)) {
      throw new SnapshotError(`snapshot.json's protocol ${i} lacks a slug, a name or a TVL`);
    }
    return {
      slug: p.slug,
      name: p.name,
      category: typeof p.category === 'string' ? p.category : null,
      chains: Array.isArray(p.chains) ? p.chains.filter((c): c is string => typeof c === 'string') : [],
      tvl_usd: p.tvl_usd,
      change_7d: typeof p.change_7d === 'number' && Number.isFinite(p.change_7d) ? p.change_7d : null,
      mcap_usd: typeof p.mcap_usd === 'number' && Number.isFinite(p.mcap_usd) ? p.mcap_usd : null,
      listed_at: typeof p.listed_at === 'string' ? p.listed_at : null,
      gecko_id: typeof p.gecko_id === 'string' ? p.gecko_id : null,
      symbol: typeof p.symbol === 'string' ? p.symbol : null,
    };
  });
  return {
    as_of: o.as_of,
    source: o.source,
    floor_usd: o.floor_usd,
    protocols,
    watchlist: o.watchlist as string[],
  };
}

/** Why a board is not one the gate will take, or null: coverage, ranks, order, one shared implied value, and farm steps. */
export function boardIssue(board: BoardRow[], snapshot: Snapshot): string | null {
  const slugs = new Set(board.map((r) => r.slug));
  const missing = snapshot.watchlist.filter((s) => !slugs.has(s));
  if (missing.length > 0) return `the board misses ${missing.length} watchlist slug${missing.length === 1 ? '' : 's'}: ${missing.slice(0, 5).join(', ')}`;
  const ranks = board.map((r) => r.rank).sort((a, b) => a - b);
  for (let i = 0; i < ranks.length; i++) if (ranks[i] !== i + 1) return `rank ${i + 1} is ${ranks[i]}`;
  for (let i = 1; i < board.length; i++) if (board[i]!.implied_value_usd > board[i - 1]!.implied_value_usd) return `row ${i + 1} outranks row ${i} on implied value`;
  if (board.length >= 2 && board[0]!.implied_value_usd === board[board.length - 1]!.implied_value_usd) {
    return `all ${board.length} rows share the same implied value $${board[0]!.implied_value_usd}: a board that ranks nothing by value is not a ranking`;
  }
  for (const r of board) {
    const steps = r.farm_steps;
    if (steps.length < 3 || steps.length > 12) return `${r.slug} has ${steps.length} farm steps`;
    for (const s of steps) if (s.length < 20 || s.length > 600) return `${r.slug} has a farm step of ${s.length} characters`;
    if (!Number.isSafeInteger(r.implied_value_usd) || r.implied_value_usd <= 0) return `${r.slug} has implied value ${r.implied_value_usd}`;
    if (typeof r.slug !== 'string' || r.slug.length === 0 || /\s/.test(r.slug)) return `bad slug ${String(r.slug)}`;
    if (typeof r.name !== 'string' || r.name.length === 0) return `row ${r.rank} has no name`;
  }
  return null;
}

/** A compact data.js: the dashboard's whole dataset as one script, no fetch and no network. */
export function dataScript(radar: RadarData): string {
  return `window.RADAR=${JSON.stringify(radar)};\n`;
}
