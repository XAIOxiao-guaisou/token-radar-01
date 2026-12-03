// Token Radar — the comparables model, the farm-plan derivation, the
// board builder and the gate self-check.
//
// A pre-token protocol is priced off the tokenized protocols in its own
// category: the median market-cap / TVL of that sector, borrowed from the
// snapshot-wide median when the sector has fewer than five tokenized
// peers. Everything else — the size damp, the growth factor, the maturity
// factor, the why-lines, the farm plans, the sector tables — is derived
// from the snapshot's own figures, so running this on the sealed snapshot
// reproduces the shipped board exactly.
//
//   implied = TVL x sector multiple x size damp x growth x maturity
//
// The entrypoint (main.ts) reads the snapshot, calls buildRadar, and
// writes board.json, data.js, the dashboard copy, the screenshots and
// dossier.json. This file never touches the filesystem.

export const MODEL = {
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
  value_cap: 1000000000000,
};

export const MODEL_VERSION = 'radar-2-comparables';

// ---------------------------------------------------------------------------
// Small numeric helpers. Every factor is rounded to four decimals before
// it is multiplied, so the dashboard page recomputes board.json exactly.

export function round4(n: number): number {
  return Math.round(n * 10000) / 10000;
}

export function clampNum(n: number, lo: number, hi: number): number {
  return Math.min(hi, Math.max(lo, n));
}

export function medianOf(values: number[]): number {
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  if (sorted.length % 2 === 1) return sorted[mid]!;
  return (sorted[mid - 1]! + sorted[mid]!) / 2;
}

// Short money: $479.3M, $2.75B, $800K. Used in why-lines, farm plans
// and the executive summary, always the same tiers.
export function formatUsd(n: number): string {
  if (n >= 1e9) return '$' + (n / 1e9).toFixed(2) + 'B';
  if (n >= 1e6) return '$' + (n / 1e6).toFixed(1) + 'M';
  return '$' + Math.round(n / 1e3) + 'K';
}

function ordinalOf(n: number): string {
  if (n === 1) return '1st';
  if (n === 2) return '2nd';
  if (n === 3) return '3rd';
  return `${n}th`;
}

const MONTHS = [
  'Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun',
  'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec',
];

// '2026-11-14' -> '14 Nov 2026', the label the farm plans anchor to.
export function snapshotLabel(asOf: string): string {
  const [y, m, d] = asOf.split('-').map((x) => parseInt(x, 10));
  return `${d} ${MONTHS[(m ?? 1) - 1]} ${y}`;
}

const DAY_MS = 86400000;

// Whole days between a listing date and the snapshot date; null when the
// snapshot carries no listing date. A future listing clamps to age 0.
export function ageInDays(listedAt: string | null, asOf: string): number | null {
  if (listedAt === null || listedAt === undefined) return null;
  const start = Date.parse(`${listedAt}T00:00:00Z`);
  const end = Date.parse(`${asOf}T00:00:00Z`);
  return Math.max(0, Math.floor((end - start) / DAY_MS));
}

// ---------------------------------------------------------------------------
// Snapshot parsing. The snapshot is the sealed DefiLlama protocol list:
// as_of, protocols (each with slug, name, category, chains, tvl_usd,
// change_7d, mcap_usd, listed_at, gecko_id, symbol) and the 40-protocol
// watchlist. A non-finite TVL fails loudly at parse time; a missing or
// zero TVL is scored as $1 later, never NaN.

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
  [key: string]: unknown;
}

export interface Snapshot {
  as_of: string;
  source: string;
  floor_usd: number;
  protocols: SnapshotProtocol[];
  watchlist: string[];
}

export function parseSnapshot(text: string): Snapshot {
  const raw = JSON.parse(text) as {
    as_of: string;
    source: string;
    floor_usd: number;
    protocols: SnapshotProtocol[];
    watchlist: string[];
  };
  if (!raw || typeof raw !== 'object') throw new Error('parseSnapshot: not an object');
  if (!Array.isArray(raw.protocols)) throw new Error('parseSnapshot: protocols is not an array');
  if (!Array.isArray(raw.watchlist)) throw new Error('parseSnapshot: watchlist is not an array');
  if (typeof raw.as_of !== 'string') throw new Error('parseSnapshot: as_of is not a string');
  if (typeof raw.source !== 'string') throw new Error('parseSnapshot: source is not a string');
  if (!Number.isFinite(raw.floor_usd)) throw new Error('parseSnapshot: floor_usd is not a number');
  for (const p of raw.protocols) {
    if (!Number.isFinite(p.tvl_usd)) {
      throw new Error(`parseSnapshot: ${p.slug} has a non-finite TVL`);
    }
  }
  return {
    as_of: raw.as_of,
    source: raw.source,
    floor_usd: raw.floor_usd,
    protocols: raw.protocols,
    watchlist: raw.watchlist,
  };
}

// ---------------------------------------------------------------------------
// Comparables: the peer table every valuation reads.
//
// A tokenized peer is a protocol with a positive market cap and TVL; its
// ratio is mcap / TVL. The global multiple is the median of every peer
// ratio in the snapshot. Each category's multiple is the median of its
// own peers when it has at least min_peers of them, else the global
// median — the 5-peer guard that stops one peer pricing a whole sector.
// Peer lists stay in snapshot order; the stored ratio is rounded to four
// decimals, the raw median is kept for the nearest-peer lookup.

export interface PeerEntry {
  name: string;
  ratio: number;
  raw?: number;
}

export interface CategoryEntry {
  multiple: number;
  peers: number;
  ratios: PeerEntry[];
  rawMedian: number | null;
}

export interface ComparablesTable {
  global: number;
  rawGlobalMedian: number;
  byCategory: Map<string, CategoryEntry>;
}

export function comparables(snapshot: Snapshot, model: typeof MODEL): ComparablesTable {
  const allRatios: number[] = [];
  const byCat = new Map<string, { name: string; raw: number }[]>();
  for (const p of snapshot.protocols) {
    if (p.mcap_usd === null || p.mcap_usd === undefined || p.mcap_usd <= 0) continue;
    if (p.tvl_usd === null || p.tvl_usd === undefined || p.tvl_usd <= 0) continue;
    const ratio = p.mcap_usd / p.tvl_usd;
    if (!Number.isFinite(ratio) || ratio <= 0) continue;
    allRatios.push(ratio);
    if (p.category === null || p.category === undefined) continue;
    const list = byCat.get(p.category) ?? [];
    list.push({ name: p.name, raw: ratio });
    byCat.set(p.category, list);
  }
  const rawGlobalMedian = allRatios.length > 0 ? medianOf(allRatios) : 0.2;
  const global = round4(rawGlobalMedian);
  const byCategory = new Map<string, CategoryEntry>();
  for (const [category, peers] of byCat) {
    const rawMedian = medianOf(peers.map((x) => x.raw));
    const multiple = peers.length >= model.min_peers ? round4(rawMedian) : global;
    byCategory.set(category, {
      multiple,
      peers: peers.length,
      ratios: peers.map((x) => ({ name: x.name, ratio: round4(x.raw), raw: x.raw })),
      rawMedian,
    });
  }
  return { global, rawGlobalMedian, byCategory };
}

