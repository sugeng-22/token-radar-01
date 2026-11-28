// The token radar's model: one sealed snapshot in, one ranked board out.
//
// THE BOARD. Every protocol in the snapshot lands in exactly one of three buckets, and the dashboard
// accounts for all of them: protocols that record a token already (set aside as the live set), pre-token
// protocols that fail the derivative screen (named, with the reason), and the ranked board itself —
// every pre-token protocol that passes the screen, at any size. The snapshot's watchlist is the floor:
// all 40 of its slugs are ranked, and the board reaches far below it, because the radar exists to find
// the early ones. In this snapshot the board holds 198 rows of 758 protocols.
//
// THE SCREEN. A protocol is ranked only when its record shows no token (no market cap, no CoinGecko id,
// no symbol) and it is not a wrapped, staked, bridged or exchange product of something that already
// trades: its category is not Bridge, Canonical Bridge, Liquid Staking, Liquid Restaking, Restaked BTC
// or CEX, its name ends in no version marker and carries no whole word wrapped, staked or staking, and
// it does not begin with an exchange's name. The same screen is applied at every TVL, not only at the
// watchlist floor: a $6M staking wrapper is no more a future launch than a $600M one.
//
// THE VALUE MODEL. An implied value is what a launch would be worth if the protocol's record stayed as
// it is. It is priced the way the market already prices this protocol's own kind:
//
//   implied = tvl_usd x category_multiple x LAUNCH_HAIRCUT x growth_factor x maturity_factor
//
// - category_multiple: among the snapshot's tokenised protocols, the market cap / TVL ratio is the
//   market's own price for a dollar of TVL in that line of work. The category's multiple is the median
//   ratio of its tokenised peers, shrunk toward the global peer median with SHRINK_PEERS pseudo-peers,
//   so a category resting on one or two peers mostly inherits the global figure while a category with
//   fourteen peers speaks for itself. Peer hygiene first: exchange tokens are dropped (a CEX token's
//   cap over custodied balances prices the exchange, not a protocol), versioned legacy entries are
//   dropped (their TVL migrated to the current version while the token's cap did not), tokens are
//   counted once, and every ratio is winsorised into [RATIO_FLOOR, RATIO_CAP] before any median —
//   outside that band a ratio measures broken TVL accounting, not launch value. In this snapshot:
//   128 raw peers, 118 after hygiene, global median 0.241.
// - LAUNCH_HAIRCUT (0.85): a day-one token has no float depth, no listings and an unlock schedule
//   ahead of it; the median peer is a survivor. The board prices the launch, not the survivor.
// - growth_factor: the seven-day TVL change, clamped to [-50, +100] per cent so one wild week (the
//   snapshot's largest is +4,448%) cannot carry a ranking, weighted by GROWTH_WEIGHT.
// - maturity_factor: how long the protocol has run with no token, saturating at three years. A
//   protocol DefiLlama has tracked for years has a record a launch can be priced on; a two-day-old
//   one does not, yet. Unknown listing dates take the ranked set's median age.
//
// No protocol name is ever special-cased: the same functions score every row, and every row carries
// its own arithmetic (the multiple it used, its peer count, both factors) so a reader can check it.

/** The snapshot's protocol entry: exactly the ten fields the sealed input carries. */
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

/** The model's constants, stated in the dashboard and carried in data.js. */
export interface ModelConstants {
  shrink_peers: number;
  ratio_floor: number;
  ratio_cap: number;
  multiple_floor: number;
  multiple_cap: number;
  launch_haircut: number;
  growth_weight: number;
  growth_floor_pct: number;
  growth_cap_pct: number;
  maturity_floor: number;
  maturity_range: number;
  maturity_days: number;
}

