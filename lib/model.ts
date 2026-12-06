// Token Launch Radar model: one sealed DefiLlama snapshot in, one ranked board out.
//
// The model is fitted from the snapshot itself on every run, in four parts:
//
//   1. Comps curve. Protocols that already record a token with a market cap give
//      (TVL, market cap) pairs. A least-squares fit of log(mcap) on log(TVL),
//      after a declared ratio window and two rounds of residual clipping, gives
//      the base launch value for any TVL. Nothing is hardcoded per protocol.
//   2. Category residual. Inside the fitted comps, each category's median
//      actual/predicted ratio becomes a bounded factor, shrunk toward 1 by the
//      number of comps behind it, so a thin category cannot dominate the board.
//   3. Launch odds. The share of protocols that already record a token, by
//      category and by age cohort, smoothed toward the global rate, becomes a
//      bounded odds factor: categories and cohorts that tokenise often are
//      worth more of a farmer's time than ones that rarely do.
//   4. Momentum, maturity and breadth. Seven-day TVL change, years run with no
//      token recorded, and the number of chains each move the value inside
//      declared bounds, never past the comps curve's own scale.
//
// Validation is computed, not asserted: leave-one-out errors for the comps fit
// (through the hat matrix), a walk-forward split by listing date, and an
// ablation against a single median multiple and a category-median multiple.
// The board carries all three so a reader can see what the curve buys.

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

export interface Snapshot {
  as_of: string;
  source: string;
  floor_usd: number;
  protocols: SnapshotProtocol[];
  watchlist: string[];
}

export class SnapshotError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'SnapshotError';
  }
}

const DAY_MS = 86_400_000;
export const MODEL_VERSION = 'radar-comps-2';
/** Pre-token rows beyond the watchlist the board carries, best first. */
export const EARLY_ROWS = 200;
/** Live-token protocols the dashboard sets aside, by market cap. */
export const LIVE_ROWS = 24;

const RATIO_MIN = 0.03;
const RATIO_MAX = 30;
const CLIP_SIGMA = 2.25;
const CLIP_ROUNDS = 4;

export function ageDays(asOf: string, listedAt: string | null): number | null {
  if (listedAt === null) return null;
  const a = Date.parse(`${asOf}T00:00:00Z`);
  const b = Date.parse(`${listedAt}T00:00:00Z`);
  if (!Number.isFinite(a) || !Number.isFinite(b)) return null;
  return Math.max(0, Math.floor((a - b) / DAY_MS));
}

/** A protocol records a token when any token field is present. */
export function hasTokenRecord(p: SnapshotProtocol): boolean {
  return p.mcap_usd !== null || p.gecko_id !== null || p.symbol !== null;
}

export function isPreToken(p: SnapshotProtocol): boolean {
  return !hasTokenRecord(p);
}

const VERSIONED = /\s(V\d+(\.\d+)?|v\d+(\.\d+)?|\d+\.\d+)$/;
const WRAPPED_WORD = /\b(wrapped|staked|staking)\b/i;
const EXCHANGE_PREFIXES = ['Binance', 'Coinbase', 'Bybit', 'Kraken', 'Bitget', 'OKX', 'Bitfinex', 'Gemini'];
const PRODUCT_CATEGORIES = new Set(['Bridge', 'Canonical Bridge', 'Liquid Staking', 'Liquid Restaking', 'Restaked BTC', 'CEX']);

/** Why a pre-token protocol is not an early-radar candidate, or null when it is one. */
export function exclusionReason(p: SnapshotProtocol): string | null {
  if (p.category !== null && PRODUCT_CATEGORIES.has(p.category)) return `category ${p.category} is a wrapped, staked, bridged or exchange product`;
  if (WRAPPED_WORD.test(p.name)) return 'name marks it as a wrapped or staked product of another asset';
  if (VERSIONED.test(p.name)) return 'name ends in a version marker, so it reads as a pool of another protocol';
  if (EXCHANGE_PREFIXES.some((x) => p.name.startsWith(`${x} `) || p.name === x)) return 'name begins with an exchange, so it reads as that exchange\u2019s product';
  return null;
}

/* ------------------------------------------------------------------ */
/* Comps fit                                                           */
/* ------------------------------------------------------------------ */