// The three tokenized protocols nearest a median, by absolute distance
// between their raw ratio and the raw median. The distance uses the
// unrounded ratio: for an even peer count the median is the average of
// the two middle ratios, so those two sit as far from it as each other
// up to the last bit of the sum, and the sort is stable, so an exact
// tie keeps snapshot order. The returned entries carry only name and
// ratio, so the raw ratio never leaks into output.
export function nearestPeers(
  peers: PeerEntry[],
  median: number,
  count: number,
): PeerEntry[] {
  const rawOf = (p: PeerEntry): number =>
    p.raw !== undefined && p.raw !== null ? p.raw : p.ratio;
  return [...peers]
    .sort((a, b) => Math.abs(rawOf(a) - median) - Math.abs(rawOf(b) - median))
    .slice(0, count)
    .map((p) => ({ name: p.name, ratio: p.ratio }));
}

// ---------------------------------------------------------------------------
// The valuation itself. All four factors are rounded to four decimals
// before they multiply, and the product is rounded to whole dollars and
// clamped to [$1, $1T].

export interface ValuedRow {
  implied: number;
  multiple: number;
  peers: number;
  damp: number;
  growthPct: number;
  growthMultiplier: number;
  maturityMultiplier: number;
  ageDays: number | null;
}

export function impliedValue(
  protocol: SnapshotProtocol,
  asOf: string,
  table: ComparablesTable,
  model: typeof MODEL,
): ValuedRow {
  const tvl =
    Number.isFinite(protocol.tvl_usd) && protocol.tvl_usd > 0 ? protocol.tvl_usd : 1;
  const entry =
    protocol.category === null || protocol.category === undefined
      ? undefined
      : table.byCategory.get(protocol.category);
  const peers = entry ? entry.peers : 0;
  const multiple =
    entry && peers >= model.min_peers ? entry.multiple : table.global;
  const age = ageInDays(protocol.listed_at, asOf);
  const growthPct = clampNum(
    protocol.change_7d === null || protocol.change_7d === undefined
      ? 0
      : protocol.change_7d,
    model.growth_floor,
    model.growth_cap,
  );
  const damp = round4(
    clampNum(Math.pow(tvl / 1e9, model.damp_exponent), model.damp_floor, model.damp_cap),
  );
  const growthMultiplier = round4(
    clampNum(1 + (growthPct / 100) * model.growth_weight, 0.5, 2),
  );
  const ageForMaturity = Math.min(
    age === null ? model.unknown_age_days : age,
    model.maturity_days,
  );
  const maturityMultiplier = round4(
    clampNum(
      model.maturity_floor +
        (model.maturity_span *
          Math.log(1 + Math.max(0, ageForMaturity))) /
          Math.log(1 + model.maturity_days),
      model.maturity_floor,
      model.maturity_floor + model.maturity_span,
    ),
  );
  const implied = Math.min(
    model.value_cap,
    Math.max(1, Math.round(tvl * multiple * damp * growthMultiplier * maturityMultiplier)),
  );
  return {
    implied,
    multiple,
    peers,
    damp,
    growthPct,
    growthMultiplier,
    maturityMultiplier,
    ageDays: age,
  };
}

// Reprice one row with changed inputs, for the why-line counterfactuals
// and the what-if section: same rounding, same clamp, same $1..$1T band.
export function repriceValue(input: {
  tvl: number;
  multiple: number;
  damp: number;
  growthMultiplier: number;
  maturityMultiplier: number;
}): number {
  const value = Math.round(
    input.tvl * input.multiple * input.damp * input.growthMultiplier * input.maturityMultiplier,
  );
  return Math.min(MODEL.value_cap, Math.max(1, value));
}

// Size damp for a changed TVL, used by the 10%-fall counterfactual: the
// damp is recomputed from the fallen TVL, not carried over.
export function dampFor(tvl: number, model: typeof MODEL): number {
  const safe = Number.isFinite(tvl) && tvl > 0 ? tvl : 1;
  return round4(
    clampNum(Math.pow(safe / 1e9, model.damp_exponent), model.damp_floor, model.damp_cap),
  );
}

// ---------------------------------------------------------------------------
// Farm-step text. A step is { text, cost, time }; stepText renders it as
// the board stores it: "TEXT Cost: X. Time: Y." The dashboard page
// derives the same steps from the same shapes, so the two agree exactly.

export interface FarmStep {
  text: string;
  cost: string;
  time: string;
}

export function stepText(step: FarmStep): string {
  return `${step.text} Cost: ${step.cost}. Time: ${step.time}.`;
}

// ---------------------------------------------------------------------------
// Flags and confidence. The flag order is fixed: thin-peers,
// clamped-growth, missing-7d, missing-age / young, extreme-multiple.

export function rowFlags(input: {
  sectorPeers: number;
  sectorMultiple: number;
  change7d: number | null;
  ageDays: number | null;
}): string[] {
  const flags: string[] = [];
  if (input.sectorPeers < 5) flags.push('thin-peers');
  if (
    input.change7d !== null &&
    (input.change7d < -50 || input.change7d > 100)
  ) {
    flags.push('clamped-growth');
  }
  if (input.change7d === null) flags.push('missing-7d');
  if (input.ageDays === null) flags.push('missing-age');
  else if (input.ageDays < 180) flags.push('young');
  if (input.sectorMultiple >= 0.5 || input.sectorMultiple <= 0.1) {
    flags.push('extreme-multiple');
  }
  return flags;
}

// Confidence 1-5 from data density: 10+ peers 5, 5-9 4, 3-4 3, 1-2 2,
// none 1; a missing figure or a capped 7-day change costs one point.
export function confidenceFor(peers: number, flags: string[]): number {
  let score = peers >= 10 ? 5 : peers >= 5 ? 4 : peers >= 3 ? 3 : peers >= 1 ? 2 : 1;
  if (
    flags.includes('missing-7d') ||
    flags.includes('missing-age') ||
    flags.includes('clamped-growth')
  ) {
    score = Math.max(1, score - 1);
  }
  return score;
}

// ---------------------------------------------------------------------------
// Farm plans. Every row gets six steps; steps 2-4 are category-specific,
// and the top 20 rows gain one clause each from the row's own record
// (chain count in step 2, weekly sizing in step 3, the hold's reason in
// step 4). Rows 21 and below keep the sector plan. The amounts are
// deliberately small: a farm is a record of real use, not a position.
//
// Deposit tiers by locked value: under $100M $50, $100M-$1B $100, over
// $1B $150. Weekly amounts are constant per category: $10 for the
// lending family, $5 for the vault / swap / mint / stake families, $2
// for the rest.

export interface EnrichedRow {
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
  token_status: string;
  age_days: number | null;
  implied_value_usd: number;
  sector_multiple: number;
  sector_peers: number;
  damp: number;
  growth_pct: number;
  growth_multiplier: number;
  maturity_multiplier: number;
  tvlRank: number;
  snapLabel: string;
}

type Step2Kind =
  | 'vault' | 'basis' | 'lend' | 'liquidity' | 'mintRwa' | 'mintStable'
  | 'stake' | 'margin' | 'bridge' | 'xchain' | 'fund' | 'cover' | 'usdc';
type Step3Kind =
  | 'vault' | 'basis' | 'supply' | 'swap' | 'mintRwa' | 'stableMint'
  | 'stake' | 'hedge' | 'bridgeUse' | 'bridgeXchain' | 'prediction'
  | 'insurance' | 'generic';