export const MODEL: ModelConstants = {
  shrink_peers: 6,
  ratio_floor: 0.02,
  ratio_cap: 5,
  multiple_floor: 0.02,
  multiple_cap: 3,
  launch_haircut: 0.85,
  growth_weight: 0.4,
  growth_floor_pct: -50,
  growth_cap_pct: 100,
  maturity_floor: 0.7,
  maturity_range: 0.3,
  maturity_days: 1095,
};

/** The model's version label: the dashboard names it and the board's rows carry it. */
export const MODEL_VERSION = 'radar-2';

/** Why the snapshot is not one this model can score. */
export class SnapshotError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'SnapshotError';
  }
}

const DAY_MS = 86_400_000;
const round4 = (n: number): number => Math.round(n * 1e4) / 1e4;
const bySlugAsc = (a: SnapshotProtocol, b: SnapshotProtocol): number => (a.slug < b.slug ? -1 : a.slug > b.slug ? 1 : 0);

/** A whole day count from `listedAt` to `asOf`, clamped at zero; null when the date is absent or bad. */
export function ageDays(asOf: string, listedAt: string | null): number | null {
  if (listedAt === null) return null;
  const a = Date.parse(`${asOf}T00:00:00Z`);
  const b = Date.parse(`${listedAt}T00:00:00Z`);
  if (!Number.isFinite(a) || !Number.isFinite(b)) return null;
  return Math.max(0, Math.floor((a - b) / DAY_MS));
}

/** The median of a non-empty list: the middle value, or the mean of the two middle ones. */
export function median(values: number[]): number {
  const s = [...values].sort((a, b) => a - b);
  const mid = s.length >> 1;
  return s.length % 2 === 1 ? s[mid]! : (s[mid - 1]! + s[mid]!) / 2;
}

// ---------------------------------------------------------------------------
// The screen: which protocols a launch radar may rank at all.
// ---------------------------------------------------------------------------

/** DefiLlama's version-marker rule: a name ending in a release is a pool of another protocol. */
const VERSIONED = /\s(V\d+(\.\d+)?|v\d+(\.\d+)?|\d+\.\d+)$/;

/** A whole word wrapped, staked or staking, in any case. */
const WRAPPED_WORD = /\b(wrapped|staked|staking)\b/i;

/** An exchange's name at the start of a protocol's name. */
const EXCHANGE_NAME = /^(Binance|Coinbase|Bybit|Kraken|Bitget|OKX|Bitfinex|Gemini)\b/;

/** Categories that are a wrapped, staked, bridged or exchange product by construction. */
const PRODUCT_CATEGORIES = new Set(['Bridge', 'Canonical Bridge', 'Liquid Staking', 'Liquid Restaking', 'Restaked BTC', 'CEX']);

/** Whether a protocol records no token at all: no market cap, no CoinGecko id, no symbol. */
export function recordsNoToken(p: SnapshotProtocol): boolean {
  return p.mcap_usd === null && p.gecko_id === null && p.symbol === null;
}

/**
 * Why a pre-token protocol is screened out of the ranking, or null when it may be ranked.
 * The reasons are stated so the dashboard can account for every protocol it does not rank.
 */
export function screenReason(p: SnapshotProtocol): string | null {
  if (p.category !== null && PRODUCT_CATEGORIES.has(p.category)) {
    return p.category === 'CEX'
      ? 'An exchange product: its token would be the exchange\u2019s, not a launch of its own.'
      : `A ${p.category.toLowerCase()} product of an asset that already trades: a wrapper, not a launch still to come.`;
  }
  if (VERSIONED.test(p.name)) return 'A versioned entry of another protocol: the launch, if any, belongs to the parent.';
  if (WRAPPED_WORD.test(p.name)) return 'Its name marks it as a wrapped or staked product of an asset that already trades.';
  if (EXCHANGE_NAME.test(p.name)) return 'It begins with an exchange\u2019s name: an exchange product, not an independent launch.';
  return null;
}

/** Whether a protocol belongs on the ranked board: pre-token and through the screen. */
export function isRankable(p: SnapshotProtocol): boolean {
  return recordsNoToken(p) && screenReason(p) === null;
}