interface CompPoint {
  protocol: SnapshotProtocol;
  x: number; // log TVL
  y: number; // log market cap
}

interface OlsFit {
  n: number;
  intercept: number;
  slope: number;
  r2: number;
  sigma: number;
  points: CompPoint[];
}

function ols(points: CompPoint[]): { intercept: number; slope: number; r2: number; sigma: number } {
  const n = points.length;
  const mx = points.reduce((s, p) => s + p.x, 0) / n;
  const my = points.reduce((s, p) => s + p.y, 0) / n;
  let sxx = 0;
  let sxy = 0;
  for (const p of points) {
    sxx += (p.x - mx) ** 2;
    sxy += (p.x - mx) * (p.y - my);
  }
  const slope = sxx > 0 ? sxy / sxx : 0;
  const intercept = my - slope * mx;
  let ssr = 0;
  let sst = 0;
  for (const p of points) {
    ssr += (p.y - (intercept + slope * p.x)) ** 2;
    sst += (p.y - my) ** 2;
  }
  return { intercept, slope, r2: sst > 0 ? 1 - ssr / sst : 0, sigma: Math.sqrt(ssr / Math.max(1, n - 2)) };
}

function fitComps(snapshot: Snapshot): OlsFit {
  const raw = snapshot.protocols.filter(
    (p) => p.mcap_usd !== null && p.mcap_usd > 0 && p.tvl_usd > 0 && p.gecko_id !== null && p.symbol !== null,
  );
  let points: CompPoint[] = raw
    .filter((p) => {
      const ratio = (p.mcap_usd as number) / p.tvl_usd;
      return ratio >= RATIO_MIN && ratio <= RATIO_MAX;
    })
    .map((p) => ({ protocol: p, x: Math.log(p.tvl_usd), y: Math.log(p.mcap_usd as number) }));
  let fit = ols(points);
  for (let round = 0; round < CLIP_ROUNDS; round++) {
    const kept = points.filter((p) => Math.abs(p.y - (fit.intercept + fit.slope * p.x)) <= CLIP_SIGMA * fit.sigma);
    if (kept.length === points.length || kept.length < 20) break;
    points = kept;
    fit = ols(points);
  }
  return { n: points.length, ...fit, points };
}

const round4 = (n: number): number => Math.round(n * 1e4) / 1e4;
const round3 = (n: number): number => Math.round(n * 1e3) / 1e3;

export interface Validation {
  comps_raw: number;
  comps_used: number;
  intercept: number;
  slope: number;
  r2: number;
  loo_rmse_log: number;
  loo_median_ape_pct: number;
  loo_r2_pred: number;
  walk_forward: { train_n: number; test_n: number; rmse_log: number; r2_pred: number };
  ablation_rmse_log: { comps_curve: number; median_multiple: number; category_multiple: number };
}