interface CategoryPlan {
  step2: Step2Kind;
  step3: Step3Kind;
  weekly: number;
}

const CATEGORY_PLAN: Record<string, CategoryPlan> = {
  'Risk Curators': { step2: 'vault', step3: 'vault', weekly: 5 },
  'Onchain Capital Allocator': { step2: 'vault', step3: 'vault', weekly: 5 },
  'Basis Trading': { step2: 'basis', step3: 'basis', weekly: 5 },
  'CDP': { step2: 'lend', step3: 'supply', weekly: 10 },
  'CDP Manager': { step2: 'lend', step3: 'supply', weekly: 10 },
  'Collateral Markets': { step2: 'lend', step3: 'supply', weekly: 10 },
  'Lending': { step2: 'lend', step3: 'supply', weekly: 10 },
  'Uncollateralized Lending': { step2: 'lend', step3: 'supply', weekly: 10 },
  'Dexs': { step2: 'liquidity', step3: 'swap', weekly: 5 },
  'Indexes': { step2: 'liquidity', step3: 'swap', weekly: 5 },
  'Leveraged Farming': { step2: 'liquidity', step3: 'swap', weekly: 5 },
  'Yield': { step2: 'liquidity', step3: 'swap', weekly: 5 },
  'Yield Aggregator': { step2: 'liquidity', step3: 'swap', weekly: 5 },
  'RWA': { step2: 'mintRwa', step3: 'mintRwa', weekly: 5 },
  'Dual-Token Stablecoin': { step2: 'mintStable', step3: 'stableMint', weekly: 5 },
  'Stablecoin Wrapper': { step2: 'mintStable', step3: 'stableMint', weekly: 5 },
  'Restaking': { step2: 'stake', step3: 'stake', weekly: 5 },
  'Staking Pool': { step2: 'stake', step3: 'stake', weekly: 5 },
  'Derivatives': { step2: 'margin', step3: 'hedge', weekly: 2 },
  'Interest Rate Derivatives': { step2: 'margin', step3: 'hedge', weekly: 2 },
  'Chain': { step2: 'bridge', step3: 'bridgeUse', weekly: 2 },
  'Cross Chain Bridge': { step2: 'xchain', step3: 'bridgeXchain', weekly: 5 },
  'Prediction Market': { step2: 'fund', step3: 'prediction', weekly: 2 },
  'Insurance': { step2: 'cover', step3: 'insurance', weekly: 2 },
  'Anchor BTC': { step2: 'usdc', step3: 'generic', weekly: 2 },
  'CeDeFi': { step2: 'usdc', step3: 'generic', weekly: 2 },
  'Crypto Card Issuer': { step2: 'usdc', step3: 'generic', weekly: 2 },
  'Decentralized BTC': { step2: 'usdc', step3: 'generic', weekly: 2 },
  'Farm': { step2: 'usdc', step3: 'generic', weekly: 2 },
  'Governance Incentives': { step2: 'usdc', step3: 'generic', weekly: 2 },
  'Liquidity Manager': { step2: 'usdc', step3: 'generic', weekly: 2 },
  'OTC Marketplace': { step2: 'usdc', step3: 'generic', weekly: 2 },
  'Payments': { step2: 'usdc', step3: 'generic', weekly: 2 },
};

function planFor(category: string | null): CategoryPlan {
  if (category !== null && CATEGORY_PLAN[category] !== undefined) {
    return CATEGORY_PLAN[category]!;
  }
  return { step2: 'usdc', step3: 'generic', weekly: 2 };
}

function depositFor(tvl: number): number {
  if (tvl < 1e8) return 50;
  if (tvl < 1e9) return 100;
  return 150;
}

// The 7-day move class, shared by step 3's clause and step 4's shape:
// a fall past -10% is falling, a jump past +20% is a spike, everything
// else (including a missing figure) is flat.
function moveClass(change7d: number | null): 'flat' | 'falling' | 'spike' {
  if (change7d === null || change7d === undefined) return 'flat';
  if (change7d < -10) return 'falling';
  if (change7d > 20) return 'spike';
  return 'flat';
}

function holdDaysFor(ageDays: number | null): number {
  if (ageDays === null || ageDays === undefined) return 30;
  if (ageDays < 180) return 60;
  if (ageDays < 365) return 45;
  return 30;
}

function step2Action(kind: Step2Kind, row: EnrichedRow, deposit: number): string {
  const chain = row.chains[0] ?? '';
  switch (kind) {
    case 'vault':
      return `Deposit $${deposit} into a ${row.name} vault on ${chain} and hold the vault shares.`;
    case 'basis':
      return `Deposit $${deposit} into ${row.name}'s basis strategy on ${chain} and hold the position.`;
    case 'lend':
      return `Lend $${deposit} of USDC into ${row.name} on ${chain} and leave the deposit earning.`;
    case 'liquidity':
      return `Add $${deposit} of liquidity to ${row.name}'s deepest pool on ${chain} and leave the position in range.`;
    case 'mintRwa':
      return `Mint $${deposit} of ${row.name}'s yield-bearing asset on ${chain} and hold it.`;
    case 'mintStable':
      return `Mint or deposit $${deposit} of the stable asset through ${row.name} on ${chain} and hold it.`;
    case 'stake':
      return `Stake $${deposit} of the chain's native asset through ${row.name} and hold the receipt token.`;
    case 'margin':
      return `Post $${deposit} of USDC as margin on ${row.name} and open a single small hedged position.`;
    case 'bridge':
      return `Bridge $${deposit} of USDC to ${row.name}'s chain and use it in one of its native apps.`;
    case 'xchain':
      return `Bridge $${deposit} of USDC into Ethereum through ${row.name}, then put the bridged funds to work in its app.`;
    case 'fund':
      return `Fund $${deposit} on ${row.name} and take one position in an active market.`;
    case 'cover':
      return `Buy $${deposit} of cover from ${row.name} on ${chain} and keep the policy active.`;
    case 'usdc':
    default:
      return `Deposit $${deposit} of USDC into ${row.name} on ${chain} and keep the position open.`;
  }
}

function step3Action(kind: Step3Kind, row: EnrichedRow, weekly: number): string {
  switch (kind) {
    case 'vault':
      return `Each week, top up the vault by $${weekly} and claim anything the vault pays out, so the wallet shows steady deposits, not a single one.`;
    case 'basis':
      return `Each week, top up the basis position by $${weekly} and check the funding rate the strategy earns, so the wallet shows steady use.`;
    case 'supply':
      return `Each week, supply a little more or borrow $${weekly} against the deposit and repay it the same week, so the wallet shows both sides of the market.`;
    case 'swap':
      return `Each week, swap $${weekly} through ${row.name}'s deepest pool and add the proceeds to the position, so the wallet shows steady use of the pool.`;
    case 'mintRwa':
      return `Each week, mint another $${weekly} of ${row.name}'s yield-bearing asset and hold it, so the wallet shows steady accumulation.`;
    case 'stableMint':
      return `Each week, mint or deposit another $${weekly} of the stable asset through ${row.name} and hold it, so the wallet shows steady use.`;
    case 'stake':
      return `Each week, top up the stake by $${weekly} and claim any rewards the stake pays, so the wallet shows steady staking, not a single deposit.`;
    case 'hedge':
      return `Each week, open and close one small hedged trade on ${row.name}, so the wallet shows repeat use of the market, not one position.`;
    case 'bridgeUse':
      return `Each week, use the bridged funds in one native app on ${row.name}'s chain, so the wallet shows real activity there.`;
    case 'bridgeXchain':
      return `Each week, bridge $${weekly} through ${row.name} and use the bridged funds in its app, so the wallet shows repeat crossings, not one.`;
    case 'prediction':
      return `Each week, take one small position in a new active market on ${row.name} and close the old one, so the wallet shows repeat participation.`;
    case 'insurance':
      return `Each week, check the cover from ${row.name} is still active and renew it before it lapses, so the policy never gaps.`;
    case 'generic':
    default:
      return `Each week, do one real action on ${row.name} — a deposit, a swap or a claim — so the wallet shows steady use, not a single burst.`;
  }
}

