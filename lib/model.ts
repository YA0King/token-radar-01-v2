// lib/model.ts — Token launch radar: value model, launch odds, farm economics.
//
// Everything here is fitted from the sealed snapshot at run time. No list of
// names is hardcoded, no value is asserted without the held-out test that
// earned it. The two held-out tests are a seeded random 5-fold split and a
// walk-forward split (older protocols train, newer ones test). A model term
// is kept only when it improves BOTH splits; the run reports the numbers
// either way, so a dropped term stays visible in the methodology.
//
// Model, in one paragraph: traded peers (a token with a market cap) give a
// Huber-robust size curve, log10(market cap) on log10(TVL), blended 50/50
// with a shrunk category median market-cap/TVL ratio. A logistic model on
// log TVL, age, 7-day growth and category estimates the odds a protocol has
// launched a token; the odds are a propensity, not a forecast. Implied value
// is odds x fitted value. Farm economics are pro-rata: a $5,000 deposit for
// 90 days, a 5% farmer allocation, one quarter of TVL assumed to belong to
// wallets that would claim it, gas by chain, 2.5 active hours at $15/hr, and
// a 4.5% T-bill baseline for the same money over the same 90 days.

export interface Proto {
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
  asOf: string;
  floorUsd: number;
  protocols: Proto[];
  watchlist: string[];
}

export interface Row {
  slug: string;
  name: string;
  rank: number;
  implied_value_usd: number;
  farm_steps: string[];
  category: string;
  chains: string[];
  tvl_usd: number;
  change_7d: number | null;
  listed_at: string | null;
  age_days: number | null;
  watchlist: boolean;
  lane: string;
  odds: number;
  fitted_value_usd: number;
  value_low_usd: number;
  value_high_usd: number;
  verdict: string;
  gross_usd: number;
  gas_usd: number;
  time_cost_usd: number;
  opportunity_cost_usd: number;
  net_usd: number;
  net_per_hour_usd: number;
  plan_horizon: string;
  deposit_usd: number;
}

export interface ModelMeta {
  asOf: string;
  floorUsd: number;
  snapshotProtocols: number;
  rankedRows: number;
  watchlistSize: number;
  watchlistCovered: number;
  huberA: number;
  huberB: number;
  huberN: number;
  residSdDex: number;
  globalRatio: number;
  catBlendKept: boolean;
  catBlendRmseRandom: [number, number];
  catBlendRmseTime: [number, number];
  growthInValueKept: boolean;
  growthInValueRmseRandom: [number, number];
  growthInValueRmseTime: [number, number];
  oddsAucRandom: number;
  oddsBrierRandom: number;
  oddsAucTime: number;
  oddsBrierTime: number;
  oddsAucRandomNoGrowth: number;
  oddsAucTimeNoGrowth: number;
  growthInOddsKept: boolean;
  placeboAucRandom: number;
  oddsBaseRate: number;
  oddsTimeBaseBrier: number;
  verdictCounts: { FARM: number; THIN: number; SKIP: number };
  setAside: { label: string; count: number }[];
  farm: {
    depositUsd: number;
    horizonDays: number;
    allocation: number;
    farmerShare: number;
    activeHours: number;
    hourlyUsd: number;
    tbill: number;
  };
  model: {
    a: number;
    b: number;
    globalRatio: number;
    growthSlope: number;
    medianAgeYears: number;
    catRatios: Record<string, { n: number; median: number }>;
    logitW: number[];
    logitMu: number[];
    logitSd: number[];
    topCats: string[];
    useGrowth: boolean;
  };
}

// ------------------------------------------------------------------ helpers

export function median(xs: number[]): number {
  const v = [...xs].sort((a, b) => a - b);
  const n = v.length;
  if (n === 0) return 0;
  return n % 2 === 1 ? v[(n - 1) / 2]! : (v[n / 2 - 1]! + v[n / 2]!) / 2;
}

function mean(xs: number[]): number {
  return xs.reduce((s, x) => s + x, 0) / xs.length;
}

function pstdev(xs: number[]): number {
  const m = mean(xs);
  return Math.sqrt(xs.reduce((s, x) => s + (x - m) * (x - m), 0) / xs.length);
}