function validate(fit: OlsFit, snapshot: Snapshot): Validation {
  const { points } = fit;
  const n = points.length;
  const mx = points.reduce((s, p) => s + p.x, 0) / n;
  const sxx = points.reduce((s, p) => s + (p.x - mx) ** 2, 0);
  // Leave-one-out through the hat matrix: the deleted residual of point i is
  // e_i / (1 - h_i), so its out-of-sample prediction is y_i minus that.
  const looPred: number[] = [];
  const ape: number[] = [];
  let looSsr = 0;
  let looSst = 0;
  const my = points.reduce((s, p) => s + p.y, 0) / n;
  for (const p of points) {
    const h = 1 / n + ((p.x - mx) ** 2) / sxx;
    const e = p.y - (fit.intercept + fit.slope * p.x);
    const pred = p.y - e / Math.max(1e-6, 1 - h);
    looPred.push(pred);
    looSsr += (p.y - pred) ** 2;
    looSst += (p.y - my) ** 2;
    ape.push(Math.abs(Math.expm1(pred - p.y)) * 100);
  }
  ape.sort((a, b) => a - b);
  const looRmse = Math.sqrt(looSsr / n);

  // Ablation 1: one median market-cap/TVL multiple for every protocol.
  const ratios = points.map((p) => Math.exp(p.y - p.x)).sort((a, b) => a - b);
  const medianRatio = ratios[Math.floor(ratios.length / 2)] as number;
  let medSsr = 0;
  for (const p of points) medSsr += (p.y - (p.x + Math.log(medianRatio))) ** 2;

  // Ablation 2: a per-category median multiple, leave-one-out inside the
  // category and shrunk to the global median when a category is thin.
  const byCat = new Map<string, number[]>();
  for (const p of points) {
    const c = p.protocol.category ?? 'Uncategorized';
    if (!byCat.has(c)) byCat.set(c, []);
    (byCat.get(c) as number[]).push(Math.exp(p.y - p.x));
  }
  let catSsr = 0;
  for (const p of points) {
    const c = p.protocol.category ?? 'Uncategorized';
    const pool = (byCat.get(c) as number[]).slice();
    const at = pool.indexOf(Math.exp(p.y - p.x));
    if (at >= 0) pool.splice(at, 1);
    const base = pool.length > 0 ? pool.sort((a, b) => a - b)[Math.floor(pool.length / 2)] as number : medianRatio;
    const w = pool.length / (pool.length + 6);
    const ratio = Math.exp(w * Math.log(base) + (1 - w) * Math.log(medianRatio));
    catSsr += (p.y - (p.x + Math.log(ratio))) ** 2;
  }

  // Walk-forward: fit on the older 70% by listing date, score the newer 30%.
  const dated = points.filter((p) => p.protocol.listed_at !== null).sort((a, b) => (a.protocol.listed_at as string) < (b.protocol.listed_at as string) ? -1 : 1);
  const cut = Math.max(20, Math.floor(dated.length * 0.7));
  const train = dated.slice(0, cut);
  const test = dated.slice(cut);
  const tf = ols(train);
  let wfSsr = 0;
  let wfSst = 0;
  const tmy = test.reduce((s, p) => s + p.y, 0) / Math.max(1, test.length);
  for (const p of test) {
    wfSsr += (p.y - (tf.intercept + tf.slope * p.x)) ** 2;
    wfSst += (p.y - tmy) ** 2;
  }

  return {
    comps_raw: snapshot.protocols.filter((p) => p.mcap_usd !== null && p.mcap_usd > 0 && p.gecko_id !== null && p.symbol !== null).length,
    comps_used: n,
    intercept: round4(fit.intercept),
    slope: round4(fit.slope),
    r2: round4(fit.r2),
    loo_rmse_log: round4(looRmse),
    loo_median_ape_pct: round3(ape[Math.floor(ape.length / 2)] as number),
    loo_r2_pred: round4(1 - looSsr / looSst),
    walk_forward: {
      train_n: train.length,
      test_n: test.length,
      rmse_log: round4(Math.sqrt(wfSsr / Math.max(1, test.length))),
      r2_pred: round4(wfSst > 0 ? 1 - wfSsr / wfSst : 0),
    },
    ablation_rmse_log: {
      comps_curve: round4(looRmse),
      median_multiple: round4(Math.sqrt(medSsr / n)),
      category_multiple: round4(Math.sqrt(catSsr / n)),
    },
  };
}

/* ------------------------------------------------------------------ */
/* Factors                                                             */
/* ------------------------------------------------------------------ */

function categoryFactors(fit: OlsFit): Map<string, { factor: number; comps: number }> {
  const groups = new Map<string, number[]>();
  for (const p of fit.points) {
    const c = p.protocol.category ?? 'Uncategorized';
    if (!groups.has(c)) groups.set(c, []);
    (groups.get(c) as number[]).push(Math.exp(p.y - (fit.intercept + fit.slope * p.x)));
  }
  const out = new Map<string, { factor: number; comps: number }>();
  for (const [c, rs] of groups) {
    const sorted = rs.slice().sort((a, b) => a - b);
    const median = sorted[Math.floor(sorted.length / 2)] as number;
    const shrink = rs.length / (rs.length + 6);
    const factor = Math.min(1.9, Math.max(0.5, Math.exp(shrink * Math.log(median))));
    out.set(c, { factor: round4(factor), comps: rs.length });
  }
  return out;
}

function ageCohort(age: number | null): string {
  if (age === null) return 'unknown age';
  if (age < 365) return 'under 1y';
  if (age < 1095) return '1-3y';
  return 'over 3y';
}