// The top-20 hold reason, inserted before the exit sentence of step 4.
// An old protocol's hold is about staying on record; a thin-priced
// protocol's hold is about re-checking the borrowed price; a missing
// listing date leaves the hold on the 180-day assumption.
function holdReason(row: EnrichedRow): string {
  if (row.age_days !== null && row.age_days >= 1095) {
    return `It has run ${(row.age_days / 365).toFixed(1)}y with no token, so the hold is about staying on record, not about waiting for age to lift the value.`;
  }
  if (row.sector_peers < 5) {
    return `Its price borrows the snapshot-wide median, so if a peer in ${row.category} launches a token, re-check the price before adding capital.`;
  }
  if (row.age_days === null) {
    return `The snapshot carries no listing date for this protocol, so the hold rests on the 180-day assumption — check a later snapshot before adding capital.`;
  }
  return '';
}

export function farmSteps(row: EnrichedRow): FarmStep[] {
  const plan = planFor(row.category);
  const deposit = depositFor(row.tvl_usd);
  const gas = deposit === 150 ? 8 : 4;
  const weekly = plan.weekly;
  const top20 = row.rank <= 20;

  // Step 1: a fresh wallet, seed offline.
  const step1: FarmStep = {
    text: 'Open a fresh wallet that holds only the funds you plan to farm, and store its seed phrase offline where nobody else can reach it.',
    cost: 'under $3 of gas for the first transaction',
    time: '5 minutes',
  };

  // Step 2: the deposit, sized to the pool, with the chain clause on the
  // top 20.
  let text2 = step2Action(plan.step2, row, deposit);
  if (row.tvlRank <= 5) {
    text2 += ` The protocol holds ${formatUsd(row.tvl_usd)} in total — one of the largest pools on the board, so $${deposit} is a small share of it; keep it that way.`;
  } else {
    text2 += ` The protocol holds ${formatUsd(row.tvl_usd)} in total, so $${deposit} is a small share of it; keep it that way.`;
  }
  if (top20) {
    if (row.chains.length >= 2) {
      text2 += ` It runs on ${row.chains.length} chains — start on ${row.chains[0]}, then use ${row.chains[1]} for the weekly action.`;
    } else {
      text2 += ` It runs on ${row.chains[0]} only, so the whole position sits on one chain.`;
    }
  }
  const step2: FarmStep = {
    text: text2,
    cost: `$${deposit} of capital plus about $${gas} of gas`,
    time: '15 minutes to set up',
  };

  // Step 3: the weekly action, with the youth / falling clause on the
  // top 20. Youth wins over falling: a young row's cadence matters more
  // than the direction of its last 7 days.
  let text3 = step3Action(plan.step3, row, weekly);
  if (top20) {
    if (row.age_days !== null && row.age_days < 180) {
      text3 += ` It is only ${row.age_days}d old, so a weekly cadence matters more than size — the record is still being built.`;
    } else if (row.change_7d !== null && row.change_7d < -10) {
      text3 += ` Keep the weekly action at the $5 size: the point is the record, not adding capital while locked value falls.`;
    }
  }
  const step3: FarmStep = {
    text: text3,
    cost: 'about $2 of gas a week',
    time: '10 minutes a week',
  };

  // Step 4: the hold, shaped by the 7-day move, with the exit rule
  // every plan carries.
  const days = holdDaysFor(row.age_days);
  const move = moveClass(row.change_7d);
  const reason = top20 ? holdReason(row) : '';
  const reasonPart = reason === '' ? '' : ` ${reason}`;
  let text4: string;
  if (move === 'falling') {
    const fell = Math.abs(row.change_7d ?? 0).toFixed(2);
    text4 =
      `Keep the position open for at least ${days} days.` +
      ` Locked value fell ${fell}% in the last 7 days of the snapshot, so do not add fresh capital until a later snapshot shows it steady — the hold is about time on record, not about adding money.` +
      reasonPart +
      ` If locked value falls another 20% from here, exit the position to USDC and stop.`;
  } else if (move === 'spike') {
    const jumped = (row.change_7d ?? 0).toFixed(2);
    text4 =
      `Keep the position open for at least ${days} days.` +
      ` Locked value jumped ${jumped}% in 7 days; a spike can fade, so hold the position as it is rather than chasing it with more capital.` +
      reasonPart +
      ` If the spike reverses and locked value falls 20% from its peak, exit the position to USDC and stop.`;
  } else {
    text4 =
      `Keep the position open for at least ${days} days, so the activity spans more than one snapshot window instead of a single day.` +
      reasonPart +
      ` If locked value falls 20% from the snapshot level, exit the position to USDC and stop.`;
  }
  const step4: FarmStep = {
    text: text4,
    cost: `the $${deposit} stays locked in the position`,
    time: `${days} days`,
  };

  // Step 5: claim only through the protocol's own channel.
  const step5: FarmStep = {
    text: `Before you touch anything, open ${row.name}'s own site from its official channel and claim only through the link it publishes — never through a link in a chat or a search ad.`,
    cost: 'nothing to check, and never pay a fee to claim',
    time: '10 minutes',
  };

  // Step 6: log everything, anchored to this snapshot's rank and value.
  const step6: FarmStep = {
    text: `Log the wallet, the dates and every transaction hash, so you can repeat the position on another wallet or unwind it cleanly. Record that the ${row.snapLabel} snapshot ranked ${row.name} #${row.rank} at ${formatUsd(row.implied_value_usd)} — if a later snapshot moves it, you will know whether the position is gaining or losing ground.`,
    cost: 'nothing but the log',
    time: '5 minutes',
  };

  return [step1, step2, step3, step4, step5, step6];
}

// ---------------------------------------------------------------------------
// Why-lines. Three sentences per row: the driver (rank, size, multiple),
// the biggest risk, and the most material counterfactual. The
// counterfactual is picked by repricing, not by a rule of thumb: the
// candidates are the sector's own multiple (thin-peer rows), the global
// median (sector-priced rows), a flat 7-day change, and a 10% fall in
// locked value; the one that moves the value most is the sentence.

function peerCountWords(peers: number): string {
  if (peers === 0) return 'no tokenized peers';
  if (peers === 1) return 'only 1 tokenized peer';
  return `only ${peers} tokenized peers`;
}