// ---------------------------------------------------------------------------
// Calibration: what the market already pays for a dollar of TVL, by category.
// ---------------------------------------------------------------------------

/** One category's calibration: how many clean peers, their median ratio, and the shrunk multiple used. */
export interface CategoryCalibration {
  peers: number;
  peer_median: number | null;
  multiple: number;
}

/** The whole calibration: the global peer median and every category's figures. */
export interface Calibration {
  peer_count: number;
  raw_peer_count: number;
  global_median: number;
  by_category: Map<string, CategoryCalibration>;
}

/**
 * The tokenised peers a category multiple may rest on: protocols that record a token with a quoted
 * market cap, minus exchange tokens and versioned legacy entries, each token counted once (its
 * largest-TVL entry), every ratio winsorised into the model's band.
 */
export function calibrate(snapshot: Snapshot, model: ModelConstants = MODEL): Calibration {
  const raw = snapshot.protocols.filter((p) => !recordsNoToken(p) && p.mcap_usd !== null && p.mcap_usd > 0 && p.tvl_usd > 0);
  const byToken = new Map<string, SnapshotProtocol>();
  for (const p of raw) {
    if (p.category === 'CEX' || VERSIONED.test(p.name)) continue;
    const key = p.gecko_id ?? p.symbol ?? p.slug;
    const kept = byToken.get(key);
    if (kept === undefined || p.tvl_usd > kept.tvl_usd) byToken.set(key, p);
  }
  const peers = [...byToken.values()].sort(bySlugAsc);
  const ratioOf = (p: SnapshotProtocol): number => Math.min(model.ratio_cap, Math.max(model.ratio_floor, p.mcap_usd! / p.tvl_usd));
  const globalMedian = median(peers.map(ratioOf));
  const ratiosByCategory = new Map<string, number[]>();
  for (const p of peers) {
    const cat = p.category ?? '';
    const list = ratiosByCategory.get(cat);
    if (list === undefined) ratiosByCategory.set(cat, [ratioOf(p)]);
    else list.push(ratioOf(p));
  }
  const byCategory = new Map<string, CategoryCalibration>();
  for (const [cat, ratios] of ratiosByCategory) {
    const med = median(ratios);
    const shrunk = (ratios.length * med + model.shrink_peers * globalMedian) / (ratios.length + model.shrink_peers);
    byCategory.set(cat, {
      peers: ratios.length,
      peer_median: med,
      multiple: Math.min(model.multiple_cap, Math.max(model.multiple_floor, shrunk)),
    });
  }
  return { peer_count: peers.length, raw_peer_count: raw.length, global_median: globalMedian, by_category: byCategory };
}

/** A category's multiple: its shrunk figure, or the global median when the category has no peers. */
export function categoryMultiple(calibration: Calibration, category: string | null, model: ModelConstants = MODEL): CategoryCalibration {
  const found = calibration.by_category.get(category ?? '');
  if (found !== undefined) return found;
  return {
    peers: 0,
    peer_median: null,
    multiple: Math.min(model.multiple_cap, Math.max(model.multiple_floor, calibration.global_median)),
  };
}

// ---------------------------------------------------------------------------
// The implied value of one protocol.
// ---------------------------------------------------------------------------

/** One protocol's full arithmetic, carried on its board row so a reader can check it. */
export interface ValueBreakdown {
  implied: number;
  category_multiple: number;
  peer_count: number;
  growth_pct: number;
  growth_multiplier: number;
  maturity_multiplier: number;
  age_days: number | null;
}