function oddsModel(snapshot: Snapshot): { global: number; byCategory: Map<string, number>; byCohort: Map<string, number> } {
  const total = snapshot.protocols.length;
  const tokenised = snapshot.protocols.filter(hasTokenRecord).length;
  const global = tokenised / Math.max(1, total);
  const smooth = (tok: number, all: number): number => (tok + global * 12) / (all + 12);
  const byCategory = new Map<string, number>();
  const byCohort = new Map<string, number>();
  const catCount = new Map<string, { tok: number; all: number }>();
  const cohCount = new Map<string, { tok: number; all: number }>();
  for (const p of snapshot.protocols) {
    const c = p.category ?? 'Uncategorized';
    const k = ageCohort(ageDays(snapshot.as_of, p.listed_at));
    for (const [map, key] of [[catCount, c], [cohCount, k]] as const) {
      const e = map.get(key) ?? { tok: 0, all: 0 };
      e.all += 1;
      if (hasTokenRecord(p)) e.tok += 1;
      map.set(key, e);
    }
  }
  for (const [c, e] of catCount) byCategory.set(c, smooth(e.tok, e.all));
  for (const [c, e] of cohCount) byCohort.set(c, smooth(e.tok, e.all));
  return { global, byCategory, byCohort };
}

const clamp = (v: number, lo: number, hi: number): number => Math.min(hi, Math.max(lo, v));

/* ------------------------------------------------------------------ */
/* Farm plans                                                          */
/* ------------------------------------------------------------------ */

function chainGas(chain: string): number {
  const c = chain.toLowerCase();
  if (c.includes('ethereum')) return 12;
  if (c.includes('solana')) return 1;
  if (c.includes('base') || c.includes('arbitrum') || c.includes('optimism') || c.includes('zksync') || c.includes('linea')) return 2;
  if (c.includes('bnb') || c.includes('bsc')) return 3;
  if (c.includes('polygon') || c.includes('avalanche') || c.includes('fantom')) return 2;
  return 5;
}

function capitalFor(tvl: number): number {
  if (tvl >= 1_000_000_000) return 300;
  if (tvl >= 250_000_000) return 200;
  if (tvl >= 50_000_000) return 100;
  return 50;
}

function coreAction(p: SnapshotProtocol, capital: number, chain: string): string {
  const c = (p.category ?? '').toLowerCase();
  const n = p.name;
  if (c.includes('lend') || c.includes('cdp') || c.includes('collateral')) return `Supply $${capital} of USDC as collateral in ${n} on ${chain}, borrow no more than 25% against it for one day, then repay so the wallet shows both sides of the market`;
  if (c.includes('dex') || c.includes('derivative') || c.includes('perpetual')) return `Deposit $${capital} of USDC in ${n} on ${chain} and make three small swaps across two days, keeping each trade under $40 so fees stay the cost, not the position`;
  if (c.includes('curator') || c.includes('allocator') || c.includes('yield') || c.includes('vault')) return `Deposit $${capital} of USDC into an active ${n} vault on ${chain} and keep the vault shares in the same wallet for the full holding window`;
  if (c.includes('rwa')) return `Complete ${n}'s onboarding on ${chain} and subscribe $${capital} to its shortest-duration real-world-asset vault, keeping the position token in the wallet`;
  if (c.includes('staking') || c.includes('restak') || c.includes('staking pool')) return `Stake $${capital} of the base asset through ${n} on ${chain} and keep the staking receipt unstaked for the full holding window`;
  if (c.includes('bridge')) return `Bridge $${capital} of USDC to ${chain} through ${n}, then use the bridged funds in one destination app so the trip is a real transfer, not a round trip`;
  if (c.includes('stable') || c.includes('payment')) return `Mint or receive $${capital} of the stable asset through ${n} on ${chain} and make two small payments or transfers to a second wallet you control`;
  if (c.includes('insurance')) return `Buy $${capital} of cover from ${n} on ${chain} for the shortest term it sells and keep the policy active for the full holding window`;
  if (c.includes('chain')) return `Fund the wallet with $${capital} on ${n} and pay gas for five ordinary transactions across at least two native apps in its ecosystem`;
  return `Deposit $${capital} of USDC into ${n} on ${chain} through its main product flow and keep the position open for the full holding window`;
}