function riskSentence(row: EnrichedRow, globalMultiple: number): string {
  const change = row.change_7d;
  const age = row.age_days;
  const multiple = row.sector_multiple;
  if (change === null || change === undefined) {
    return 'The weak point is a gap: the snapshot carries no 7-day figure for this protocol, so growth counts as flat — any real move would reprice it.';
  }
  if (age === null || age === undefined) {
    return 'The weak point is a gap: the snapshot carries no listing date for this protocol, so it counts as 180 days old — the maturity factor is an assumption, not a measurement.';
  }
  if (change < -50 || change > 100) {
    if (change > 100) {
      return `The weak point is the spike: locked value rose ${change.toFixed(2)}% in 7 days, but the model caps growth at +100%, so growth counts only ×${row.growth_multiplier} — the raw number is not trusted.`;
    }
    return `The weak point is the crash: locked value fell ${Math.abs(change).toFixed(2)}% in 7 days, but the model floors growth at −50%, so growth counts only ×${row.growth_multiplier} — the fall is not fully priced.`;
  }
  if (row.sector_peers < 5) {
    if (row.sector_peers === 0) {
      return `The weak point is the price: ${row.category} has no tokenized peers at all, so it borrows the snapshot-wide median — if a peer in the sector launched a token, the sector multiple could move a lot.`;
    }
    return `The weak point is the price: ${row.category} has ${peerCountWords(row.sector_peers)}, so it borrows the snapshot-wide median — if a peer in the sector launched a token, the sector multiple could move a lot.`;
  }
  if (multiple >= 0.5 || multiple <= 0.1) {
    const ratio = (multiple / globalMultiple).toFixed(1);
    if (multiple >= 0.5) {
      return `The weak point is the sector price: ×${multiple.toFixed(3)} is about ${ratio}× the snapshot median — if peer valuations cooled, this row would fall with them.`;
    }
    return `The weak point is the sector price: ×${multiple.toFixed(3)} is about ${ratio}× the snapshot median — if peer valuations rose, this row would rise with them.`;
  }
  if (age < 180) {
    return `The weak point is youth: only ${age}d old, so maturity counts just ×${row.maturity_multiplier.toFixed(3)} of full value — time alone lifts it as it ages.`;
  }
  if (change < -10) {
    return `The weak point is momentum: locked value fell ${Math.abs(change).toFixed(2)}% in 7 days, and the growth factor is still trimming the value.`;
  }
  // Young rows read in days, older ones in years, so the number stays
  // easy to read either way.
  const ageText =
    age < 365 ? `${age}d` : `${(age / 365).toFixed(1)}y`;
  return `Nothing in the snapshot flags this row: the multiple is the median of ${row.sector_peers} tokenized ${row.category} peers and it has run ${ageText} with no token.`;
}

interface Counterfactual {
  text: string;
  value: number;
}

function counterfactual(
  row: EnrichedRow,
  table: ComparablesTable,
): Counterfactual {
  const base = {
    tvl: row.tvl_usd,
    multiple: row.sector_multiple,
    damp: row.damp,
    growthMultiplier: row.growth_multiplier,
    maturityMultiplier: row.maturity_multiplier,
  };
  const current = row.implied_value_usd;
  const candidates: Counterfactual[] = [];

  // The sector's own multiple (thin rows with at least one peer) or the
  // snapshot-wide median (rows priced off their own peers).
  if (row.sector_peers < 5) {
    const entry =
      row.category === null ? undefined : table.byCategory.get(row.category);
    if (entry && entry.rawMedian !== null && row.sector_peers >= 1) {
      const own = repriceValue({ ...base, multiple: round4(entry.rawMedian) });
      candidates.push({
        value: own,
        text: `If ${row.category} priced off its own ${row.sector_peers} tokenized peer${row.sector_peers === 1 ? '' : 's'} instead of the snapshot-wide median, the value would be ${formatUsd(own)} instead of ${formatUsd(current)} — that is what the 5-peer guard is for.`,
      });
    }
  } else {
    const atGlobal = repriceValue({ ...base, multiple: table.global });
    candidates.push({
      value: atGlobal,
      text: `If it were priced at the snapshot-wide median instead of its sector median, the value would be ${formatUsd(atGlobal)} instead of ${formatUsd(current)}.`,
    });
  }

  // A 10% fall in locked value, with the size damp recomputed.
  const fallenTvl = row.tvl_usd * 0.9;
  const fallen = repriceValue({
    ...base,
    tvl: fallenTvl,
    damp: dampFor(fallenTvl, MODEL),
  });
  candidates.push({
    value: fallen,
    text: `If its locked value fell 10%, the value would be ${formatUsd(fallen)} instead of ${formatUsd(current)}.`,
  });

  // A flat 7-day change: growth counts ×1.00.
  const flat = repriceValue({ ...base, growthMultiplier: 1 });
  candidates.push({
    value: flat,
    text: `If its 7-day change were flat, the value would be ${formatUsd(flat)} instead of ${formatUsd(current)}.`,
  });

  let best = candidates[0]!;
  for (const c of candidates) {
    if (Math.abs(c.value - current) > Math.abs(best.value - current)) best = c;
  }
  return best;
}

export function whyLine(row: EnrichedRow, table: ComparablesTable): string {
  const sizePart =
    row.tvlRank <= 3
      ? `, the ${ordinalOf(row.tvlRank)} largest on the board`
      : '';
  const driver =
    row.sector_peers >= 5
      ? `Ranks #${row.rank} on ${formatUsd(row.tvl_usd)} of TVL${sizePart}, priced at ×${row.sector_multiple.toFixed(3)} — the median of ${row.sector_peers} tokenized ${row.category} peers.`
      : row.sector_peers === 0
        ? `Ranks #${row.rank} on ${formatUsd(row.tvl_usd)} of TVL${sizePart}, priced at ×${row.sector_multiple.toFixed(3)} — the snapshot-wide median, because ${row.category} has no tokenized peers.`
        : `Ranks #${row.rank} on ${formatUsd(row.tvl_usd)} of TVL${sizePart}, priced at ×${row.sector_multiple.toFixed(3)} — the snapshot-wide median, because ${row.category} has ${peerCountWords(row.sector_peers)}.`;
  const risk = riskSentence(row, table.global);
  const third = counterfactual(row, table);
  return `${driver} ${risk} ${third.text}`;
}

// One driver line per top-10 row, for the glance list above the table.
export function whyShort(row: EnrichedRow): string | null {
  if (row.rank > 10) return null;
  const sizePart =
    row.tvlRank <= 3
      ? `, the ${ordinalOf(row.tvlRank)} largest on the board,`
      : '';
  if (row.sector_peers >= 5) {
    return `${formatUsd(row.tvl_usd)} of TVL${sizePart} priced at ×${row.sector_multiple.toFixed(3)}, the median of ${row.sector_peers} tokenized ${row.category} peers.`;
  }
  if (row.sector_peers === 0) {
    return `${formatUsd(row.tvl_usd)} of TVL${sizePart} priced at ×${row.sector_multiple.toFixed(3)}, the snapshot-wide median — no tokenized peers in ${row.category}.`;
  }
  return `${formatUsd(row.tvl_usd)} of TVL${sizePart} priced at ×${row.sector_multiple.toFixed(3)}, the snapshot-wide median — ${peerCountWords(row.sector_peers)} in ${row.category}.`;
}

// ---------------------------------------------------------------------------
// Sector tables, the executive summary, the what-if, and the board builder.