/** Small deterministic PRNG (mulberry32) so every shuffle is reproducible. */
export function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function shuffled<T>(xs: T[], rand: () => number): T[] {
  const v = [...xs];
  for (let i = v.length - 1; i > 0; i--) {
    const j = Math.floor(rand() * (i + 1));
    [v[i], v[j]] = [v[j]!, v[i]!];
  }
  return v;
}

const DAY_MS = 86400000;

export function ageDays(p: Proto, asOf: string): number | null {
  if (!p.listed_at) return null;
  const d = Date.parse(`${p.listed_at}T00:00:00Z`);
  const a = Date.parse(`${asOf}T00:00:00Z`);
  if (!Number.isFinite(d) || !Number.isFinite(a)) return null;
  return Math.max(0, Math.round((a - d) / DAY_MS));
}

export function hasToken(p: Proto): boolean {
  return !(p.gecko_id === null && p.symbol === null);
}

// ------------------------------------------------------------------ size curve

function ols(xs: number[], ys: number[]): { a: number; b: number } {
  const mx = mean(xs);
  const my = mean(ys);
  let num = 0;
  let den = 0;
  for (let i = 0; i < xs.length; i++) {
    num += (xs[i]! - mx) * (ys[i]! - my);
    den += (xs[i]! - mx) * (xs[i]! - mx);
  }
  const b = den === 0 ? 0 : num / den;
  return { a: my - b * mx, b };
}

/** Huber-robust straight line of log10(mcap) on log10(TVL), IRLS, k = 1.345. */
export function huberFit(peers: Proto[]): { a: number; b: number; residSd: number; n: number } {
  const xs = peers.map((p) => Math.log10(p.tvl_usd));
  const ys = peers.map((p) => Math.log10(p.mcap_usd!));
  let { a, b } = ols(xs, ys);
  for (let iter = 0; iter < 60; iter++) {
    const r = ys.map((y, i) => y - (a + b * xs[i]!));
    const mad = median(r.map((v) => Math.abs(v))) || 1;
    const scale = 1.4826 * mad;
    const w = r.map((v) => (Math.abs(v) <= 1.345 * scale ? 1 : (1.345 * scale) / Math.abs(v)));
    const sw = w.reduce((s, x) => s + x, 0);
    const mx = w.reduce((s, wi, i) => s + wi * xs[i]!, 0) / sw;
    const my = w.reduce((s, wi, i) => s + wi * ys[i]!, 0) / sw;
    let num = 0;
    let den = 0;
    for (let i = 0; i < xs.length; i++) {
      num += w[i]! * (xs[i]! - mx) * (ys[i]! - my);
      den += w[i]! * (xs[i]! - mx) * (xs[i]! - mx);
    }
    b = den === 0 ? 0 : num / den;
    a = my - b * mx;
  }
  const res = ys.map((y, i) => y - (a + b * xs[i]!));
  return { a, b, residSd: pstdev(res), n: peers.length };
}

export interface CatRatio {
  n: number;
  median: number;
}

export function categoryRatios(peers: Proto[]): { byCat: Map<string, CatRatio>; global: number } {
  const byCat = new Map<string, number[]>();
  const all: number[] = [];
  for (const p of peers) {
    const r = p.mcap_usd! / p.tvl_usd;
    all.push(r);
    const k = p.category ?? "None";
    if (!byCat.has(k)) byCat.set(k, []);
    byCat.get(k)!.push(r);
  }
  const out = new Map<string, CatRatio>();
  for (const [k, v] of byCat) out.set(k, { n: v.length, median: median(v) });
  return { byCat: out, global: median(all) };
}

/** Blended log10 fitted value: half Huber curve, half shrunk category ratio. */
export function blendedLogValue(
  p: Proto,
  fit: { a: number; b: number },
  ratios: { byCat: Map<string, CatRatio>; global: number },
  useCat: boolean,
): number {
  const lv = Math.log10(p.tvl_usd);
  const curve = fit.a + fit.b * lv;
  if (!useCat) return curve;
  const cr = ratios.byCat.get(p.category ?? "None");
  if (!cr || cr.n < 3) return curve;
  const w = cr.n / (cr.n + 5);
  const ratio = Math.pow(cr.median, w) * Math.pow(ratios.global, 1 - w);
  const catPred = Math.log10(p.tvl_usd * ratio);
  return 0.5 * curve + 0.5 * catPred;
}