/** The implied launch value of one pre-token protocol, with every factor that produced it. */
export function impliedValue(
  protocol: SnapshotProtocol,
  asOf: string,
  calibration: Calibration,
  defaultAgeDays: number,
  model: ModelConstants = MODEL,
): ValueBreakdown {
  const cal = categoryMultiple(calibration, protocol.category, model);
  const age = ageDays(asOf, protocol.listed_at);
  const ageForModel = age ?? defaultAgeDays;
  const rawGrowth = protocol.change_7d ?? 0;
  const growthPct = Math.min(model.growth_cap_pct, Math.max(model.growth_floor_pct, rawGrowth));
  const growthMult = 1 + (growthPct / 100) * model.growth_weight;
  const maturityMult = model.maturity_floor + (Math.min(Math.max(ageForModel, 0), model.maturity_days) / model.maturity_days) * model.maturity_range;
  const implied = Math.max(1, Math.round(protocol.tvl_usd * cal.multiple * model.launch_haircut * growthMult * maturityMult));
  return {
    implied,
    category_multiple: round4(cal.multiple),
    peer_count: cal.peers,
    growth_pct: growthPct,
    growth_multiplier: round4(growthMult),
    maturity_multiplier: round4(maturityMult),
    age_days: age,
  };
}

// ---------------------------------------------------------------------------
// Farm plans: concrete steps, each with what it costs and how long it takes.
// ---------------------------------------------------------------------------

/** A farm step: the action, what it costs, and how long it takes. */
export interface FarmStep {
  text: string;
  cost: string;
  time: string;
}

/** A step as one string: its action, then its cost and time, within the gate's 20..600 characters. */
export function stepText(step: FarmStep): string {
  let s = `${step.text} Cost: ${step.cost}. Time: ${step.time}.`;
  if (s.length > 600) s = `${s.slice(0, 596)}...`;
  if (s.length < 20) s = `${s} Hold the position and check the protocol's own page.`;
  return s;
}

/** Chains a farmer would rather pay gas on, cheapest first: the first one the protocol lists wins. */
const CHEAP_CHAINS = ['Solana', 'Base', 'Arbitrum', 'Optimism', 'Polygon', 'Avalanche', 'BSC', 'Sui', 'Aptos', 'Near', 'Starknet', 'Linea', 'Scroll', 'Mantle', 'Unichain'];

/** The chain to farm on: the cheapest the protocol lists, else its first chain. */
function farmChain(p: SnapshotProtocol): string {
  for (const cheap of CHEAP_CHAINS) if (p.chains.includes(cheap)) return cheap;
  return p.chains.length > 0 ? p.chains[0]! : 'its main chain';
}

/** What one transaction costs on a chain, in the words a farmer budgets with. */
function gasFor(chain: string): string {
  if (chain === 'Ethereum') return '$10 to $25 of gas on Ethereum mainnet';
  if (chain === 'Solana') return 'under $0.10 of fees on Solana';
  if (chain === 'Bitcoin') return '$1 to $5 of Bitcoin network fees';
  return `$1 to $5 of gas on ${chain}`;
}

/** How much capital one farm position needs, from the protocol's own TVL. */
function capitalFor(p: SnapshotProtocol): number {
  if (p.tvl_usd >= 1_000_000_000) return 250;
  if (p.tvl_usd >= 250_000_000) return 150;
  if (p.tvl_usd >= 50_000_000) return 100;
  return 50;
}

/** How long to hold, from the protocol's age: younger protocols get a longer qualifying window. */
function holdDaysFor(age: number | null): number {
  if (age === null) return 45;
  if (age < 180) return 60;
  if (age < 365) return 45;
  return 30;
}