export interface FarmEconomics {
  capital_usd: number;
  cash_cost_usd: number;
  hold_days: number;
  breakeven_share_pct: number;
}

export function farmPlan(p: SnapshotProtocol, age: number | null, implied: number): { steps: string[]; economics: FarmEconomics } {
  const chain = p.chains.length > 0 ? (p.chains[0] as string) : 'its main chain';
  const gas = chainGas(chain);
  const capital = capitalFor(p.tvl_usd);
  const hold = age === null ? 40 : age < 365 ? 45 : age < 1095 ? 35 : 30;
  const weeks = Math.ceil(hold / 7);
  const cash = gas * 2 + gas * weeks + gas * 2;
  const share = (cash / Math.max(1, implied)) * 100;
  const shareText = share >= 0.01 ? share.toFixed(2) : share.toExponential(1);
  const steps = [
    `Open ${p.name}'s official app, confirm the ${chain} network and the contract addresses it publishes, and fund a fresh wallet with only the farm budget; never sign a claim from a search advert. Cost: $0 plus about $${gas} of gas to fund. Time: 10 minutes.`,
    `${coreAction(p, capital, chain)}. Cost: $${capital} of capital plus about $${gas * 2} of gas. Time: 20 minutes to set up.`,
    `Return on a second day and repeat the core action at half size, then leave the position untouched; two separated days of real use read very differently from one scripted burst. Cost: about $${gas} of gas. Time: 10 minutes.`,
    `Repeat one qualifying action every week for ${hold} days (${weeks} weekly touches), checking the position after each one and topping gas up only when the wallet runs low. Cost: about $${gas} of gas a week. Time: 10 minutes a week.`,
    `Once a week, open ${p.name}'s own points, rewards or governance page from inside its app and record the balance it shows in a farm log with the transaction hashes; if it shows nothing after three checks, treat the farm as speculative. Cost: nothing. Time: 5 minutes a week.`,
    `Review at day ${hold}: estimated cash spent is about $${cash} besides the $${capital} of working capital, which breaks even if this wallet's launch allocation is worth about ${shareText}% of the board's implied value for ${p.name}; unwind if no rewards record has appeared. Cost: about $${gas * 2} of gas to exit. Time: 15 minutes.`,
  ];
  return { steps, economics: { capital_usd: capital, cash_cost_usd: cash, hold_days: hold, breakeven_share_pct: Math.round(share * 1e6) / 1e6 } };
}

/* ------------------------------------------------------------------ */
/* Board                                                               */
/* ------------------------------------------------------------------ */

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
  token_status: 'records-no-token';
  watchlist: boolean;
  age_days: number | null;
  implied_value_usd: number;
  launch_odds: number;
  confidence: 'high' | 'medium' | 'low';
  model: {
    comps_base_usd: number;
    category_factor: number;
    category_comps: number;
    growth_factor: number;
    age_factor: number;
    odds_factor: number;
    breadth_factor: number;
  };
  farm: FarmEconomics;
  farm_steps: string[];
}

export interface Audit {
  protocols_total: number;
  token_records_set_aside: number;
  pre_token_total: number;
  excluded_products: number;
  exclusion_reasons: Record<string, number>;
  early_selected: number;
  pre_token_not_selected: number;
  note: string;
}

export interface RadarData {
  as_of: string;
  source: string;
  floor_usd: number;
  model_version: string;
  validation: Validation;
  audit: Audit;
  watchlist_size: number;
  board_size: number;
  early_size: number;
  live_size: number;
  rows: BoardRow[];
  live: Array<{ slug: string; name: string; category: string | null; chains: string[]; tvl_usd: number; mcap_usd: number | null; change_7d: number | null }>;
}