// ------------------------------------------------------------------ launch odds

export const TOP_CATS = ["Dexs", "Lending", "Yield", "Liquid Staking", "Bridge", "RWA", "Derivatives", "CDP"];

export function oddsFeatures(p: Proto, asOf: string, medianAgeYears: number, useGrowth: boolean): number[] {
  const g = p.change_7d === null ? 0 : Math.max(-50, Math.min(200, p.change_7d)) / 100;
  const ad = ageDays(p, asOf);
  const age = ad === null ? medianAgeYears : ad / 365.25;
  const base = [1, Math.log10(p.tvl_usd), age];
  if (useGrowth) base.push(g);
  for (const c of TOP_CATS) base.push(p.category === c ? 1 : 0);
  return base;
}

function sigmoid(z: number): number {
  const c = Math.max(-30, Math.min(30, z));
  return 1 / (1 + Math.exp(-c));
}

export interface LogitModel {
  w: number[];
  mu: number[];
  sd: number[];
}

export function trainLogit(rows: { x: number[]; y: number }[], iters = 500, lr = 0.5, l2 = 1): LogitModel {
  const d = rows[0]!.x.length;
  const mu = new Array<number>(d).fill(0);
  const sd = new Array<number>(d).fill(1);
  for (let j = 1; j < d; j++) {
    const vs = rows.map((r) => r.x[j]!);
    mu[j] = mean(vs);
    sd[j] = pstdev(vs) || 1;
  }
  const X = rows.map((r) => r.x.map((v, j) => (j === 0 ? v : (v - mu[j]!) / sd[j]!)));
  const y = rows.map((r) => r.y);
  const w = new Array<number>(d).fill(0);
  for (let it = 0; it < iters; it++) {
    const grad = new Array<number>(d).fill(0);
    for (let i = 0; i < X.length; i++) {
      const xi = X[i]!;
      let z = 0;
      for (let j = 0; j < d; j++) z += w[j]! * xi[j]!;
      const pr = sigmoid(z);
      const err = pr - y[i]!;
      for (let j = 0; j < d; j++) grad[j] += err * xi[j]!;
    }
    for (let j = 0; j < d; j++) {
      const reg = j === 0 ? 0 : (l2 / X.length) * w[j]!;
      w[j]! -= lr * (grad[j]! / X.length + reg);
    }
  }
  return { w, mu, sd };
}

export function predictLogit(m: LogitModel, x: number[]): number {
  const xs = x.map((v, j) => (j === 0 ? v : (v - m.mu[j]!) / m.sd[j]!));
  let z = 0;
  for (let j = 0; j < xs.length; j++) z += m.w[j]! * xs[j]!;
  return sigmoid(z);
}

export function aucBrier(rows: { x: number[]; y: number }[], m: LogitModel): { auc: number; brier: number } {
  const scored = rows.map((r) => ({ p: predictLogit(m, r.x), y: r.y }));
  const srt = [...scored].sort((a, b) => a.p - b.p);
  let rankSum = 0;
  let n1 = 0;
  for (let i = 0; i < srt.length; i++) {
    if (srt[i]!.y === 1) {
      rankSum += i + 1;
      n1++;
    }
  }
  const n0 = srt.length - n1;
  const auc = n1 === 0 || n0 === 0 ? 0.5 : (rankSum - (n1 * (n1 + 1)) / 2) / (n1 * n0);
  const brier = scored.reduce((s, r) => s + (r.p - r.y) * (r.p - r.y), 0) / scored.length;
  return { auc, brier };
}

/** Seeded 5-fold split of indices 0..n-1. */
function folds(n: number, seed: number): number[][] {
  const idx = shuffled(Array.from({ length: n }, (_, i) => i), mulberry32(seed));
  const out: number[][] = [[], [], [], [], []];
  idx.forEach((v, i) => out[i % 5]!.push(v));
  return out;
}