/** A category's two working actions: opening the position, then deepening it. */
function actionsFor(p: SnapshotProtocol, capital: number, chain: string): [string, string] {
  const c = p.category ?? '';
  const name = p.name;
  const exact: Record<string, [string, string]> = {
    'Lending': [
      `Supply $${capital} of USDC to ${name} on ${chain} and leave the supplied balance untouched.`,
      `Borrow about 40% of the supplied value in the same asset and supply it back once, so both sides of the market carry your wallet.`,
    ],
    'CDP': [
      `Deposit $${capital} of collateral into a ${name} vault on ${chain} and mint its stablecoin against it at a conservative ratio.`,
      `Hold the minted stablecoin, or place it in the protocol's own stability pool, so the mint stays active.`,
    ],
    'CDP Manager': [
      `Deposit $${capital} of collateral through ${name} on ${chain} and mint the stablecoin it manages.`,
      `Keep the position's health factor above 2 and add a small top-up deposit in the second week.`,
    ],
    'Dexs': [
      `Provide $${capital} of liquidity, split evenly between USDC and the pool's other asset, to ${name}'s most-used pool on ${chain}.`,
      `Make two or three real swaps a week through ${name} so the wallet carries trading volume as well as liquidity.`,
    ],
    'Derivatives': [
      `Deposit $${capital} of USDC as margin on ${name} and open one small position hedged against a spot holding.`,
      `Trade a little each week, keeping total volume near $${capital * 4} a month, and never chase volume with size you cannot afford to lose.`,
    ],
    'Yield': [
      `Deposit $${capital} of USDC into a ${name} vault on ${chain} and keep the vault shares in the same wallet.`,
      `Claim and re-deposit the yield once a week so the compounding is on record.`,
    ],
    'Yield Aggregator': [
      `Deposit $${capital} of USDC into the ${name} vault on ${chain} whose strategy you understand best.`,
      `After two weeks, split a further $${Math.round(capital / 2)} into a second ${name} vault so two strategies carry your wallet.`,
    ],
    'Risk Curators': [
      `Deposit $${capital} of USDC into a ${name}-curated vault on ${chain} (the vaults sit on lending markets it curates) and keep the shares.`,
      `Spread a second, smaller deposit of $${Math.round(capital / 2)} into another ${name}-curated vault on a different market.`,
    ],
    'Onchain Capital Allocator': [
      `Deposit $${capital} of USDC into a ${name} allocation vault on ${chain} and hold the shares it issues.`,
      `Leave the allocation untouched through at least one full rebalancing cycle, then add $${Math.round(capital / 2)} more.`,
    ],
    'RWA': [
      `Subscribe $${capital} through ${name} on ${chain} to its yield-bearing asset, completing any eligibility check it asks for.`,
      `Hold through one full distribution or interest cycle so the holding period is on record.`,
    ],
    'Basis Trading': [
      `Deposit $${capital} of USDC into the ${name} basis vault on ${chain} and keep the position through the funding cycle.`,
      `Add a second deposit after the first funding payments land, so two cycles carry your wallet.`,
    ],
    'Restaking': [
      `Restake $${capital} of the chain's staking asset through ${name} on ${chain} and keep the receipt token.`,
      `Delegate to one of its operators and leave the delegation unchanged for the season.`,
    ],
    'Staking Pool': [
      `Stake $${capital} of the chain's native asset with ${name} on ${chain} and keep the staking receipt.`,
      `Claim staking rewards monthly and restake them from the same wallet.`,
    ],
    'Leveraged Farming': [
      `Open a $${capital} leveraged farm on ${name}'s most liquid pair on ${chain}, at no more than 2x leverage.`,
      `Check the position's health weekly and top up collateral before it ever nears liquidation.`,
    ],
    'Chain': [
      `Bridge $${capital} of USDC to the ${name} chain and hold it in the wallet you bridged with.`,
      `Use two or three of the chain's native apps each week, so the wallet is an early active address, not a parked one.`,
    ],
    'Prediction Market': [
      `Fund $${capital} on ${name} and place small positions on markets you have actually read.`,
      `Trade a little each week across different markets; size for the record, not for a payout.`,
    ],
    'Insurance': [
      `Buy $${capital} of cover from ${name} on ${chain} against a position you really hold.`,
      `Renew the cover once before it lapses so the policy history is continuous.`,
    ],
    'Cross Chain Bridge': [
      `Bridge $${capital} of USDC through ${name} to ${chain} and use the bridged funds in the destination app.`,
      `Bridge a smaller amount back the following week, so both directions carry your wallet.`,
    ],
    'Indexes': [
      `Buy $${capital} of a ${name} index on ${chain} and hold it in the farming wallet.`,
      `Add a small monthly purchase so the holding spans several snapshots.`,
    ],
    'Payments': [
      `Fund $${capital} on ${name} and make real payments from the farming wallet each week.`,
      `Keep a balance on the platform between payments rather than sweeping it clean.`,
    ],
  };
  if (exact[c] !== undefined) return exact[c]!;
  const lc = c.toLowerCase();
  if (lc.includes('lend')) return exact['Lending']!;
  if (lc.includes('dex') || lc.includes('liquidity')) return exact['Dexs']!;
  if (lc.includes('staking') || lc.includes('staked')) return exact['Staking Pool']!;
  if (lc.includes('restak')) return exact['Restaking']!;
  if (lc.includes('yield') || lc.includes('farm') || lc.includes('vault')) return exact['Yield']!;
  if (lc.includes('derivative') || lc.includes('perpetual') || lc.includes('options')) return exact['Derivatives']!;
  if (lc.includes('stable')) return exact['CDP']!;
  if (lc.includes('bridge')) return exact['Cross Chain Bridge']!;
  return [
    `Deposit $${capital} of USDC into ${name} on ${chain} and keep the position open in the farming wallet.`,
    `Make one further deposit or interaction in the second week, so the wallet's activity is not a single day.`,
  ];
}