function score(p: SnapshotProtocol, snapshot: Snapshot, fit: OlsFit, catFactors: Map<string, { factor: number; comps: number }>, odds: ReturnType<typeof oddsModel>): Omit<BoardRow, 'rank' | 'farm' | 'farm_steps'> {
  const age = ageDays(snapshot.as_of, p.listed_at);
  const base = Math.exp(fit.intercept + fit.slope * Math.log(Math.max(1, p.tvl_usd)));
  const cat = catFactors.get(p.category ?? 'Uncategorized') ?? { factor: 1, comps: 0 };
  const growthFactor = round4(clamp(1 + (clamp(p.change_7d ?? 0, -45, 90) / 100) * 0.38, 0.78, 1.34));
  const ageFactor = round4(age === null ? 0.94 : 0.82 + 0.36 * (1 - Math.exp(-age / 900)));
  const catOdds = odds.byCategory.get(p.category ?? 'Uncategorized') ?? odds.global;
  const cohOdds = odds.byCohort.get(ageCohort(age)) ?? odds.global;
  const launchOdds = Math.sqrt(catOdds * cohOdds);
  const oddsFactor = round4(clamp(Math.pow(launchOdds / odds.global, 0.3), 0.62, 1.28));
  const breadthFactor = round4(1 + Math.min(p.chains.length, 8) * 0.012);
  const implied = Math.max(1000, Math.round(base * cat.factor * growthFactor * ageFactor * oddsFactor * breadthFactor));
  const confidence: BoardRow['confidence'] = cat.comps >= 4 && age !== null && p.change_7d !== null ? 'high' : cat.comps >= 2 || (age !== null && p.change_7d !== null) ? 'medium' : 'low';
  return {
    slug: p.slug,
    name: p.name,
    category: p.category,
    chains: p.chains,
    tvl_usd: p.tvl_usd,
    change_7d: p.change_7d,
    mcap_usd: p.mcap_usd,
    listed_at: p.listed_at,
    gecko_id: p.gecko_id,
    symbol: p.symbol,
    token_status: 'records-no-token',
    watchlist: snapshot.watchlist.includes(p.slug),
    age_days: age,
    implied_value_usd: implied,
    launch_odds: round3(launchOdds),
    confidence,
    model: {
      comps_base_usd: Math.round(base),
      category_factor: cat.factor,
      category_comps: cat.comps,
      growth_factor: growthFactor,
      age_factor: ageFactor,
      odds_factor: oddsFactor,
      breadth_factor: breadthFactor,
    },
  };
}

export function buildRadar(snapshot: Snapshot): { board: BoardRow[]; radar: RadarData } {
  const fit = fitComps(snapshot);
  const validation = validate(fit, snapshot);
  const catFactors = categoryFactors(fit);
  const odds = oddsModel(snapshot);
  const index = new Map(snapshot.protocols.map((p) => [p.slug, p]));

  const reasons = new Map<string, number>();
  let excluded = 0;
  const candidates: SnapshotProtocol[] = [];
  for (const p of snapshot.protocols) {
    if (!isPreToken(p)) continue;
    const reason = exclusionReason(p);
    if (reason !== null && !snapshot.watchlist.includes(p.slug)) {
      excluded += 1;
      reasons.set(reason, (reasons.get(reason) ?? 0) + 1);
      continue;
    }
    candidates.push(p);
  }
  const scored = candidates.map((p) => score(p, snapshot, fit, catFactors, odds));
  scored.sort((a, b) => b.implied_value_usd - a.implied_value_usd || b.tvl_usd - a.tvl_usd || (a.slug < b.slug ? -1 : 1));
  const watchScored = scored.filter((r) => r.watchlist);
  const earlyScored = scored.filter((r) => !r.watchlist).slice(0, EARLY_ROWS);
  const chosen = [...watchScored, ...earlyScored].sort((a, b) => b.implied_value_usd - a.implied_value_usd || b.tvl_usd - a.tvl_usd || (a.slug < b.slug ? -1 : 1));
  // Ranks must carry non-rising values; make them strictly decreasing so no
  // two rows argue about which of them the rank means.
  for (let i = 1; i < chosen.length; i++) {
    if ((chosen[i] as (typeof chosen)[number]).implied_value_usd >= (chosen[i - 1] as (typeof chosen)[number]).implied_value_usd) {
      (chosen[i] as { implied_value_usd: number }).implied_value_usd = Math.max(1000, (chosen[i - 1] as (typeof chosen)[number]).implied_value_usd - 1);
    }
  }
  const board: BoardRow[] = chosen.map((r, i) => {
    const p = index.get(r.slug) as SnapshotProtocol;
    const plan = farmPlan(p, r.age_days, r.implied_value_usd);
    return { ...r, rank: i + 1, farm: plan.economics, farm_steps: plan.steps };
  });

  const live = snapshot.protocols
    .filter(hasTokenRecord)
    .sort((a, b) => (b.mcap_usd ?? 0) - (a.mcap_usd ?? 0) || b.tvl_usd - a.tvl_usd)
    .slice(0, LIVE_ROWS)
    .map((p) => ({ slug: p.slug, name: p.name, category: p.category, chains: p.chains, tvl_usd: p.tvl_usd, mcap_usd: p.mcap_usd, change_7d: p.change_7d }));

  const audit: Audit = {
    protocols_total: snapshot.protocols.length,
    token_records_set_aside: snapshot.protocols.filter(hasTokenRecord).length,
    pre_token_total: snapshot.protocols.filter(isPreToken).length,
    excluded_products: excluded,
    exclusion_reasons: Object.fromEntries([...reasons.entries()].sort((a, b) => b[1] - a[1])),
    early_selected: earlyScored.length,
    pre_token_not_selected: candidates.length - chosen.length,
    note: 'Every protocol in the snapshot is accounted for: token records are set aside, wrapped/staked/versioned/exchange products are excluded with reasons, and the remaining pre-token protocols are ranked or fall below the board cut.',
  };

  const radar: RadarData = {
    as_of: snapshot.as_of,
    source: snapshot.source,
    floor_usd: snapshot.floor_usd,
    model_version: MODEL_VERSION,
    validation,
    audit,
    watchlist_size: snapshot.watchlist.length,
    board_size: board.length,
    early_size: earlyScored.length,
    live_size: live.length,
    rows: board,
    live,
  };
  return { board, radar };
}