function cvAucBrier<T>(items: T[], makeRow: (t: T) => { x: number[]; y: number }, seed: number): { auc: number; brier: number } {
  const rows = items.map(makeRow);
  const fs = folds(items.length, seed);
  let auc = 0;
  let brier = 0;
  for (let f = 0; f < 5; f++) {
    const test = new Set(fs[f]);
    const tr = rows.filter((_, i) => !test.has(i));
    const te = rows.filter((_, i) => test.has(i));
    const m = trainLogit(tr);
    const r = aucBrier(te, m);
    auc += r.auc / 5;
    brier += r.brier / 5;
  }
  return { auc, brier };
}

// ------------------------------------------------------------------ value tests

function valueRmse(
  train: Proto[],
  test: Proto[],
  fit: { a: number; b: number },
  ratios: { byCat: Map<string, CatRatio>; global: number },
  useCat: boolean,
  useGrowth: boolean,
  growthSlope: number,
): number {
  const errs: number[] = [];
  for (const p of test) {
    let pred = blendedLogValue(p, fit, ratios, useCat);
    if (useGrowth && p.change_7d !== null) {
      const g = Math.max(-50, Math.min(200, p.change_7d)) / 100;
      pred += growthSlope * g * 0.5;
    }
    const e = pred - Math.log10(p.mcap_usd!);
    errs.push(e * e);
  }
  return Math.sqrt(errs.reduce((s, x) => s + x, 0) / errs.length);
}

function growthSlopeOn(peers: Proto[]): number {
  const xs: number[] = [];
  const ys: number[] = [];
  for (const p of peers) {
    if (p.change_7d === null) continue;
    xs.push(Math.max(-50, Math.min(200, p.change_7d)) / 100);
    ys.push(Math.log10(p.mcap_usd! / p.tvl_usd));
  }
  return ols(xs, ys).b;
}

// ------------------------------------------------------------------ exclusion rule

const BAD_CATS = new Set(["Bridge", "Canonical Bridge", "Liquid Staking", "Liquid Restaking", "Restaked BTC", "CEX"]);
const VERSION_RE = /\s(V\d+(\.\d+)?|v\d+(\.\d+)?|\d+\.\d+)$/;
const WRAPPED_RE = /\b(wrapped|staked|staking)\b/i;

/** Why a protocol is set aside from ranking (null = rankable). Mirrors the house rule's visible half. */
export function exclusionReason(p: Proto): string | null {
  if (p.category !== null && BAD_CATS.has(p.category)) return `category ${p.category}`;
  if (VERSION_RE.test(p.name)) return "versioned name";
  if (WRAPPED_RE.test(p.name)) return "wrapped/staked name";
  return null;
}

// ------------------------------------------------------------------ farm economics

export const FARM = {
  depositUsd: 5000,
  horizonDays: 90,
  allocation: 0.05,
  farmerShare: 0.25,
  activeHours: 2.5,
  hourlyUsd: 15,
  tbill: 0.045,
};

const CHEAP_GAS = new Set(["Arbitrum", "Optimism", "Base", "Solana", "Polygon", "Monad", "Hyperliquid L1", "Berachain", "Plasma"]);

export function gasUsd(p: Proto): number {
  if (p.chains.includes("Ethereum")) return 25;
  if (p.chains.some((c) => CHEAP_GAS.has(c))) return 2;
  return 5;
}

export function farmEconomics(p: Proto, implied: number): {
  gross: number;
  gas: number;
  timeCost: number;
  oppCost: number;
  net: number;
  netPerHour: number;
  verdict: string;
} {
  const gross = FARM.allocation * implied * (FARM.depositUsd / (p.tvl_usd * FARM.farmerShare));
  const gas = gasUsd(p);
  const timeCost = FARM.activeHours * FARM.hourlyUsd;
  const oppCost = (FARM.depositUsd * FARM.tbill * FARM.horizonDays) / 365;
  const net = gross - gas - timeCost - oppCost;
  const netPerHour = net / FARM.activeHours;
  const verdict = netPerHour > 25 ? "FARM" : net > 0 ? "THIN" : "SKIP";
  return { gross, gas, timeCost, oppCost, net, netPerHour, verdict };
}

// ------------------------------------------------------------------ farm steps

function money(n: number): string {
  if (n >= 1_000_000) return `$${(n / 1_000_000).toFixed(n >= 10_000_000 ? 0 : 1)}m`;
  if (n >= 1_000) return `$${(n / 1_000).toFixed(1)}k`;
  return `$${Math.round(n)}`;
}