/**
 * A protocol's farm plan: seven steps, each an action with a cost and a time, derived from the
 * protocol's own record (category, chains, TVL, age) — never from a hand-written list of names.
 * One wallet, honestly used: these plans qualify a genuine user, they do not fake one.
 */
export function farmSteps(p: SnapshotProtocol, age: number | null): FarmStep[] {
  const chain = farmChain(p);
  const capital = capitalFor(p);
  const hold = holdDaysFor(age);
  const gas = gasFor(chain);
  const [open, deepen] = actionsFor(p, capital, chain);
  const breadth =
    p.chains.length >= 3
      ? ` ${p.name} runs on ${p.chains.length} chains: repeat the opening position with $${Math.round(capital / 2)} on a second one it lists, because multi-chain users are the ones launches usually count first.`
      : '';
  return [
    {
      text: `Set up one fresh wallet for this farm and keep its seed phrase offline; fund it only with what the plan below needs.`,
      cost: 'under $3 to fund and make the first transaction',
      time: '5 minutes',
    },
    {
      text: open,
      cost: `$${capital} of capital and ${gas}`,
      time: '15 minutes to set up',
    },
    {
      text: deepen,
      cost: `${gas} again, plus any deposit the step itself names`,
      time: '10 minutes',
    },
    {
      text: `Return once a week for one qualifying action — a deposit, a claim, a swap or a vote — so the wallet reads as a user, not a drive-by.${breadth}`,
      cost: 'about $2 of gas a week on a low-fee chain, more on Ethereum',
      time: '10 minutes a week',
    },
    {
      text: `Hold the position for at least ${hold} days, so it is counted in more than one weekly snapshot of the protocol.`,
      cost: `the $${capital} stays in the position for the whole hold`,
      time: `${hold} days`,
    },
    {
      text: `Each month, open the protocol's own points or rewards page from its official site and check the wallet is being counted; claim only from links that page publishes.`,
      cost: 'nothing to check, and never pay anyone to claim for you',
      time: '10 minutes a month',
    },
    {
      text: `Keep a farm log (wallet, dates, amounts, transaction hashes) and unwind in reverse order once a claim window closes or the record changes — the log is what lets you prove the position was real.`,
      cost: `${gas} to unwind`,
      time: '15 minutes',
    },
  ];
}