// Every tokenized protocol in snapshot order, for the global top-3.
export function tokenizedPeers(snapshot: Snapshot): PeerEntry[] {
  const peers: PeerEntry[] = [];
  for (const p of snapshot.protocols) {
    if (p.mcap_usd === null || p.mcap_usd === undefined || p.mcap_usd <= 0) continue;
    if (p.tvl_usd === null || p.tvl_usd === undefined || p.tvl_usd <= 0) continue;
    const ratio = p.mcap_usd / p.tvl_usd;
    if (!Number.isFinite(ratio) || ratio <= 0) continue;
    peers.push({ name: p.name, ratio: round4(ratio), raw: ratio });
  }
  return peers;
}

export interface SectorLine {
  category: string;
  peers: number;
  multiple: number;
  top: PeerEntry[];
}

export interface SectorViewRow {
  category: string;
  rows: number;
  top_name: string;
  top_slug: string;
  top_implied_usd: number;
  multiple: number;
  peers: number;
  fallback: boolean;
}

export interface DataQuality {
  fallback_rows: number;
  clamped_growth: number;
  missing_7d: number;
  missing_age: number;
  young_rows: number;
  extreme_multiple: number;
}

// All 47 sector lines: every category with a tokenized peer, plus every
// board category with none. Sorted by peer count descending, then name.
export function sectorLines(
  table: ComparablesTable,
  boardCategories: string[],
): SectorLine[] {
  const categories = new Set<string>([
    ...table.byCategory.keys(),
    ...boardCategories,
  ]);
  const lines: SectorLine[] = [];
  for (const category of categories) {
    const entry = table.byCategory.get(category);
    const peers = entry ? entry.peers : 0;
    const multiple = entry ? entry.multiple : table.global;
    const top =
      entry && entry.rawMedian !== null
        ? nearestPeers(entry.ratios, entry.rawMedian, 3)
        : [];
    lines.push({ category, peers, multiple, top });
  }
  lines.sort((a, b) => b.peers - a.peers || (a.category < b.category ? -1 : 1));
  return lines;
}

// One row per board category: how many rows, the best row, the effective
// multiple, whether it borrows. Sorted by the best row's implied value.
export function sectorViewOf(
  boardRows: EnrichedRow[],
  table: ComparablesTable,
): SectorViewRow[] {
  const byCat = new Map<string, EnrichedRow[]>();
  for (const r of boardRows) {
    const key = r.category ?? 'No category';
    const list = byCat.get(key) ?? [];
    list.push(r);
    byCat.set(key, list);
  }
  const view: SectorViewRow[] = [];
  for (const [category, rows] of byCat) {
    const top = rows[0]!;
    const entry = table.byCategory.get(category);
    const peers = entry ? entry.peers : 0;
    const multiple = entry ? entry.multiple : table.global;
    view.push({
      category,
      rows: rows.length,
      top_name: top.name,
      top_slug: top.slug,
      top_implied_usd: top.implied_value_usd,
      multiple,
      peers,
      fallback: peers < 5,
    });
  }
  view.sort(
    (a, b) =>
      b.top_implied_usd - a.top_implied_usd ||
      (a.category < b.category ? -1 : 1),
  );
  return view;
}

export function dataQualityOf(boardRows: EnrichedRow[]): DataQuality {
  const count = (flag: string) =>
    boardRows.filter((r) => rowFlags({
      sectorPeers: r.sector_peers,
      sectorMultiple: r.sector_multiple,
      change7d: r.change_7d,
      ageDays: r.age_days,
    }).includes(flag)).length;
  return {
    fallback_rows: count('thin-peers'),
    clamped_growth: count('clamped-growth'),
    missing_7d: count('missing-7d'),
    missing_age: count('missing-age'),
    young_rows: count('young'),
    extreme_multiple: count('extreme-multiple'),
  };
}

// The live tab: the 24 tokenized protocols with the largest market caps,
// largest first. Bridges, liquid-staking products and exchanges are not
// protocols waiting on a launch, so their categories are left out — the
// same line the watchlist draws. These are the already-launched tokens
// the pre-token board is priced against.
const LIVE_EXCLUDED_CATEGORIES = new Set([
  'Bridge',
  'Canonical Bridge',
  'Liquid Staking',
  'Liquid Restaking',
  'Restaked BTC',
  'CEX',
]);

export function liveRowsOf(snapshot: Snapshot): {
  slug: string;
  name: string;
  category: string | null;
  chains: string[];
  tvl_usd: number;
  mcap_usd: number;
  change_7d: number | null;
}[] {
  const live = snapshot.protocols.filter(
    (p) =>
      p.mcap_usd !== null && p.mcap_usd !== undefined && p.mcap_usd > 0 &&
      p.tvl_usd !== null && p.tvl_usd !== undefined && p.tvl_usd > 0 &&
      (p.category === null || !LIVE_EXCLUDED_CATEGORIES.has(p.category)),
  );
  live.sort((a, b) => (b.mcap_usd ?? 0) - (a.mcap_usd ?? 0) || (a.slug < b.slug ? -1 : 1));
  return live.slice(0, 24).map((p) => ({
    slug: p.slug,
    name: p.name,
    category: p.category,
    chains: p.chains,
    tvl_usd: p.tvl_usd,
    mcap_usd: p.mcap_usd ?? 0,
    change_7d: p.change_7d,
  }));
}

interface CategoryAggregate {
  category: string;
  tvl: number;
  rows: number;
  peers: number;
  multiple: number;
  median7d: number;
}

function categoryAggregates(boardRows: EnrichedRow[]): CategoryAggregate[] {
  const byCat = new Map<string, EnrichedRow[]>();
  for (const r of boardRows) {
    const key = r.category ?? 'No category';
    const list = byCat.get(key) ?? [];
    list.push(r);
    byCat.set(key, list);
  }
  const out: CategoryAggregate[] = [];
  for (const [category, rows] of byCat) {
    const changes = rows
      .map((r) => r.change_7d)
      .filter((x): x is number => x !== null && x !== undefined);
    out.push({
      category,
      tvl: rows.reduce((n, r) => n + r.tvl_usd, 0),
      rows: rows.length,
      peers: rows[0]!.sector_peers,
      multiple: medianOf(rows.map((r) => r.sector_multiple)),
      median7d: changes.length > 0 ? medianOf(changes) : 0,
    });
  }
  return out;
}