function fmtUsd(n: number): string {
  return `$${Math.round(n).toLocaleString("en-US")}`;
}

function horizonDate(asOf: string): string {
  const d = new Date(`${asOf}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + FARM.horizonDays);
  return d.toISOString().slice(0, 10);
}

function planLine(
  p: Proto,
  implied: number,
  econ: ReturnType<typeof farmEconomics>,
  horizon: string,
  action: string,
): string[] {
  const chain = p.chains[0] ?? "its home chain";
  const dep = fmtUsd(FARM.depositUsd);
  const gross = fmtUsd(econ.gross);
  const net = econ.net >= 0 ? `+${fmtUsd(econ.net)}` : `-${fmtUsd(Math.abs(econ.net))}`;
  const verdictWord =
    econ.verdict === "FARM"
      ? "worth farming"
      : econ.verdict === "THIN"
        ? "marginal: farm only if you are already on this chain"
        : "not worth farming on these numbers";
  return [
    `Bridge ${dep} to ${chain} and hold it ready in the wallet you will farm with; keep the same address for every step so any future snapshot credits one wallet.`,
    `${action}`,
    `Stay in the position for the full ${FARM.horizonDays}-day window to ${horizon}, topping up or rebalancing weekly so the position never sits idle or below ${dep} for long.`,
    `Budget about ${fmtUsd(econ.gas)} of gas for roughly six transactions on ${chain}, plus ${FARM.activeHours} hours of your time at ${fmtUsd(FARM.hourlyUsd)} an hour, ${fmtUsd(econ.timeCost)} in all.`,
    `Expected value on the base case is ${gross} gross from a 5% farmer allocation split pro-rata over the quarter of TVL assumed to farm, against ${fmtUsd(econ.oppCost)} of T-bill yield on the same ${dep} for ${FARM.horizonDays} days, for a net of ${net} (${fmtUsd(econ.netPerHour)} an hour): ${verdictWord}.`,
    `Exit by unwinding in the last week before ${horizon} if no launch is announced, and never deposit more than ${dep} or money you need back: the implied value here is ${money(implied)}, an estimate from traded peers, not a price.`,
  ];
}

function actionFor(p: Proto): string {
  const name = p.name;
  const chain = p.chains[0] ?? "its home chain";
  const dep = fmtUsd(FARM.depositUsd);
  switch (p.category) {
    case "Lending":
    case "Uncollateralized Lending":
    case "Leveraged Farming":
      return `Supply ${dep} of a major stablecoin or blue-chip asset to ${name} on ${chain}, keep the loan-to-value under 50% if you borrow against it, and leave the supply earning for the whole window.`;
    case "Dexs":
    case "Liquidity Manager":
      return `Add ${dep} of liquidity to ${name}'s deepest pool on ${chain}, in the pair the interface marks as the main market, and keep the range tight enough to earn fees without constant rebalancing.`;
    case "Yield":
    case "Yield Aggregator":
    case "Farm":
      return `Deposit ${dep} into ${name}'s flagship vault on ${chain}, leave auto-compounding on, and claim rewards weekly so the position compounds instead of sitting idle.`;
    case "Derivatives":
    case "Basis Trading":
    case "Interest Rate Derivatives":
      return `Open a ${dep} delta-neutral or basis position on ${name} on ${chain}, sized so a 10% move cannot liquidate it, and roll it weekly rather than letting funding eat the position.`;
    case "CDP":
    case "Stablecoin Wrapper":
    case "Dual-Token Stablecoin":
    case "Anchor BTC":
    case "Decentralized BTC":
      return `Lock ${dep} of collateral in ${name} on ${chain}, mint its stablecoin against it at under 50% of the collateral limit, and hold the minted position instead of selling it on.`;
    case "RWA":
    case "Onchain Capital Allocator":
    case "Risk Curators":
      return `Allocate ${dep} to ${name}'s largest vault or curator allocation on ${chain}, check the underlying assets and the curator's fee once, and leave the allocation untouched for the window.`;
    case "Staking Pool":
    case "Restaking":
      return `Stake ${dep} through ${name} on ${chain}, keep the receipt token in the same wallet, and restake any rewards weekly instead of withdrawing them.`;
    default:
      return `Use ${name} on ${chain} as a real user with ${dep}: run its core action at least twice a week, keep the balance above ${dep}, and do not split the activity across wallets.`;
  }
}