// ---------------------------------------------------------------------------
// The board, the live set and the screened set: all 758, accounted for.
// ---------------------------------------------------------------------------

/** One row of board.json: the ranked board's row, with its arithmetic attached. */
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
  watchlist: boolean;
  age_days: number | null;
  implied_value_usd: number;
  model: {
    category_multiple: number;
    peer_count: number;
    growth_pct: number;
    growth_multiplier: number;
    maturity_multiplier: number;
    age_days: number | null;
  };
  farm_steps: string[];
}

/** The dashboard's compact view of one ranked row. */
export interface RadarRow {
  rank: number;
  slug: string;
  name: string;
  category: string | null;
  chains: string[];
  tvl_usd: number;
  change_7d: number | null;
  listed_at: string | null;
  age_days: number | null;
  watchlist: boolean;
  implied_value_usd: number;
  category_multiple: number;
  peer_count: number;
  growth_multiplier: number;
  maturity_multiplier: number;
  farm_steps: string[];
}

/** A live-token protocol: it already trades, so the board shows the market's own value, not a model's. */
export interface LiveRow {
  slug: string;
  name: string;
  category: string | null;
  chains: string[];
  tvl_usd: number;
  mcap_usd: number | null;
  change_7d: number | null;
  symbol: string | null;
}

/** A pre-token protocol the screen kept off the board, with the reason stated. */
export interface ScreenedRow {
  slug: string;
  name: string;
  category: string | null;
  tvl_usd: number;
  reason: string;
}

/** Everything the dashboard needs: the board, the live set, the screened set, and the model it runs. */
export interface RadarData {
  as_of: string;
  source: string;
  floor_usd: number;
  model: ModelConstants;
  model_version: string;
  counts: { protocols: number; watchlist: number; ranked: number; live: number; screened: number };
  calibration: { peers: number; raw_peers: number; global_median: number };
  rows: RadarRow[];
  live: LiveRow[];
  screened: ScreenedRow[];
}

/** The protocols the board ranks, strongest first, with ranks 1..n and a farm plan each. */
export function buildBoard(snapshot: Snapshot, calibration: Calibration, model: ModelConstants = MODEL): BoardRow[] {
  const watchlist = new Set(snapshot.watchlist);
  const ranked = snapshot.protocols.filter(isRankable).sort(bySlugAsc);
  const knownAges = ranked.map((p) => ageDays(snapshot.as_of, p.listed_at)).filter((a): a is number => a !== null);
  const defaultAge = knownAges.length > 0 ? Math.round(median(knownAges)) : 365;
  const scored = ranked.map((p) => ({ p, v: impliedValue(p, snapshot.as_of, calibration, defaultAge, model) }));
  scored.sort((a, b) => b.v.implied - a.v.implied || bySlugAsc(a.p, b.p));
  return scored.map((s, i) => ({
    rank: i + 1,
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
    watchlist: watchlist.has(s.p.slug),
    age_days: s.v.age_days,
    implied_value_usd: s.v.implied,
    model: {
      category_multiple: s.v.category_multiple,
      peer_count: s.v.peer_count,
      growth_pct: s.v.growth_pct,
      growth_multiplier: s.v.growth_multiplier,
      maturity_multiplier: s.v.maturity_multiplier,
      age_days: s.v.age_days,
    },
    farm_steps: farmSteps(s.p, s.v.age_days).map(stepText),
  }));
}

/** The live-token protocols, by market cap, for the dashboard's Live view. */
export function liveRows(snapshot: Snapshot): LiveRow[] {
  return snapshot.protocols
    .filter((p) => !recordsNoToken(p))
    .sort((a, b) => (b.mcap_usd ?? -1) - (a.mcap_usd ?? -1) || b.tvl_usd - a.tvl_usd || bySlugAsc(a, b))
    .map((p) => ({
      slug: p.slug,
      name: p.name,
      category: p.category,
      chains: p.chains,
      tvl_usd: p.tvl_usd,
      mcap_usd: p.mcap_usd,
      change_7d: p.change_7d,
      symbol: p.symbol,
    }));
}