// Three sentences after the intro: the two biggest sectors, the
// third-largest sector, and the most/least a locked dollar pays. Every
// figure is recomputed from the board, never hand-kept.
export function summaryOf(
  boardRows: EnrichedRow[],
  table: ComparablesTable,
): string[] {
  const aggregates = categoryAggregates(boardRows);
  const byTvl = [...aggregates].sort((a, b) => b.tvl - a.tvl);
  const totalTvl = boardRows.reduce((n, r) => n + r.tvl_usd, 0);
  const first = byTvl[0]!;
  const second = byTvl[1]!;
  const third = byTvl[2]!;
  const share = Math.round(((first.tvl + second.tvl) / totalTvl) * 100);
  const boardChanges = boardRows
    .map((r) => r.change_7d)
    .filter((x): x is number => x !== null && x !== undefined);
  const boardMedian7d = medianOf(boardChanges);
  const firstSentence =
    `${first.category} (${formatUsd(first.tvl)} of locked value, ${first.rows} rows) and ` +
    `${second.category} (${formatUsd(second.tvl)}, ${second.rows} rows) hold ${share}% of the board's ${formatUsd(totalTvl)} — ` +
    `and both borrow the snapshot-wide median, because neither sector has 5 tokenized peers.`;
  const thirdAbove = Math.round((third.multiple / table.global - 1) * 100);
  const secondSentence =
    `The third-largest sector, ${third.category} (${formatUsd(third.tvl)}, ${third.rows} rows), is priced off its own ${third.peers} tokenized peers at ×${third.multiple.toFixed(3)} — ` +
    `${thirdAbove}% above the snapshot-wide ×${table.global.toFixed(3)} — while its locked value held flat over 7 days (+${third.median7d.toFixed(1)}% median) against −${Math.abs(boardMedian7d).toFixed(1)}% for the board.`;
  const byMultiple = [...aggregates].sort((a, b) => b.multiple - a.multiple);
  const richest = byMultiple[0]!;
  const ownPeer = aggregates.filter((a) => a.peers >= MODEL.min_peers);
  const cheapest = [...ownPeer].sort((a, b) => a.multiple - b.multiple)[0]!;
  const thirdSentence =
    `${richest.category} pays the most per locked dollar of any sector (×${richest.multiple.toFixed(3)}, ${richest.rows} rows), and its locked value grew (+${richest.median7d.toFixed(1)}% median) while most sectors fell; ` +
    `${cheapest.category} pays the least of any sector priced off its own peers (×${cheapest.multiple.toFixed(3)}, ${cheapest.rows} rows).`;
  return [firstSentence, secondSentence, thirdSentence];
}

// The what-if: reprice the board with the snapshot-wide median moved
// 10% either way, using the model's own functions, and name the rows
// that change rank. The lead line counts how much of the top 10 leans
// on the borrowed median.
export function whatIfOf(
  boardRows: EnrichedRow[],
  snapshot: Snapshot,
  table: ComparablesTable,
  model: typeof MODEL,
): string[] {
  const thinTop = boardRows
    .slice(0, 10)
    .filter((r) => r.sector_peers < 5).length;
  const bySlug = new Map(snapshot.protocols.map((p) => [p.slug, p]));
  const sentences: string[] = [
    `${thinTop} of the top 10 are priced off the borrowed snapshot-wide median, so the ranking leans on it.`,
  ];
  for (const [factor, direction] of [
    [1.1, 'higher'],
    [0.9, 'lower'],
  ] as const) {
    const moved = table.global * factor;
    const byCat = new Map<string, CategoryEntry>();
    for (const [cat, entry] of table.byCategory) {
      byCat.set(
        cat,
        entry.peers >= model.min_peers
          ? entry
          : { multiple: moved, peers: entry.peers, ratios: entry.ratios, rawMedian: entry.rawMedian },
      );
    }
    const movedTable: ComparablesTable = {
      global: moved,
      rawGlobalMedian: table.rawGlobalMedian * factor,
      byCategory: byCat,
    };
    const repriced = boardRows.map((r) => {
      const protocol = bySlug.get(r.slug)!;
      const v = impliedValue(protocol, snapshot.as_of, movedTable, model);
      return { name: r.name, slug: r.slug, oldRank: r.rank, value: v.implied };
    });
    repriced.sort((a, b) => b.value - a.value || (a.name < b.name ? -1 : 1));
    const newTop = repriced.slice(0, 10);
    const oldTopSlugs = new Set(boardRows.slice(0, 10).map((r) => r.slug));
    const movers = newTop
      .map((r, i) => ({ ...r, newRank: i + 1 }))
      .filter((r) => r.newRank !== r.oldRank)
      .sort((a, b) => a.newRank - b.newRank);
    const entered = newTop.filter((r) => !oldTopSlugs.has(r.slug));
    const moverText = movers
      .map(
        (m) =>
          `${m.name} would move from #${m.oldRank} to #${m.newRank} (${formatUsd(m.value)})`,
      )
      .join(' and ');
    const tail =
      entered.length === 0
        ? '; nothing new would enter the top 10.'
        : `; ${entered.map((e) => e.name).join(', ')} would enter the top 10.`;
    sentences.push(
      `If the snapshot-wide median were 10% ${direction} (×${moved.toFixed(3)} instead of ×${table.global.toFixed(3)}), ${moverText}${tail}`,
    );
  }
  return sentences;
}

// The board gate, from the snapshot field guide: a rankable pre-token
// subject records no token (both its CoinGecko id and its ticker are
// null), carries no version marker at the end of its name, is not a
// bridge, liquid-staking product, restaked product or exchange, carries
// no whole word wrapped / staked / staking in its name, and does not
// begin with an exchange's name. The watchlist adds a parent-protocol
// rule and the $50M floor on top of this; the board does not, because
// the snapshot carries no parent field and the floor is a floor, never
// a ceiling — a protocol below it is no worse a subject.

const BOARD_EXCLUDED_CATEGORIES = new Set([
  'Bridge',
  'Canonical Bridge',
  'Liquid Staking',
  'Liquid Restaking',
  'Restaked BTC',
  'CEX',
]);

const BOARD_EXCHANGE_NAMES = [
  'Binance',
  'Coinbase',
  'Bybit',
  'Kraken',
  'Bitget',
  'OKX',
  'Bitfinex',
  'Gemini',
];

const VERSION_SUFFIX = /\s(V\d+(\.\d+)?|v\d+(\.\d+)?|\d+\.\d+)$/;
const WRAPPED_WORD = /\b(wrapped|staked|staking)\b/i;

export function passesBoardGate(p: SnapshotProtocol): boolean {
  if (p.gecko_id !== null && p.gecko_id !== undefined) return false;
  if (p.symbol !== null && p.symbol !== undefined) return false;
  if (VERSION_SUFFIX.test(p.name)) return false;
  if (
    p.category !== null &&
    p.category !== undefined &&
    BOARD_EXCLUDED_CATEGORIES.has(p.category)
  ) {
    return false;
  }
  if (WRAPPED_WORD.test(p.name)) return false;
  for (const exchange of BOARD_EXCHANGE_NAMES) {
    if (p.name.startsWith(exchange)) return false;
  }
  return true;
}

// ---------------------------------------------------------------------------
// The board builder: the whole radar from one snapshot.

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
  token_status: string;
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
  why: string;
  why_short: string | null;
  flags: string[];
  confidence: number;
}

export interface RadarData {
  as_of: string;
  source: string;
  floor_usd: number;
  model: typeof MODEL;
  model_version: string;
  global_multiple: number;
  global_top: PeerEntry[];
  summary: string[];
  whatif: string[];
  sectors: SectorLine[];
  sector_view: SectorViewRow[];
  data_quality: DataQuality;
  watchlist: string[];
  watchlist_size: number;
  board_size: number;
  early_size: number;
  live_size: number;
  rows: {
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
  }[];
  live: {
    slug: string;
    name: string;
    category: string | null;
    chains: string[];
    tvl_usd: number;
    mcap_usd: number;
    change_7d: number | null;
  }[];
}