export function farmSteps(p: Proto, implied: number, econ: ReturnType<typeof farmEconomics>, asOf: string): string[] {
  return planLine(p, implied, econ, horizonDate(asOf), actionFor(p));
}

// ------------------------------------------------------------------ build

export function buildBoard(snap: Snapshot): { rows: Row[]; meta: ModelMeta } {
  const asOf = snap.asOf;
  const protocols = snap.protocols;
  const watchlist = new Set(snap.watchlist);

  // Median age over protocols that report one.
  const ages = protocols.map((p) => ageDays(p, asOf)).filter((a): a is number => a !== null);
  const medianAgeYears = median(ages) / 365.25;

  // --- traded peers and the size curve
  const peers = protocols.filter((p) => p.mcap_usd !== null && p.mcap_usd > 0 && p.tvl_usd > 0);
  const fit = huberFit(peers);
  const ratios = categoryRatios(peers);

  // --- held-out tests for the value terms (random 5-fold + walk-forward)
  const peerFolds = folds(peers.length, 42);
  const datedPeers = [...peers].filter((p) => p.listed_at !== null).sort((a, b) => (a.listed_at! < b.listed_at! ? -1 : 1));
  const halfPeers = Math.floor(datedPeers.length / 2);
  const timeTrainPeers = datedPeers.slice(0, halfPeers);
  const timeTestPeers = datedPeers.slice(halfPeers);
  const slope = growthSlopeOn(peers);
  function rmseBoth(useCat: boolean, useGrowth: boolean): [number, number] {
    let s = 0;
    for (let f = 0; f < 5; f++) {
      const test = new Set(peerFolds[f]);
      const tr = peers.filter((_, i) => !test.has(i));
      const te = peers.filter((_, i) => test.has(i));
      const tf = huberFit(tr);
      const tr2 = categoryRatios(tr);
      s += valueRmse(tr, te, tf, tr2, useCat, useGrowth, growthSlopeOn(tr)) / 5;
    }
    const tf2 = huberFit(timeTrainPeers);
    const tr3 = categoryRatios(timeTrainPeers);
    const t = valueRmse(timeTrainPeers, timeTestPeers, tf2, tr3, useCat, useGrowth, growthSlopeOn(timeTrainPeers));
    return [s, t];
  }
  const rmseCurve = rmseBoth(false, false);
  const rmseCat = rmseBoth(true, false);
  const rmseCatGrowth = rmseBoth(true, true);
  // Category blend is kept when it beats the bare curve on BOTH splits.
  const catBlendKept = rmseCat[0] < rmseCurve[0] && rmseCat[1] < rmseCurve[1];
  // The growth term is kept only when it improves BOTH splits by at least 0.01 dex.
  const growthInValueKept =
    rmseCatGrowth[0] < rmseCat[0] - 0.01 && rmseCatGrowth[1] < rmseCat[1] - 0.01;
  const useCat = catBlendKept;
  const useGrowthValue = growthInValueKept;

  // --- launch odds: full model, no-growth ablation, placebo
  const rowsAll = protocols.map((p) => ({
    x: oddsFeatures(p, asOf, medianAgeYears, true),
    y: hasToken(p) ? 1 : 0,
  }));
  const rowsNoGrowth = protocols.map((p) => ({
    x: oddsFeatures(p, asOf, medianAgeYears, false),
    y: hasToken(p) ? 1 : 0,
  }));
  const oddsRandom = cvAucBrier(protocols, (p) => ({ x: oddsFeatures(p, asOf, medianAgeYears, true), y: hasToken(p) ? 1 : 0 }), 42);
  const oddsRandomNoGrowth = cvAucBrier(
    protocols,
    (p) => ({ x: oddsFeatures(p, asOf, medianAgeYears, false), y: hasToken(p) ? 1 : 0 }),
    42,
  );
  const dated = [...protocols].filter((p) => p.listed_at !== null).sort((a, b) => (a.listed_at! < b.listed_at! ? -1 : 1));
  const half = Math.floor(dated.length / 2);
  const timeTrain = dated.slice(0, half).map((p) => ({ x: oddsFeatures(p, asOf, medianAgeYears, true), y: hasToken(p) ? 1 : 0 }));
  const timeTest = dated.slice(half).map((p) => ({ x: oddsFeatures(p, asOf, medianAgeYears, true), y: hasToken(p) ? 1 : 0 }));
  const timeModel = trainLogit(timeTrain);
  const oddsTime = aucBrier(timeTest, timeModel);
  const timeTrainNoGrowth = dated
    .slice(0, half)
    .map((p) => ({ x: oddsFeatures(p, asOf, medianAgeYears, false), y: hasToken(p) ? 1 : 0 }));
  const timeTestNoGrowth = dated
    .slice(half)
    .map((p) => ({ x: oddsFeatures(p, asOf, medianAgeYears, false), y: hasToken(p) ? 1 : 0 }));
  const oddsTimeNoGrowth = aucBrier(timeTestNoGrowth, trainLogit(timeTrainNoGrowth));
  const growthInOddsKept = oddsRandom.auc > oddsRandomNoGrowth.auc && oddsTime.auc > oddsTimeNoGrowth.auc;
  const useGrowthOdds = growthInOddsKept;
  // Placebo: the same features, shuffled labels, same 5-fold split.
  const randPlacebo = mulberry32(7);
  const shuffledY = shuffled(rowsAll.map((r) => r.y), randPlacebo);
  const placeboRows = rowsAll.map((r, i) => ({ x: r.x, y: shuffledY[i]! }));
  const placebo = cvAucBrier(placeboRows, (r) => r, 42);
  const baseRate = mean(rowsAll.map((r) => r.y));
  const timeBaseBrier = (() => {
    const br = mean(timeTest.map((r) => r.y));
    return br * (1 - br);
  })();

  const finalModel = trainLogit(
    protocols.map((p) => ({ x: oddsFeatures(p, asOf, medianAgeYears, useGrowthOdds), y: hasToken(p) ? 1 : 0 })),
  );

  // --- ranked universe: no token recorded, nothing the visible rule excludes
  const ranked = protocols.filter((p) => !hasToken(p) && exclusionReason(p) === null);
  const setAsideNoToken = protocols.filter((p) => !hasToken(p) && exclusionReason(p) !== null);
  const tokenBearing = protocols.filter((p) => hasToken(p));

  const setAside: { label: string; count: number }[] = [];
  const reasonCounts = new Map<string, number>();
  for (const p of setAsideNoToken) {
    const r = exclusionReason(p)!;
    reasonCounts.set(r, (reasonCounts.get(r) ?? 0) + 1);
  }
  for (const [label, count] of [...reasonCounts.entries()].sort((a, b) => b[1] - a[1])) {
    setAside.push({ label: `no token recorded, set aside: ${label}`, count });
  }
  setAside.push({ label: "token already recorded (trades or is listed)", count: tokenBearing.length });

  const scored = ranked.map((p) => {
    const fittedLog = blendedLogValue(p, fit, ratios, useCat);
    let fitted = Math.pow(10, fittedLog);
    if (useGrowthValue && p.change_7d !== null) {
      const g = Math.max(-50, Math.min(200, p.change_7d)) / 100;
      fitted = Math.pow(10, fittedLog + slope * g * 0.5);
    }
    const odds = predictLogit(finalModel, oddsFeatures(p, asOf, medianAgeYears, useGrowthOdds));
    const implied = Math.max(1, Math.round(odds * fitted));
    const low = Math.max(1, Math.round(implied * Math.pow(10, -fit.residSd)));
    const high = Math.max(1, Math.round(implied * Math.pow(10, fit.residSd)));
    const econ = farmEconomics(p, implied);
    return { p, fitted, odds, implied, low, high, econ };
  });
  scored.sort((a, b) => b.implied - a.implied || (a.p.slug < b.p.slug ? -1 : 1));

  const horizon = horizonDate(asOf);
  const rows: Row[] = scored.map((s, i) => {
    const p = s.p;
    const steps = farmSteps(p, s.implied, s.econ, asOf);
    return {
      slug: p.slug,
      name: p.name,
      rank: i + 1,
      implied_value_usd: s.implied,
      farm_steps: steps,
      category: p.category ?? "Uncategorised",
      chains: p.chains,
      tvl_usd: p.tvl_usd,
      change_7d: p.change_7d,
      listed_at: p.listed_at,
      age_days: ageDays(p, asOf),
      watchlist: watchlist.has(p.slug),
      lane: watchlist.has(p.slug) ? "watchlist" : "below-floor",
      odds: Math.round(s.odds * 1000) / 1000,
      fitted_value_usd: Math.round(s.fitted),
      value_low_usd: s.low,
      value_high_usd: s.high,
      verdict: s.econ.verdict,
      gross_usd: Math.round(s.econ.gross * 100) / 100,
      gas_usd: s.econ.gas,
      time_cost_usd: s.econ.timeCost,
      opportunity_cost_usd: Math.round(s.econ.oppCost * 100) / 100,
      net_usd: Math.round(s.econ.net * 100) / 100,
      net_per_hour_usd: Math.round(s.econ.netPerHour * 100) / 100,
      plan_horizon: horizon,
      deposit_usd: FARM.depositUsd,
    };
  });

  const verdictCounts = { FARM: 0, THIN: 0, SKIP: 0 };
  for (const r of rows) verdictCounts[r.verdict as "FARM" | "THIN" | "SKIP"]++;

  const catRatiosOut: Record<string, { n: number; median: number }> = {};
  for (const [k, v] of ratios.byCat) catRatiosOut[k] = { n: v.n, median: v.median };

  const meta: ModelMeta = {
    asOf,
    floorUsd: snap.floorUsd,
    snapshotProtocols: protocols.length,
    rankedRows: rows.length,
    watchlistSize: snap.watchlist.length,
    watchlistCovered: rows.filter((r) => r.watchlist).length,
    huberA: Math.round(fit.a * 1000) / 1000,
    huberB: Math.round(fit.b * 1000) / 1000,
    huberN: fit.n,
    residSdDex: Math.round(fit.residSd * 1000) / 1000,
    globalRatio: Math.round(ratios.global * 1000) / 1000,
    catBlendKept,
    catBlendRmseRandom: [Math.round(rmseCat[0] * 1000) / 1000, Math.round(rmseCurve[0] * 1000) / 1000],
    catBlendRmseTime: [Math.round(rmseCat[1] * 1000) / 1000, Math.round(rmseCurve[1] * 1000) / 1000],
    growthInValueKept,
    growthInValueRmseRandom: [Math.round(rmseCatGrowth[0] * 1000) / 1000, Math.round(rmseCat[0] * 1000) / 1000],
    growthInValueRmseTime: [Math.round(rmseCatGrowth[1] * 1000) / 1000, Math.round(rmseCat[1] * 1000) / 1000],
    oddsAucRandom: Math.round(oddsRandom.auc * 1000) / 1000,
    oddsBrierRandom: Math.round(oddsRandom.brier * 1000) / 1000,
    oddsAucTime: Math.round(oddsTime.auc * 1000) / 1000,
    oddsBrierTime: Math.round(oddsTime.brier * 1000) / 1000,
    oddsAucRandomNoGrowth: Math.round(oddsRandomNoGrowth.auc * 1000) / 1000,
    oddsAucTimeNoGrowth: Math.round(oddsTimeNoGrowth.auc * 1000) / 1000,
    growthInOddsKept,
    placeboAucRandom: Math.round(placebo.auc * 1000) / 1000,
    oddsBaseRate: Math.round(baseRate * 1000) / 1000,
    oddsTimeBaseBrier: Math.round(timeBaseBrier * 1000) / 1000,
    verdictCounts,
    setAside,
    farm: { ...FARM },
    model: {
      a: fit.a,
      b: fit.b,
      globalRatio: ratios.global,
      growthSlope: slope,
      medianAgeYears,
      catRatios: catRatiosOut,
      logitW: finalModel.w,
      logitMu: finalModel.mu,
      logitSd: finalModel.sd,
      topCats: TOP_CATS,
      useGrowth: useGrowthOdds,
    },
  };

  return { rows, meta };
}