/** The pre-token protocols the screen kept off the board, each with its reason. */
export function screenedRows(snapshot: Snapshot): ScreenedRow[] {
  return snapshot.protocols
    .filter((p) => recordsNoToken(p) && !isRankable(p))
    .sort((a, b) => b.tvl_usd - a.tvl_usd || bySlugAsc(a, b))
    .map((p) => ({ slug: p.slug, name: p.name, category: p.category, tvl_usd: p.tvl_usd, reason: screenReason(p)! }));
}

/** Everything the dashboard renders, from the snapshot. */
export function buildRadar(snapshot: Snapshot, model: ModelConstants = MODEL): { board: BoardRow[]; radar: RadarData } {
  const calibration = calibrate(snapshot, model);
  const board = buildBoard(snapshot, calibration, model);
  const live = liveRows(snapshot);
  const screened = screenedRows(snapshot);
  const radar: RadarData = {
    as_of: snapshot.as_of,
    source: snapshot.source,
    floor_usd: snapshot.floor_usd,
    model,
    model_version: MODEL_VERSION,
    counts: {
      protocols: snapshot.protocols.length,
      watchlist: snapshot.watchlist.length,
      ranked: board.length,
      live: live.length,
      screened: screened.length,
    },
    calibration: { peers: calibration.peer_count, raw_peers: calibration.raw_peer_count, global_median: round4(calibration.global_median) },
    rows: board.map((r) => ({
      rank: r.rank,
      slug: r.slug,
      name: r.name,
      category: r.category,
      chains: r.chains,
      tvl_usd: r.tvl_usd,
      change_7d: r.change_7d,
      listed_at: r.listed_at,
      age_days: r.age_days,
      watchlist: r.watchlist,
      implied_value_usd: r.implied_value_usd,
      category_multiple: r.model.category_multiple,
      peer_count: r.model.peer_count,
      growth_multiplier: r.model.growth_multiplier,
      maturity_multiplier: r.model.maturity_multiplier,
      farm_steps: r.farm_steps,
    })),
    live,
    screened,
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
  if (board.length < 100) return `the board holds ${board.length} rows, under the gate's 100`;
  const ranks = board.map((r) => r.rank).sort((a, b) => a - b);
  for (let i = 0; i < ranks.length; i++) if (ranks[i] !== i + 1) return `rank ${i + 1} is ${ranks[i]}`;
  const byRank = [...board].sort((a, b) => a.rank - b.rank);
  for (let i = 1; i < byRank.length; i++) if (byRank[i]!.implied_value_usd > byRank[i - 1]!.implied_value_usd) return `row ${i + 1} outranks row ${i} on implied value`;
  if (board.length >= 2 && byRank[0]!.implied_value_usd === byRank[byRank.length - 1]!.implied_value_usd) {
    return `all ${board.length} rows share the same implied value: a board that ranks nothing by value is not a ranking`;
  }
  for (const r of board) {
    const steps = r.farm_steps;
    if (steps.length < 3 || steps.length > 12) return `${r.slug} has ${steps.length} farm steps`;
    for (const s of steps) {
      const trimmed = s.trim();
      if (trimmed.length < 20 || trimmed.length > 600) return `${r.slug} has a farm step of ${trimmed.length} characters once trimmed`;
    }
    if (!Number.isSafeInteger(r.implied_value_usd) || r.implied_value_usd <= 0 || r.implied_value_usd > 100_000_000_000_000) {
      return `${r.slug} has implied value ${r.implied_value_usd}`;
    }
  }
  return null;
}

/** A compact data.js: the dashboard's whole dataset as one script, no fetch and no network. */
export function dataScript(radar: RadarData): string {
  return `window.RADAR=${JSON.stringify(radar)};\n`;
}