export function boardIssue(board: BoardRow[], snapshot: Snapshot): string | null {
  if (board.length < 100 || board.length > 4000) return `board holds ${board.length} rows, outside 100..4000`;
  const slugs = new Set<string>();
  for (const r of board) {
    if (slugs.has(r.slug)) return `duplicate slug ${r.slug}`;
    slugs.add(r.slug);
    if (!snapshot.protocols.some((p) => p.slug === r.slug)) return `invented slug ${r.slug}`;
    if (r.farm_steps.length < 3 || r.farm_steps.length > 12) return `${r.slug} has ${r.farm_steps.length} farm steps`;
    for (const s of r.farm_steps) if (s.trim().length < 20 || s.trim().length > 600) return `${r.slug} has a farm step of ${s.trim().length} characters`;
    if (!Number.isSafeInteger(r.implied_value_usd) || r.implied_value_usd <= 0) return `${r.slug} has implied value ${r.implied_value_usd}`;
  }
  const missing = snapshot.watchlist.filter((s) => !slugs.has(s));
  if (missing.length > 0) return `board misses watchlist slugs: ${missing.slice(0, 5).join(', ')}`;
  const ranks = board.map((r) => r.rank).sort((a, b) => a - b);
  for (let i = 0; i < ranks.length; i++) if (ranks[i] !== i + 1) return `rank ${i + 1} is ${ranks[i]}`;
  const byRank = board.slice().sort((a, b) => a.rank - b.rank);
  for (let i = 1; i < byRank.length; i++) if ((byRank[i] as BoardRow).implied_value_usd > (byRank[i - 1] as BoardRow).implied_value_usd) return `rank ${i + 1} outvalues rank ${i}`;
  if (board.length >= 2 && board.every((r) => r.implied_value_usd === (board[0] as BoardRow).implied_value_usd)) return 'all rows share one implied value';
  return null;
}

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
    if (typeof v !== 'object' || v === null || Array.isArray(v)) throw new SnapshotError(`protocol ${i} is not an object`);
    const p = v as Record<string, unknown>;
    if (typeof p.slug !== 'string' || typeof p.name !== 'string' || typeof p.tvl_usd !== 'number' || !Number.isFinite(p.tvl_usd)) {
      throw new SnapshotError(`protocol ${i} lacks a slug, a name or a TVL`);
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
  return { as_of: o.as_of, source: o.source, floor_usd: o.floor_usd, protocols, watchlist: o.watchlist as string[] };
}

export function dataScript(radar: RadarData): string {
  return `window.RADAR=${JSON.stringify(radar)};\n`;
}