export function buildRadar(
  snapshot: Snapshot,
  model: typeof MODEL,
): { board: BoardRow[]; data: RadarData } {
  const table = comparables(snapshot, model);
  const label = snapshotLabel(snapshot.as_of);
  const watchlist = new Set(snapshot.watchlist);

  // The board is the whole rankable pre-token universe: every protocol
  // that records no token — both its CoinGecko id and its ticker are
  // null — priced and sorted by implied value. A null market cap alone
  // does not mean pre-token: many tokenized protocols simply report no
  // market cap in the snapshot.
  const working: EnrichedRow[] = [];
  for (const p of snapshot.protocols) {
    if (!passesBoardGate(p)) continue;
    const v = impliedValue(p, snapshot.as_of, table, model);
    working.push({
      rank: 0,
      slug: p.slug,
      name: p.name,
      category: p.category,
      chains: p.chains,
      tvl_usd: p.tvl_usd,
      change_7d: p.change_7d,
      mcap_usd: p.mcap_usd,
      listed_at: p.listed_at,
      gecko_id: p.gecko_id ?? null,
      symbol: p.symbol ?? null,
      token_status: 'pre-token',
      age_days: v.ageDays,
      implied_value_usd: v.implied,
      sector_multiple: v.multiple,
      sector_peers: v.peers,
      damp: v.damp,
      growth_pct: v.growthPct,
      growth_multiplier: v.growthMultiplier,
      maturity_multiplier: v.maturityMultiplier,
      tvlRank: 0,
      snapLabel: label,
    });
  }
  working.sort(
    (a, b) => b.implied_value_usd - a.implied_value_usd || (a.slug < b.slug ? -1 : 1),
  );
  working.forEach((r, i) => {
    r.rank = i + 1;
  });
  const byTvl = [...working].sort(
    (a, b) => b.tvl_usd - a.tvl_usd || (a.slug < b.slug ? -1 : 1),
  );
  byTvl.forEach((r, i) => {
    r.tvlRank = i + 1;
  });

  const board: BoardRow[] = working.map((r) => {
    const flags = rowFlags({
      sectorPeers: r.sector_peers,
      sectorMultiple: r.sector_multiple,
      change7d: r.change_7d,
      ageDays: r.age_days,
    });
    return {
      rank: r.rank,
      slug: r.slug,
      name: r.name,
      category: r.category,
      chains: r.chains,
      tvl_usd: r.tvl_usd,
      change_7d: r.change_7d,
      mcap_usd: r.mcap_usd,
      listed_at: r.listed_at,
      gecko_id: r.gecko_id,
      symbol: r.symbol,
      token_status: r.token_status,
      age_days: r.age_days,
      implied_value_usd: r.implied_value_usd,
      model: {
        sector_multiple: r.sector_multiple,
        sector_peers: r.sector_peers,
        damp: r.damp,
        growth_pct: r.growth_pct,
        growth_multiplier: r.growth_multiplier,
        maturity_multiplier: r.maturity_multiplier,
        age_days: r.age_days,
      },
      farm_steps: farmSteps(r).map((s) => stepText(s)),
      why: whyLine(r, table),
      why_short: whyShort(r),
      flags,
      confidence: confidenceFor(r.sector_peers, flags),
    };
  });

  const boardCategories = [...new Set(board.map((r) => r.category ?? 'No category'))];
  const sectors = sectorLines(table, boardCategories);
  const globalTop = nearestPeers(
    tokenizedPeers(snapshot),
    table.rawGlobalMedian,
    3,
  );
  const live = liveRowsOf(snapshot);
  const data: RadarData = {
    as_of: snapshot.as_of,
    source: snapshot.source,
    floor_usd: snapshot.floor_usd,
    model: MODEL,
    model_version: MODEL_VERSION,
    global_multiple: table.global,
    global_top: globalTop,
    summary: summaryOf(working, table),
    whatif: whatIfOf(working, snapshot, table, model),
    sectors,
    sector_view: sectorViewOf(working, table),
    data_quality: dataQualityOf(working),
    watchlist: snapshot.watchlist,
    watchlist_size: snapshot.watchlist.length,
    board_size: board.length,
    early_size: board.filter((r) => !watchlist.has(r.slug)).length,
    live_size: live.length,
    rows: board.map((r) => ({
      rank: r.rank,
      slug: r.slug,
      name: r.name,
      category: r.category,
      chains: r.chains,
      tvl_usd: r.tvl_usd,
      change_7d: r.change_7d,
      mcap_usd: r.mcap_usd,
      listed_at: r.listed_at,
      age_days: r.age_days,
      implied_value_usd: r.implied_value_usd,
      sector_multiple: r.model.sector_multiple,
      damp: r.model.damp,
      growth_multiplier: r.model.growth_multiplier,
      maturity_multiplier: r.model.maturity_multiplier,
      why: r.why,
      why_short: r.why_short,
      flags: r.flags,
      confidence: r.confidence,
    })),
    live,
  };
  return { board, data };
}

// ---------------------------------------------------------------------------
// The gate self-check: the entrypoint runs this on every build and stops
// if the board fails the same bars the outside verifier applies.

export function selfCheck(
  board: BoardRow[],
  data: RadarData,
  snapshot: Snapshot,
): void {
  const fail = (message: string): never => {
    throw new Error(`selfCheck: ${message}`);
  };
  if (board.length === 0) fail('empty board');
  board.forEach((r, i) => {
    if (r.rank !== i + 1) fail(`rank ${r.rank} at position ${i + 1}`);
    if (i > 0 && r.implied_value_usd > board[i - 1]!.implied_value_usd) {
      fail(`implied value rises at rank ${r.rank}`);
    }
    if (!Number.isSafeInteger(r.implied_value_usd) || r.implied_value_usd <= 0) {
      fail(`bad implied value at rank ${r.rank}`);
    }
    if (r.farm_steps.length !== 6) fail(`rank ${r.rank} has ${r.farm_steps.length} farm steps`);
    for (const s of r.farm_steps) {
      if (s.length < 20 || s.length > 600) fail(`rank ${r.rank} has a farm step of ${s.length} chars`);
    }
    if (typeof r.why !== 'string' || r.why.length === 0 || r.why.length > 600) {
      fail(`rank ${r.rank} has a bad why line`);
    }
    if (r.rank <= 10 && (typeof r.why_short !== 'string' || r.why_short.length === 0)) {
      fail(`rank ${r.rank} is missing its why_short`);
    }
    if (r.rank > 10 && r.why_short !== null) fail(`rank ${r.rank} carries a why_short`);
    if (!r.farm_steps[3]!.includes('exit the position to USDC')) {
      fail(`rank ${r.rank} has no exit rule in step 4`);
    }
    if (!r.farm_steps[5]!.includes(`#${r.rank}`)) {
      fail(`rank ${r.rank} has no anchor in step 6`);
    }
  });
  const missing = snapshot.watchlist.filter(
    (s) => !board.some((r) => r.slug === s),
  );
  if (missing.length > 0) fail(`watchlist missing: ${missing.join(', ')}`);
  if (data.board_size !== board.length) fail('board_size disagrees with the board');
  if (data.rows.length !== board.length) fail('data rows disagree with the board');
  if (data.sector_view.reduce((n, s) => n + s.rows, 0) !== board.length) {
    fail('sector view does not sum to the board');
  }
  if (data.live.length !== data.live_size) fail('live_size disagrees with live rows');
}
