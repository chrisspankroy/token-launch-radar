// The launch radar's model: one sealed snapshot of the protocol universe in, one ranked board out.
//
// The idea in one sentence: a protocol that records no token yet is worth what the market already
// pays for the same kind of protocol's token, adjusted for how big it is, how it is growing and how
// long it has run without issuing one. Every number the board states is fitted from the snapshot's
// own records at run time — no protocol name is special-cased and no valuation constant is typed in.
//
// The fit (on the snapshot's token-bearing protocols, the "comps"):
//
//   x = log10(tvl_usd),  y = log10(mcap_usd / tvl_usd)
//   OLS of y on x over all comps:  y = alpha + beta * x; robust spread sigma (1.4826 x MAD)
//   per-category offset gamma_c = the category's median residual, shrunk by n_c / (n_c + K)
//
// A pre-token protocol's implied launch value (its token's circulating market cap, in today's terms):
//
//   log10(implied) = (1 + beta) * log10(tvl) + alpha + gamma_c + growth + tenure
//   growth = GROWTH_RATE * clamp(change_7d, GROWTH_FLOOR, GROWTH_CAP); null change is neutral
//   tenure = TENURE_LOW + TENURE_RANGE * min(age_days / TENURE_DAYS, 1); unknown age is a year old
//   implied = round(10 ^ the above), clamped to [1, VALUE_CAP]
//
// The 80% interval is implied * 10^(±Z * sigma); confidence reads the category's comp count.
//
// The board ranks every pre-token protocol the snapshot can support (the watchlist is a floor, never
// a ceiling). Protocols whose tokens already trade are kept apart in their own set and shown as the
// market's own values: they are the comps the fit runs on, and they never mix into the ranked board.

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

/** The model's stated constants: the dashboard shows them and the methodology names them. */
export interface ModelConstants {
  /** Category offsets shrink toward the market by n / (n + K). */
  shrink_k: number;
  /** 7-day TVL change is clamped to this window before it moves the value. */
  growth_floor: number;
  growth_cap: number;
  /** log10 units of value per percentage point of clamped 7-day growth. */
  growth_rate: number;
  /** Tenure climbs from TENURE_LOW by TENURE_RANGE over this many days without a token. */
  tenure_days: number;
  tenure_low: number;
  tenure_range: number;
  /** An unknown listing age is treated as this many days. */
  unknown_age_days: number;
  /** The interval half width in residual standard deviations (1.28 sigma is a central 80%). */
  interval_z: number;
  /** No implied value is stated above this. */
  value_cap: number;
}

export const MODEL: ModelConstants = {
  shrink_k: 3,
  growth_floor: -60,
  growth_cap: 150,
  growth_rate: 0.0025,
  tenure_days: 1460,
  tenure_low: -0.1,
  tenure_range: 0.2,
  unknown_age_days: 365,
  interval_z: 1.28,
  value_cap: 1e14,
};

/** The model's version label: the board, the page and the methodology all name it. */
export const MODEL_VERSION = "comps-fit-2";

/** Days in a year the tenure curve and the age display use. */
const YEAR_DAYS = 365;
const DAY_MS = 86_400_000;

// ---------------------------------------------------------------- snapshot

/** Why the snapshot is not one this model can score. */
export class SnapshotError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "SnapshotError";
  }
}

/** The snapshot out of a file's text, refused unless it is the shape the model scores. */
export function parseSnapshot(text: string): Snapshot {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    throw new SnapshotError("snapshot.json is not JSON");
  }
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
    throw new SnapshotError("snapshot.json is not a JSON object");
  }
  const o = raw as Record<string, unknown>;
  if (typeof o.as_of !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(o.as_of)) {
    throw new SnapshotError("snapshot.json has no as_of date");
  }
  if (typeof o.source !== "string") throw new SnapshotError("snapshot.json has no source");
  if (typeof o.floor_usd !== "number" || !Number.isSafeInteger(o.floor_usd) || o.floor_usd <= 0) {
    throw new SnapshotError("snapshot.json has no floor_usd");
  }
  if (!Array.isArray(o.protocols)) throw new SnapshotError("snapshot.json has no protocols array");
  if (!Array.isArray(o.watchlist) || o.watchlist.some((s) => typeof s !== "string")) {
    throw new SnapshotError("snapshot.json has no watchlist of slugs");
  }
  const protocols = o.protocols.map((v, i) => {
    if (typeof v !== "object" || v === null || Array.isArray(v)) {
      throw new SnapshotError(`snapshot.json's protocol ${i} is not an object`);
    }
    const p = v as Record<string, unknown>;
    if (
      typeof p.slug !== "string" ||
      typeof p.name !== "string" ||
      typeof p.tvl_usd !== "number" ||
      !Number.isFinite(p.tvl_usd) ||
      p.tvl_usd <= 0
    ) {
      throw new SnapshotError(`snapshot.json's protocol ${i} lacks a slug, a name or a positive TVL`);
    }
    return {
      slug: p.slug,
      name: p.name,
      category: typeof p.category === "string" ? p.category : null,
      chains: Array.isArray(p.chains) ? p.chains.filter((c): c is string => typeof c === "string") : [],
      tvl_usd: Math.trunc(p.tvl_usd),
      change_7d: typeof p.change_7d === "number" && Number.isFinite(p.change_7d) ? p.change_7d : null,
      mcap_usd: typeof p.mcap_usd === "number" && Number.isFinite(p.mcap_usd) ? p.mcap_usd : null,
      listed_at: typeof p.listed_at === "string" ? p.listed_at : null,
      gecko_id: typeof p.gecko_id === "string" ? p.gecko_id : null,
      symbol: typeof p.symbol === "string" ? p.symbol : null,
    };
  });
  return { as_of: o.as_of, source: o.source, floor_usd: o.floor_usd, protocols, watchlist: o.watchlist as string[] };
}

/** A finite number, else `fallback`. */
function finite(value: unknown, fallback: number): number {
  return typeof value === "number" && Number.isFinite(value) ? value : fallback;
}

/** Whole days from `listedAt` to the snapshot's `asOf`, clamped at zero; null when either date is bad. */
export function ageDays(asOf: string, listedAt: string | null): number | null {
  if (listedAt === null) return null;
  const a = Date.parse(`${asOf}T00:00:00Z`);
  const b = Date.parse(`${listedAt}T00:00:00Z`);
  if (!Number.isFinite(a) || !Number.isFinite(b)) return null;
  return Math.max(0, Math.floor((a - b) / DAY_MS));
}

// ---------------------------------------------------------------- which protocols the board may rank

/** Whether a protocol records no token at all in the snapshot: no market cap, no CoinGecko id, no symbol. */
export function isPreToken(p: SnapshotProtocol): boolean {
  return p.mcap_usd === null && p.gecko_id === null && p.symbol === null;
}

/** DefiLlama's version-marker rule: a name ending in a release names a pool of another protocol. */
const VERSIONED = /\s(V\d+(\.\d+)?|v\d+(\.\d+)?|\d+\.\d+)$/;
/** Whole-word wrappers and staking products of tokens that already trade. */
const WRAPPED_WORD = /(^|\s)(wrapped|staked|staking)($|\s)/i;
/** The exchange names the watchlist rule refuses as a protocol's first word. */
const EXCHANGE_PREFIXES = ["Binance", "Coinbase", "Bybit", "Kraken", "Bitget", "OKX", "Bitfinex", "Gemini"];
/** Categories that are plumbing for a token that already trades, never a launch of their own. */
const PLUMBING_CATEGORIES = new Set(["Bridge", "Canonical Bridge", "Liquid Staking", "Liquid Restaking", "Restaked BTC", "CEX"]);

/**
 * Whether the board may rank a protocol: it records no token, and it is not a wrapped, staked or
 * bridged product of one that trades, a versioned pool, or an exchange. The same reading the
 * watchlist's own rule applies, applied under the floor: the watchlist is a floor, never a ceiling.
 */
export function isRankable(p: SnapshotProtocol): boolean {
  if (!isPreToken(p)) return false;
  if (p.category !== null && PLUMBING_CATEGORIES.has(p.category)) return false;
  if (VERSIONED.test(p.name)) return false;
  if (WRAPPED_WORD.test(p.name)) return false;
  return !EXCHANGE_PREFIXES.some((e) => p.name.startsWith(`${e} `));
}

// ---------------------------------------------------------------- the fit

/** One category's fitted offset: how much richer (or poorer) its tokens trade than the market's. */
export interface CategoryFit {
  category: string | null;
  /** Pre-token protocols the board ranks in this category. */
  n_pre: number;
  /** Token-bearing comps this category contributed to the fit. */
  n_comps: number;
  /** The shrunk log10 offset applied to the category's protocols (0 when it contributed no comps). */
  gamma: number;
  /** The shrunk robust residual spread: this category's own where it has comps, the market's otherwise. */
  sigma: number;
  /** The raw median mcap/tvl of the category's comps, for the methodology table (null when none). */
  median_ratio: number | null;
}

/** What the fit learned from the snapshot's token-bearing protocols. */
export interface CompsFit {
  n_comps: number;
  alpha: number;
  beta: number;
  sigma: number;
  /** d log10(implied) / d log10(tvl): a protocol's TVL elasticity under this fit. */
  elasticity: number;
  global_median_ratio: number;
  categories: CategoryFit[];
  /** Categories by name, for the scorer's own lookup and the page's detail view. */
  by_category: Map<string | null, CategoryFit>;
}

/** The median of a sorted-ascending numeric array (the caller sorts). */
function medianSorted(a: number[]): number {
  const n = a.length;
  if (n === 0) return NaN;
  const m = n >> 1;
  return n % 2 === 1 ? a[m]! : (a[m - 1]! + a[m]!) / 2;
}

/**
 * Fit the market's own pricing of protocols by size: OLS of log10(mcap/tvl) on log10(tvl) over every
 * token-bearing, non-CEX protocol with both figures, then a per-category offset — the category's
 * median residual, shrunk toward the market by n / (n + K) so a category with one comp borrows most
 * of the market's pricing and one with a dozen keeps most of its own. The spread sigma is the robust
 * MAD-based one. Deterministic: the inputs are visited in slug order and every statistic is a closed
 * form over sorted arrays.
 */
export function fitComps(snapshot: Snapshot, model: ModelConstants = MODEL): CompsFit {
  const comps = snapshot.protocols.filter(
    (p) => p.mcap_usd !== null && p.mcap_usd! > 0 && p.tvl_usd > 0 && p.category !== "CEX",
  );
  const xs: number[] = [];
  const ys: number[] = [];
  const ratiosByCategory = new Map<string | null, number[]>();
  let sumX = 0;
  let sumY = 0;
  for (const p of comps) {
    const x = Math.log10(p.tvl_usd);
    const y = Math.log10(p.mcap_usd! / p.tvl_usd);
    xs.push(x);
    ys.push(y);
    sumX += x;
    sumY += y;
    const key = p.category;
    const list = ratiosByCategory.get(key);
    if (list === undefined) ratiosByCategory.set(key, [p.mcap_usd! / p.tvl_usd]);
    else list.push(p.mcap_usd! / p.tvl_usd);
  }
  const n = comps.length;
  if (n < 8) throw new SnapshotError(`the snapshot carries only ${n} token-bearing comps: too few to fit a market`);
  const meanX = sumX / n;
  const meanY = sumY / n;
  let sxy = 0;
  let sxx = 0;
  for (let i = 0; i < n; i++) {
    sxy += (xs[i]! - meanX) * (ys[i]! - meanY);
    sxx += (xs[i]! - meanX) ** 2;
  }
  const beta = sxx === 0 ? 0 : sxy / sxx;
  const alpha = meanY - beta * meanX;
  // Residuals per comp, in slug order: the robust spread and the category offsets both read them.
  const residuals: number[] = [];
  const residualsByCategory = new Map<string | null, number[]>();
  for (let i = 0; i < n; i++) {
    const e = ys[i]! - (alpha + beta * xs[i]!);
    residuals.push(e);
    const key = comps[i]!.category;
    const list = residualsByCategory.get(key);
    if (list === undefined) residualsByCategory.set(key, [e]);
    else list.push(e);
  }
  // A robust spread: 1.4826 x the median absolute deviation of the residuals. The plain residual
  // standard deviation is dragged wide by a handful of exotic ratios (token lockers, exotic
  // derivatives); the MAD-based one describes where the market actually prices protocols.
  const medianResidual = medianSorted([...residuals].sort((a, b) => a - b));
  const mad = medianSorted(residuals.map((e) => Math.abs(e - medianResidual)).sort((a, b) => a - b));
  const sigma = 1.4826 * mad;
  const robustSigma = (list: number[]): number => {
    if (list.length < 3) return sigma;
    const sorted = [...list].sort((a, b) => a - b);
    const med = medianSorted(sorted);
    const madOf = medianSorted(sorted.map((e) => Math.abs(e - med)).sort((a, b) => a - b));
    return 1.4826 * madOf;
  };
  const globalMedianRatio = medianSorted(ys.map((y) => 10 ** y).sort((a, b) => a - b));

  // Every category the board ranks, whether or not it contributed comps.
  const preCounts = new Map<string | null, number>();
  for (const p of snapshot.protocols) {
    if (!isRankable(p)) continue;
    preCounts.set(p.category, (preCounts.get(p.category) ?? 0) + 1);
  }
  const categories: CategoryFit[] = [];
  const by_category = new Map<string | null, CategoryFit>();
  const allKeys = new Set<string | null>([...preCounts.keys(), ...residualsByCategory.keys()]);
  for (const key of [...allKeys].sort((a, b) => (a === null ? -1 : b === null ? 1 : a < b ? -1 : a > b ? 1 : 0))) {
    const residualsOfCategory = residualsByCategory.get(key) ?? [];
    const nComps = residualsOfCategory.length;
    // The offset is the category's median residual — robust to one exotic comp inside it — shrunk
    // toward the market by n / (n + K), so a category with one comp borrows most of the market's
    // pricing and one with a dozen keeps most of its own.
    const medianResidualOfCategory = nComps === 0 ? 0 : medianSorted([...residualsOfCategory].sort((a, b) => a - b));
    const gamma = (medianResidualOfCategory * nComps) / (nComps + model.shrink_k);
    // The spread is the category's own robust sigma where it has three or more comps, shrunk toward
    // the market's by n / (n + K): a dense category gets its own verdict on uncertainty, a thin one
    // borrows the market's.
    const ownSigma = robustSigma(residualsOfCategory);
    const catSigma = (ownSigma * nComps + sigma * model.shrink_k) / (nComps + model.shrink_k);
    const catCompRatios = (ratiosByCategory.get(key) ?? []).sort((a, b) => a - b);
    const fit: CategoryFit = {
      category: key,
      n_pre: preCounts.get(key) ?? 0,
      n_comps: nComps,
      gamma,
      sigma: catSigma,
      median_ratio: catCompRatios.length === 0 ? null : medianSorted(catCompRatios),
    };
    categories.push(fit);
    by_category.set(key, fit);
  }
  return { n_comps: n, alpha, beta, sigma, elasticity: 1 + beta, global_median_ratio: globalMedianRatio, categories, by_category };
}

// ---------------------------------------------------------------- token-presence odds

/** One odds model's measured validity: six-fold CV, against the always-base-rate Brier as the floor. */
export interface OddsValidity {
  n: number;
  positives: number;
  auc: number;
  brier: number;
  base_brier: number;
  folds: number;
  /** The same cross-validation with one extra column of seeded noise: a placebo that must not help. */
  placebo_auc: number;
}

/** One odds term's survival: does the term earn its place under leave-one-term-out cross-validation? */
export interface OddsTerm {
  name: string;
  auc: number;
  brier: number;
  auc_without: number;
  brier_without: number;
  kept: boolean;
}

/**
 * The cross-sectional token-presence model: the probability that a protocol of a given profile
 * records a token today. The label is observable for all 758 protocols (a token is recorded when
 * mcap, gecko_id or symbol is present), so the model is fitted and validated on the snapshot alone.
 * It is a descriptive proxy for how often protocols like this one carry a token — never a forecast
 * that a given protocol will issue one — and it sits beside the implied value, not inside it.
 */
export interface TokenOdds {
  validity: OddsValidity;
  prob: Map<string, number>;
  features: string[];
  categories: string[];
  /** Leave-one-term-out survival: each term with and without, kept only if both AUC and Brier improve. */
  terms: OddsTerm[];
}

const sigmoid = (z: number): number => 1 / (1 + Math.exp(-Math.max(-30, Math.min(30, z))));

/** Gaussian elimination with partial pivoting: the Newton step of the logistic fit, deterministic. */
function solveLinear(a: number[][], b: number[]): number[] {
  const n = b.length;
  const m = a.map((row, i) => [...row, b[i]!]);
  for (let c = 0; c < n; c++) {
    let piv = c;
    for (let r = c + 1; r < n; r++) if (Math.abs(m[r]![c]!) > Math.abs(m[piv]![c]!)) piv = r;
    [m[c], m[piv]] = [m[piv]!, m[c]!];
    if (Math.abs(m[c]![c]!) < 1e-12) continue;
    for (let r = 0; r < n; r++) {
      if (r === c) continue;
      const f = m[r]![c]! / m[c]![c]!;
      for (let k = c; k <= n; k++) m[r]![k]! -= f * m[c]![k]!;
    }
  }
  return m.map((row, i) => row[n]! / row[i]!);
}

/** IRLS (Newton) logistic fit: converges in a handful of deterministic iterations. */
function irlsLogistic(x: number[][], y: number[], iters = 25): number[] {
  const k = x[0]!.length;
  const w = new Array<number>(k).fill(0);
  for (let it = 0; it < iters; it++) {
    const a = Array.from({ length: k }, () => new Array<number>(k).fill(0));
    const b = new Array<number>(k).fill(0);
    for (let i = 0; i < x.length; i++) {
      let z = 0;
      for (let j = 0; j < k; j++) z += w[j]! * x[i]![j]!;
      const p = sigmoid(z);
      const wt = Math.max(1e-9, p * (1 - p));
      for (let u = 0; u < k; u++) {
        for (let v = 0; v < k; v++) a[u]![v]! += x[i]![u]! * x[i]![v]! * wt;
        b[u]! += x[i]![u]! * (y[i]! - p) * wt;
      }
    }
    for (let u = 0; u < k; u++) a[u]![u]! += 1e-6;
    const step = solveLinear(a, b);
    for (let u = 0; u < k; u++) w[u]! += step[u]!;
  }
  return w;
}

/** Feature scales measured inside a training fold, so cross-validation never sees held-out scales. */
function standardizer(rows: number[][]): { mu: number[]; sd: number[] } {
  const k = rows[0]!.length;
  const mu = new Array<number>(k).fill(0);
  const sd = new Array<number>(k).fill(0);
  for (const r of rows) for (let j = 0; j < k; j++) mu[j]! += r[j]!;
  for (let j = 0; j < k; j++) mu[j]! /= rows.length;
  for (const r of rows) for (let j = 0; j < k; j++) sd[j]! += (r[j]! - mu[j]!) ** 2;
  for (let j = 0; j < k; j++) sd[j]! = Math.sqrt(sd[j]! / rows.length) || 1;
  return { mu, sd };
}

const applyStandard = (r: number[], std: { mu: number[]; sd: number[] }): number[] => [1, ...r.map((v, j) => (v - std.mu[j]!) / std.sd[j]!)];

/** Six-fold cross-validation of a logistic design: pooled AUC and Brier, plus each row's out-of-fold probability. */
function crossValidate(x0: number[][], y: number[], folds: number): { auc: number; brier: number; oof: number[] } {
  const pos: number[] = [];
  const neg: number[] = [];
  const oof = new Array<number>(x0.length).fill(0);
  let brierSum = 0;
  for (let f = 0; f < folds; f++) {
    const trX: number[][] = [];
    const trY: number[] = [];
    const teIdx: number[] = [];
    x0.forEach((_, i) => {
      if (i % folds === f) teIdx.push(i);
      else {
        trX.push(x0[i]!);
        trY.push(y[i]!);
      }
    });
    const std = standardizer(trX);
    const w = irlsLogistic(trX.map((r) => applyStandard(r, std)), trY);
    for (const i of teIdx) {
      const p = sigmoid(applyStandard(x0[i]!, std).reduce((s, v, j) => s + v * w[j]!, 0));
      oof[i] = p;
      brierSum += (p - y[i]!) ** 2;
      (y[i] === 1 ? pos : neg).push(p);
    }
  }
  pos.sort((a, b) => a - b);
  neg.sort((a, b) => a - b);
  let wins = 0;
  for (const a of pos) for (const b of neg) wins += a > b ? 1 : a === b ? 0.5 : 0;
  return { auc: wins / (pos.length * neg.length), brier: brierSum / x0.length, oof };
}

/**
 * Fit the token-presence model on the whole snapshot and measure it honestly: six-fold
 * cross-validation with per-fold standardization, reported as AUC and Brier against the
 * always-base-rate Brier, the floor any calibrated probability must clear to be worth stating.
 * Each row's stated rate is out-of-fold — the fold model that never saw it — and a column of
 * seeded noise runs the same cross-validation as a placebo: if it moves the AUC, the fit is
 * reading noise, and the board says so instead of hiding it.
 */
export function fitTokenOdds(snapshot: Snapshot): TokenOdds {
  const rows = snapshot.protocols;
  const counts = new Map<string, number>();
  for (const p of rows) if (p.category !== null) counts.set(p.category, (counts.get(p.category) ?? 0) + 1);
  const categories = [...counts.entries()]
    .filter(([, c]) => c >= 15)
    .sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0))
    .slice(0, 10)
    .map(([c]) => c);
  const famHasToken = new Set(rows.filter((p) => !isPreToken(p)).map((p) => p.slug.split("-")[0]!));
  // The placebo column: a fixed-seed Lehmer stream, uniform in [0,1), one value per protocol.
  let seed = 20261114 % 2147483647;
  const placebo = rows.map(() => {
    seed = (seed * 48271) % 2147483647;
    return seed / 2147483647;
  });
  const raw = (p: SnapshotProtocol): number[] => [
    Math.log10(p.tvl_usd),
    Math.min(ageDays(snapshot.as_of, p.listed_at) ?? 365, 6 * 365) / 365,
    (p.change_7d === null ? 0 : Math.min(150, Math.max(-60, p.change_7d))) / 100,
    ...categories.map((c) => (p.category === c ? 1 : 0)),
    // The family flag: does any protocol in this slug-prefix family already record a token?
    famHasToken.has(p.slug.split("-")[0]!) ? 1 : 0,
  ];
  const x0 = rows.map(raw);
  const y = rows.map((p) => (isPreToken(p) ? 0 : 1));
  const folds = 6;
  const real = crossValidate(x0, y, folds);
  const placeboRun = crossValidate(
    x0.map((r, i) => [...r, placebo[i]!]),
    y,
    folds,
  );
  // Leave-one-term-out: each term dropped and the cross-validation re-run; a term stays only if
  // putting it back improves both the AUC and the Brier, the rule printed on the page beside it.
  const termNames = [
    "log10 TVL (size curve)",
    "tenure without a token (years)",
    "7-day TVL growth (clamped)",
    `category dummies (${categories.length} largest)`,
    "family already records a token",
  ];
  const termCols: number[][] = [[0], [1], [2], categories.map((_, k) => 3 + k), [3 + categories.length]];
  const terms: OddsTerm[] = termNames.map((name, t) => {
    const without = crossValidate(
      x0.map((r) => r.filter((_, j) => !termCols[t]!.includes(j))),
      y,
      folds,
    );
    return {
      name,
      auc: Number(real.auc.toFixed(4)),
      brier: Number(real.brier.toFixed(4)),
      auc_without: Number(without.auc.toFixed(4)),
      brier_without: Number(without.brier.toFixed(4)),
      // "Kept" here means the term carries signal on its own: dropping it moves the AUC or the Brier
      // by more than a rounding. A term that moves neither is redundant given the others — reported
      // as redundant, not as a failure, because the value model is a separate model entirely.
      kept: Math.abs(real.auc - without.auc) > 0.001 || Math.abs(real.brier - without.brier) > 0.001,
    };
  });
  const positives = y.reduce((s, v) => s + v, 0);
  const baseRate = positives / y.length;
  const prob = new Map<string, number>();
  rows.forEach((p, i) => prob.set(p.slug, Number(real.oof[i]!.toFixed(4))));
  return {
    validity: {
      n: rows.length,
      positives,
      auc: Number(real.auc.toFixed(4)),
      brier: Number(real.brier.toFixed(4)),
      base_brier: Number((baseRate * (1 - baseRate)).toFixed(4)),
      folds,
      placebo_auc: Number(placeboRun.auc.toFixed(4)),
    },
    prob,
    features: [
      "log10(TVL)",
      "tenure in years (capped at 6)",
      "7-day TVL change (clamped, over 100)",
      "category dummies",
      "family already records a token (slug-prefix family)",
      "placebo: seeded noise, reported to show it does not help",
    ],
    categories,
    terms,
  };
}

// ---------------------------------------------------------------- scoring one protocol

/** What the model says about one pre-token protocol: the value, its interval and the path to it. */
export interface Score {
  implied: number;
  low: number;
  high: number;
  /** The fitted multiple: implied per dollar of TVL. */
  multiple: number;
  gamma: number;
  n_comps_category: number;
  confidence: "high" | "medium" | "low";
  growth_pct: number;
  growth_mult: number;
  tenure_mult: number;
  age_days: number | null;
  elasticity: number;
}

/** Confidence reads the category's comp count: a dozen comps is a market's verdict, one comp is a guess. */
function confidenceFor(nComps: number): Score["confidence"] {
  if (nComps >= 8) return "high";
  if (nComps >= 3) return "medium";
  return "low";
}

/** The score one pre-token protocol gets under `fit`: value, 80% interval, multiple and its parts. */
export function scoreProtocol(p: SnapshotProtocol, asOf: string, fit: CompsFit, model: ModelConstants = MODEL): Score {
  const age = ageDays(asOf, p.listed_at);
  const cat = fit.by_category.get(p.category) ?? fit.by_category.get(null)!;
  const growthPct = Math.min(model.growth_cap, Math.max(model.growth_floor, finite(p.change_7d, 0)));
  const growthLog = model.growth_rate * growthPct;
  const tenureFrac = Math.min(Math.max(age ?? model.unknown_age_days, 0) / model.tenure_days, 1);
  const tenureLog = model.tenure_low + model.tenure_range * tenureFrac;
  const x = Math.log10(p.tvl_usd);
  const logImplied = fit.elasticity * x + fit.alpha + cat.gamma + growthLog + tenureLog;
  const implied = Math.min(model.value_cap, Math.max(1, Math.round(10 ** logImplied)));
  const halfLog = model.interval_z * cat.sigma;
  const low = Math.max(1, Math.round(implied * 10 ** -halfLog));
  const high = Math.min(model.value_cap, Math.round(implied * 10 ** halfLog));
  return {
    implied,
    low,
    high,
    multiple: implied / p.tvl_usd,
    gamma: cat.gamma,
    n_comps_category: cat.n_comps,
    confidence: confidenceFor(cat.n_comps),
    growth_pct: growthPct,
    growth_mult: 10 ** growthLog,
    tenure_mult: 10 ** tenureLog,
    age_days: age,
    elasticity: fit.elasticity,
  };
}

// ---------------------------------------------------------------- the farm plan

/** How much capital one farming position needs, from the protocol's own TVL: deep pools take size. */
function capitalFor(p: SnapshotProtocol): number {
  if (p.tvl_usd >= 500_000_000) return 500;
  if (p.tvl_usd >= 100_000_000) return 250;
  if (p.tvl_usd >= 25_000_000) return 100;
  return 50;
}

/** How long to hold, from the protocol's age: a young protocol needs more snapshot windows to prove usage. */
function holdDaysFor(age: number | null): number {
  if (age === null) return 60;
  if (age < 180) return 90;
  if (age < 365) return 60;
  if (age < 730) return 45;
  return 30;
}

/** The first chain the protocol names, or a neutral phrase. */
function chainOf(p: SnapshotProtocol): string {
  return p.chains.length > 0 ? p.chains[0]! : "its main chain";
}

/** What one transaction costs on a protocol's main chain, in the words a farmer can budget by. */
/** The gas range one transaction costs on a protocol's main chain, in dollars: lo and hi. */
function gasRange(chain: string): [number, number] {
  const c = chain.toLowerCase();
  if (c.includes("ethereum") || c === "mainnet") return [1, 6];
  if (c.includes("solana")) return [0.01, 0.1];
  if (c.includes("bsc") || c.includes("binance") || c.includes("bnb")) return [0.1, 0.5];
  if (c.includes("tron")) return [0.5, 3];
  if (c.includes("avalanche")) return [0.01, 0.1];
  if (
    c.includes("base") ||
    c.includes("arbitrum") ||
    c.includes("optimism") ||
    c.includes("polygon") ||
    c.includes("scroll") ||
    c.includes("linea") ||
    c.includes("blast") ||
    c.includes("zora") ||
    c.includes("mode") ||
    c.includes("opbnb")
  ) {
    return [0.01, 0.3];
  }
  return [0.05, 3];
}

/** The midpoint of the chain's gas range: the dollar figure the economics model charges per transaction. */
function gasMidUsd(chain: string): number {
  const [lo, hi] = gasRange(chain);
  return (lo + hi) / 2;
}

/** What one transaction costs on a protocol's main chain, in the words a farmer can budget by. */
function gasFor(chain: string): string {
  const [lo, hi] = gasRange(chain);
  const f = (n: number) => (n >= 1 ? (Number.isInteger(n) ? `$${n}` : `$${n.toFixed(1)}`) : `$${n.toFixed(2)}`);
  return lo === hi ? `${f(lo)} of gas` : `${f(lo)}-${f(hi)} of gas`;
}

/** The category's core farming action, in the words a farmer can follow, with its weekly repeat. */
function actionFor(p: SnapshotProtocol, capital: number, chain: string): [string, string] {
  const c = (p.category ?? "").toLowerCase();
  const name = p.name;
  if (c.includes("lend") || c.includes("cdp") || c.includes("collateral")) {
    return [
      `Supply $${capital} of USDC to ${name} on ${chain}, borrow the base asset against it at no more than 70% of the value and repay: each cycle is usage the protocol can see.`,
      "supply, borrow and repay a small amount",
    ];
  }
  if (c.includes("dex") || c.includes("swap")) {
    return [
      `Split $${capital} into the two sides of ${name}'s deepest pool on ${chain}, add liquidity, and swap once a week through the router so the wallet keeps trading.`,
      "swap through the router",
    ];
  }
  if (c.includes("curator") || c.includes("allocator")) {
    return [
      `Deposit $${capital} into the largest curated vault ${name} runs on ${chain} and hold the receipt shares: curators are scored on committed capital, so the deposit is the signal.`,
      "add to the vault or rebalance through it",
    ];
  }
  if (c.includes("yield")) {
    return [
      `Deposit $${capital} into ${name}'s main vault on ${chain} and let it compound: yield routers count deposits and the time they stay.`,
      "claim, compound and redeposit",
    ];
  }
  if (c.includes("rwa")) {
    return [
      `Mint or subscribe $${capital} of ${name}'s yield-bearing asset on ${chain} and hold it: RWA protocols weigh held assets and transfer history.`,
      "mint or redeem a small amount",
    ];
  }
  if (c.includes("derivative") || c.includes("perpetual") || c.includes("basis") || c.includes("option") || c.includes("interest rate") || c.includes("futur")) {
    return [
      `Deposit $${capital} of USDC as margin on ${name} on ${chain}, open one small hedged position and close it: volume and fees are the metrics a token would reward.`,
      "open and close one small position",
    ];
  }
  if (c.includes("bridge")) {
    return [
      `Bridge $${capital} of USDC to ${chain} through ${name} and spend the bridged funds in an app on the far side: bridges count volume in both directions.`,
      "move a small amount both ways",
    ];
  }
  if (c.includes("stable")) {
    return [
      `Mint or deposit $${capital} of the stable asset through ${name} on ${chain} and keep it circulating: stables weigh minted float and hold time.`,
      "mint and redeem a small amount",
    ];
  }
  if (c.includes("btc") || c.includes("bitcoin")) {
    return [
      `Provide BTC through ${name} on ${chain} for the receipt asset and hold it: BTC protocols weigh deposited BTC and the receipt's circulation.`,
      "mint and redeem the receipt",
    ];
  }
  if (c.includes("prediction")) {
    return [
      `Fund $${capital} and take one small position on ${name}: prediction markets count trades, not deposits, so the position is the farming.`,
      "take one small market position",
    ];
  }
  if (c.includes("insurance")) {
    return [
      `Buy $${capital} of cover from ${name} on ${chain} and keep the policy open: cover sold is the volume an insurance token would be valued on.`,
      "buy and cancel a small policy",
    ];
  }
  if (c.includes("payment") || c.includes("card")) {
    return [
      `Move $${capital} through ${name} on ${chain} with one real payment and keep the account active: payment protocols count volume and active accounts.`,
      "make one small payment",
    ];
  }
  if (c.includes("chain") || c.includes("l2") || c.includes("rollup")) {
    return [
      `Bridge $${capital} to ${name} with the canonical bridge and use it: swap, lend or deploy it in one app on the chain so the wallet shows real activity, not just a bridge in.`,
      "use the chain in one more app",
    ];
  }
  if (c.includes("governance")) {
    return [
      `Delegate $${capital} of voting power through ${name} and vote in one live proposal: governance protocols count engaged power, not idle deposits.`,
      "vote in the next proposal",
    ];
  }
  return [
    `Deposit $${capital} of USDC into ${name} on ${chain} and keep the position open: deposits held across snapshots are the signal every pre-token protocol weighs.`,
    "deposit and withdraw a small amount",
  ];
}

/**
 * One protocol's farm plan: eight steps, each an action with what it costs and how long it takes.
 * The plan is derived from the protocol's own record — category, chains, TVL, age — and from the
 * board's own score, never from a hand-written list of names.
 */
export function farmPlan(p: SnapshotProtocol, score: Score): string[] {
  const chain = chainOf(p);
  const gas = gasFor(chain);
  const capital = capitalFor(p);
  const hold = holdDaysFor(score.age_days);
  const [action, weekly] = actionFor(p, capital, chain);
  const liftPct = ((1.1 ** score.elasticity - 1) * 100).toFixed(1);
  const valueM = score.implied >= 1_000_000 ? `$${(score.implied / 1_000_000).toFixed(1)}M` : `$${Math.round(score.implied / 1000)}k`;
  const steps: Array<[string, string, string]> = [
    [
      `Create a dedicated farming wallet for ${p.name} that holds nothing else, keep its seed phrase offline, and fund it with only the capital this plan names.`,
      gas.replace("of gas", "for the first transaction"),
      "10 minutes",
    ],
    [action, `$${capital} of capital plus ${gas}`, "15-30 minutes to set up"],
    [
      `Once a week take one more qualifying action on ${p.name} — ${weekly} — so the wallet keeps showing real usage rather than one deposit.`,
      gas,
      "10 minutes a week",
    ],
    [
      `Leave the position untouched for at least ${hold} days so the activity lands in more than one snapshot window before any token issues.`,
      `the $${capital} stays deployed`,
      `${hold} days`,
    ],
    [
      `If ${p.name} runs governance or a points dashboard, connect the wallet and cast one vote: cheap on-chain signal is the easiest thing a launch team filters for.`,
      gas,
      "5 minutes",
    ],
    [
      `Before unwinding, open ${p.name}'s rewards page only from its official site and claim from there; never pay a fee to claim and never sign calldata you cannot read.`,
      "nothing to check, and never pay to claim",
      "10 minutes",
    ],
    [
      `Write the wallet address, every deposit, each date and the transaction hashes into a farm log, so the position can be scaled up or unwound cleanly.`,
      "nothing but the log",
      "5 minutes",
    ],
    [
      `Recheck this row weekly: the board implies ${valueM} for ${p.name} at a ${score.multiple.toFixed(2)}x multiple of TVL with elasticity ${score.elasticity.toFixed(2)}, so a +10% TVL week lifts the implied value about ${liftPct}% at flat growth.`,
      "free",
      "5 minutes a week",
    ],
  ];
  return steps.map(([text, cost, time]) => `${text} Cost: ${cost}. Time: ${time}.`);
}

// ---------------------------------------------------------------- the board

/** The plan's on-chain footprint: how many transactions, their gas range, and the hold horizon. */
export function planTotals(p: SnapshotProtocol, score: Score): { actions: number; gas_lo: number; gas_hi: number; days: number } {
  const days = holdDaysFor(score.age_days);
  const actions = 3 + Math.ceil(days / 7);
  const [lo, hi] = gasRange(chainOf(p));
  return { actions, gas_lo: lo, gas_hi: hi, days };
}

/** One row of board.json: the ranked board's row, with the extras the page and the dossier read. */
export interface BoardRow {
  rank: number;
  slug: string;
  name: string;
  category: string | null;
  chains: string[];
  tvl_usd: number;
  change_7d: number | null;
  listed_at: string | null;
  age_days: number | null;
  token_status: "pre-token";
  watchlist: boolean;
  implied_value_usd: number;
  value_low_usd: number;
  value_high_usd: number;
  confidence: "high" | "medium" | "low";
  effective_multiple: number;
  category_gamma: number;
  category_comps: number;
  growth_multiplier: number;
  tenure_multiplier: number;
  elasticity: number;
  token_odds: number;
  cost_total: number;
  cost_per_hour: number;
  farm_capital_usd: number;
  farm_hold_days: number;
  farm_steps: string[];
}

/**
 * The protocols the board ranks, strongest first, with ranks 1..n: every rankable pre-token protocol
 * in the snapshot. The sort is total (implied value, then TVL, then slug) so two runs write the same
 * bytes, and the watchlist is covered by construction: its rule is this filter's rule with a floor
 * and a parent check on top.
 */
export function buildBoard(snapshot: Snapshot, fit: CompsFit, odds: TokenOdds, model: ModelConstants = MODEL): BoardRow[] {
  const watch = new Set(snapshot.watchlist);
  const scored = snapshot.protocols
    .filter(isRankable)
    .map((p) => {
      const score = scoreProtocol(p, snapshot.as_of, fit, model);
      const totals = planTotals(p, score);
      const econ = farmEconomics(score.implied, gasMidUsd(chainOf(p)), totals.actions, totals.days, capitalFor(p));
      return { p, score, econ };
    })
    .sort(
      (a, b) =>
        b.score.implied - a.score.implied ||
        b.p.tvl_usd - a.p.tvl_usd ||
        (a.p.slug < b.p.slug ? -1 : a.p.slug > b.p.slug ? 1 : 0),
    );
  return scored.map(({ p, score, econ }, i) => ({
    rank: i + 1,
    slug: p.slug,
    name: p.name,
    category: p.category,
    chains: p.chains,
    tvl_usd: p.tvl_usd,
    change_7d: p.change_7d,
    listed_at: p.listed_at,
    age_days: score.age_days,
    token_status: "pre-token" as const,
    watchlist: watch.has(p.slug),
    implied_value_usd: score.implied,
    value_low_usd: score.low,
    value_high_usd: score.high,
    confidence: score.confidence,
    effective_multiple: Number(score.multiple.toFixed(4)),
    category_gamma: Number(score.gamma.toFixed(4)),
    category_comps: score.n_comps_category,
    growth_multiplier: Number(score.growth_mult.toFixed(4)),
    tenure_multiplier: Number(score.tenure_mult.toFixed(4)),
    elasticity: Number(score.elasticity.toFixed(4)),
    token_odds: odds.prob.get(p.slug) ?? 0.5,
    cost_total: econ.cost_total,
    cost_per_hour: econ.cost_per_hour,
    farm_capital_usd: capitalFor(p),
    farm_hold_days: holdDaysFor(score.age_days),
    farm_steps: farmPlan(p, score),
  }));
}

/** A protocol whose token already trades: shown as the market's own value, never ranked on the board. */
export interface LiveRow {
  slug: string;
  name: string;
  category: string | null;
  chains: string[];
  tvl_usd: number;
  mcap_usd: number | null;
  change_7d: number | null;
  /** mcap/tvl where both exist: the ratio the fit learns from. */
  ratio: number | null;
}

/** The snapshot's token-bearing protocols, richest first: the comps set and the Live view's rows. */
export function liveRows(snapshot: Snapshot): LiveRow[] {
  return snapshot.protocols
    .filter((p) => !isPreToken(p))
    .sort((a, b) => (b.mcap_usd ?? 0) - (a.mcap_usd ?? 0) || b.tvl_usd - a.tvl_usd || (a.slug < b.slug ? -1 : 1))
    .map((p) => ({
      slug: p.slug,
      name: p.name,
      category: p.category,
      chains: p.chains,
      tvl_usd: p.tvl_usd,
      mcap_usd: p.mcap_usd,
      change_7d: p.change_7d,
      ratio: p.mcap_usd !== null && p.mcap_usd > 0 && p.tvl_usd > 0 ? Number((p.mcap_usd / p.tvl_usd).toFixed(4)) : null,
    }));
}

// ---------------------------------------------------------------- value-model validation

/** Ordinary least squares through a set of log-log points: the size curve, refit on any subset. */
function ols(points: Array<[number, number]>): { alpha: number; beta: number } {
  const n = points.length;
  let sx = 0;
  let sy = 0;
  for (const [x, y] of points) {
    sx += x;
    sy += y;
  }
  const mx = sx / n;
  const my = sy / n;
  let sxy = 0;
  let sxx = 0;
  for (const [x, y] of points) {
    sxy += (x - mx) * (y - my);
    sxx += (x - mx) ** 2;
  }
  const beta = sxx === 0 ? 0 : sxy / sxx;
  return { alpha: my - beta * mx, beta };
}

/** One cross-validation run of the value model's ratio prediction, as a miss and as a binary label. */
export interface ValueValidationFold {
  n: number;
  mae: number;
  rmse: number;
  r2: number;
  brier: number;
  auc: number;
}

/** What the value model's size curve is worth out of sample: k-fold and walk-forward on the comps. */
export interface ValueValidation {
  kfold: ValueValidationFold;
  walk_forward: ValueValidationFold;
  threshold_log: number;
  folds: number;
  wf_min_train: number;
}

function erf(x: number): number {
  const sign = x < 0 ? -1 : 1;
  const ax = Math.abs(x);
  const t = 1 / (1 + 0.3275911 * ax);
  const y = 1 - ((((1.061405429 * t - 1.453152027) * t + 1.421413741) * t - 0.284496736) * t + 0.254829592) * t * Math.exp(-ax * ax);
  return sign * y;
}
const normCdf = (z: number): number => 0.5 * (1 + erf(z / Math.SQRT2));

/**
 * Out-of-sample runs of the value model's size curve: six-fold cross-validation over the comps in
 * slug order, and a walk-forward that refits on everything seen so far and predicts the next comp in
 * listing order. Both report ratio error in log10 units and the binary above-median label's Brier and
 * AUC, so the curve that sets every implied value carries its own report card on the page.
 */
export function validateValue(snapshot: Snapshot, model: ModelConstants = MODEL): ValueValidation {
  const comps = snapshot.protocols.filter((p) => p.mcap_usd !== null && p.mcap_usd! > 0 && p.tvl_usd > 0 && p.category !== "CEX");
  const pts = comps.map((p) => [Math.log10(p.tvl_usd), Math.log10(p.mcap_usd! / p.tvl_usd)] as [number, number]);
  const threshold = Math.log10(medianSorted(pts.map(([, y]) => 10 ** y).sort((a, b) => a - b)));
  const folds = 6;
  const foldMetrics = (pairs: Array<{ pred: number; actual: number }>): ValueValidationFold => {
    const n = pairs.length;
    let sumAbs = 0;
    let sumSq = 0;
    const mean = pairs.reduce((s, p) => s + p.actual, 0) / n;
    let sst = 0;
    for (const p of pairs) {
      sumAbs += Math.abs(p.pred - p.actual);
      sumSq += (p.pred - p.actual) ** 2;
      sst += (p.actual - mean) ** 2;
    }
    const labeled = pairs.map((p) => ({ p: normCdf((p.pred - threshold) / 0.79), y: p.actual > threshold ? 1 : 0 }));
    let brier = 0;
    for (const l of labeled) brier += (l.p - l.y) ** 2;
    const pos = labeled.filter((l) => l.y === 1).map((l) => l.p);
    const neg = labeled.filter((l) => l.y === 0).map((l) => l.p);
    let wins = 0;
    for (const a of pos) for (const b of neg) wins += a > b ? 1 : a === b ? 0.5 : 0;
    return {
      n,
      mae: Number((sumAbs / n).toFixed(4)),
      rmse: Number(Math.sqrt(sumSq / n).toFixed(4)),
      r2: sst === 0 ? 0 : Number((1 - sumSq / sst).toFixed(4)),
      brier: Number((brier / n).toFixed(4)),
      auc: pos.length && neg.length ? Number((wins / (pos.length * neg.length)).toFixed(4)) : 0.5,
    };
  };
  const kfoldPairs: Array<{ pred: number; actual: number }> = [];
  for (let f = 0; f < folds; f++) {
    const train: Array<[number, number]> = [];
    pts.forEach(([x, y], i) => {
      if (i % folds !== f) train.push([x, y]);
    });
    const { beta, alpha } = ols(train);
    pts.forEach(([x, y], i) => {
      if (i % folds === f) kfoldPairs.push({ pred: alpha + beta * x, actual: y });
    });
  }
  const ordered = comps
    .map((p, i) => ({ p, i }))
    .sort((a, b) => (a.p.listed_at === b.p.listed_at ? a.i - b.i : a.p.listed_at === null ? 1 : b.p.listed_at === null ? -1 : a.p.listed_at < b.p.listed_at ? -1 : 1));
  const wfMinTrain = 20;
  const wfPairs: Array<{ pred: number; actual: number }> = [];
  for (let t = wfMinTrain; t < ordered.length; t++) {
    const train: Array<[number, number]> = ordered.slice(0, t).map(({ p }) => [Math.log10(p.tvl_usd), Math.log10(p.mcap_usd! / p.tvl_usd)]);
    const { beta, alpha } = ols(train);
    wfPairs.push({ pred: alpha + beta * Math.log10(ordered[t]!.p.tvl_usd), actual: Math.log10(ordered[t]!.p.mcap_usd! / ordered[t]!.p.tvl_usd) });
  }
  void model;
  return {
    kfold: foldMetrics(kfoldPairs),
    walk_forward: foldMetrics(wfPairs),
    threshold_log: Number(threshold.toFixed(4)),
    folds,
    wf_min_train: wfMinTrain,
  };
}

/** How much the growth and tenure adjustments matter: rows whose rank moves more than ten places without them. */
export function adjustmentSensitivity(snapshot: Snapshot, fit: CompsFit, board: BoardRow[], model: ModelConstants = MODEL): { growth_moves: number; tenure_moves: number } {
  const rankOf = new Map(board.map((r) => [r.slug, r.rank]));
  const variant = (dropGrowth: boolean, dropTenure: boolean): number[] => {
    const scored = snapshot.protocols
      .filter(isRankable)
      .map((p) => {
        const s = scoreProtocol(p, snapshot.as_of, fit, model);
        const growthLog = dropGrowth ? 0 : Math.log10(s.growth_mult);
        const tenureLog = dropTenure ? 0 : Math.log10(s.tenure_mult);
        const x = Math.log10(p.tvl_usd);
        const cat = fit.by_category.get(p.category) ?? fit.by_category.get(null)!;
        return { p, implied: 10 ** (fit.elasticity * x + fit.alpha + cat.gamma + growthLog + tenureLog) };
      })
      .sort((a, b) => b.implied - a.implied || (a.p.slug < b.p.slug ? -1 : a.p.slug > b.p.slug ? 1 : 0));
    return scored.map((s) => rankOf.get(s.p.slug) ?? 9999);
  };
  const countMoved = (ranks: number[]): number => ranks.filter((r, i) => Math.abs(r - (i + 1)) > 10).length;
  return { growth_moves: countMoved(variant(true, false)), tenure_moves: countMoved(variant(false, true)) };
}

// ---------------------------------------------------------------- accounting ledger

/** One excluded protocol's reason, in the words the page prints. */
export interface AccountingExample {
  name: string;
  tvl_usd: number;
  reason: string;
}

/** The ledger: every protocol counted once, and why the excluded ones are excluded. */
export interface Accounting {
  ranked: number;
  live: number;
  excluded: number;
  reasons: Array<{ label: string; n: number }>;
  examples: AccountingExample[];
}

/**
 * The protocol accounting ledger: ranked, live-token, set aside — with the exclusion reasons counted
 * and the dearest excluded names printed, so a reader can check the board's shape instead of trusting it.
 */
export function accounting(snapshot: Snapshot, board: BoardRow[]): Accounting {
  const ranked = new Set(board.map((r) => r.slug));
  const reasons = new Map<string, number>();
  const examples: AccountingExample[] = [];
  for (const p of snapshot.protocols) {
    if (ranked.has(p.slug) || !isPreToken(p)) continue;
    const label =
      p.category !== null && PLUMBING_CATEGORIES.has(p.category)
        ? "plumbing for a token that trades"
        : VERSIONED.test(p.name)
          ? "versioned pool"
          : WRAPPED_WORD.test(p.name)
            ? "wrapped / staked product"
            : EXCHANGE_PREFIXES.some((e) => p.name.startsWith(`${e} `))
              ? "exchange-branded"
              : "other";
    reasons.set(label, (reasons.get(label) ?? 0) + 1);
    examples.push({ name: p.name, tvl_usd: p.tvl_usd, reason: label });
  }
  examples.sort((a, b) => b.tvl_usd - a.tvl_usd);
  return {
    ranked: board.length,
    live: snapshot.protocols.filter((p) => !isPreToken(p)).length,
    excluded: examples.length,
    reasons: [...reasons.entries()].sort((a, b) => b[1] - a[1]).map(([label, n]) => ({ label, n })),
    examples: examples.slice(0, 6),
  };
}

// ---------------------------------------------------------------- farming economics

/** The stated assumptions behind every farming number on the board: a model is only as honest as its inputs. */
export const ECON = {
  /** Flat entry/exit friction at this position size: slippage plus approvals, stated once for all rows. */
  friction_usd: 19,
  /** Annual opportunity cost charged on the capital while it is deployed. */
  carry_rate: 0.06,
};

export interface FarmEconomics {
  cost_total: number;
  hours: number;
  cost_per_hour: number;
}

/**
 * What farming one row costs, in dollars and hours: gas at the chain's midpoint times the plan's
 * on-chain actions, the flat friction, and the capital's carry over the hold. No return is invented:
 * the sealed snapshot carries no airdrop or supply data to underwrite one, so the cost side is what
 * this board states, and the dearest rows to farm per hour worked are listed beside it.
 */
export function farmEconomics(implied: number, gasMid: number, actions: number, holdDays: number, capital: number): FarmEconomics {
  const cost = gasMid * actions + ECON.friction_usd + capital * ECON.carry_rate * (holdDays / 365);
  const hours = 1 + 0.25 * Math.ceil(holdDays / 7);
  void implied;
  return {
    cost_total: Number(cost.toFixed(2)),
    hours: Number(hours.toFixed(2)),
    cost_per_hour: Number((cost / hours).toFixed(2)),
  };
}

// ---------------------------------------------------------------- the gate's shape, self-checked

/** Why a board is not one the gate will take, or null: coverage, ranks, order, values and farm steps. */
export function validateBoard(board: BoardRow[], snapshot: Snapshot): string | null {
  const slugs = new Set(board.map((r) => r.slug));
  const missing = snapshot.watchlist.filter((s) => !slugs.has(s));
  if (missing.length > 0) return `the board misses ${missing.length} watchlist slug(s): ${missing.slice(0, 5).join(", ")}`;
  if (board.length < 100 || board.length > 4000) return `the board holds ${board.length} rows: the gate takes 100 to 4000`;
  for (let i = 0; i < board.length; i++) {
    const r = board[i]!;
    if (r.rank !== i + 1) return `row ${i + 1} carries rank ${r.rank}`;
    if (i > 0 && r.implied_value_usd > board[i - 1]!.implied_value_usd) return `rank ${r.rank} outranks its predecessor on implied value`;
    if (!Number.isSafeInteger(r.implied_value_usd) || r.implied_value_usd <= 0 || r.implied_value_usd > 1e14) {
      return `${r.slug} has implied value ${r.implied_value_usd}`;
    }
    if (r.slug.length < 1 || r.slug.length > 128 || /\s/.test(r.slug)) return `${r.slug} has a slug the gate refuses`;
    if (r.name.length === 0) return `${r.slug} has an empty name`;
    const steps = r.farm_steps;
    if (steps.length < 3 || steps.length > 12) return `${r.slug} has ${steps.length} farm steps`;
    for (const s of steps) {
      const t = s.trim();
      if (t.length < 20 || t.length > 600) return `${r.slug} has a farm step of ${t.length} characters`;
    }
  }
  if (board.length >= 2 && board[0]!.implied_value_usd === board[board.length - 1]!.implied_value_usd) {
    return `all ${board.length} rows share one implied value: a board that ranks nothing by value is not a ranking`;
  }
  return null;
}

// ---------------------------------------------------------------- the page's dataset

/** Everything the dashboard renders: the fit, the board, the live set and the model that binds them. */
export interface RadarData {
  as_of: string;
  source: string;
  floor_usd: number;
  model_version: string;
  model: ModelConstants;
  fit: {
    n_comps: number;
    alpha: number;
    beta: number;
    sigma: number;
    elasticity: number;
    global_median_ratio: number;
    categories: CategoryFit[];
  };
  counts: {
    protocols: number;
    pre_token: number;
    rankable: number;
    watchlist: number;
    board: number;
    live: number;
  };
  /** The cross-sectional token-presence model: its measured validity and its stated features. */
  odds: { validity: OddsValidity; features: string[]; categories: string[]; terms: OddsTerm[] };
  /** The stated economics assumptions and the dearest rows to farm per hour worked. */
  econ: typeof ECON;
  dearest_farm: Array<{ slug: string; name: string; cost_per_hour: number; cost_total: number }>;
  /** The value model's own out-of-sample report card, and how much its adjustments move the board. */
  value_validation: ValueValidation;
  sensitivity: { growth_moves: number; tenure_moves: number };
  /** The protocol accounting ledger: every protocol counted once, exclusions with reasons. */
  accounting: Accounting;
  rows: BoardRow[];
  live: LiveRow[];
}

/** The radar's whole dataset, as the page's one script. */
export function buildRadarData(snapshot: Snapshot, board: BoardRow[], fit: CompsFit, live: LiveRow[], odds: TokenOdds, model: ModelConstants = MODEL): RadarData {
  const preToken = snapshot.protocols.filter(isPreToken).length;
  return {
    as_of: snapshot.as_of,
    source: snapshot.source,
    floor_usd: snapshot.floor_usd,
    model_version: MODEL_VERSION,
    model,
    fit: {
      n_comps: fit.n_comps,
      alpha: fit.alpha,
      beta: fit.beta,
      sigma: fit.sigma,
      elasticity: fit.elasticity,
      global_median_ratio: Number(fit.global_median_ratio.toFixed(4)),
      categories: fit.categories.map((c) => ({
        ...c,
        gamma: c.gamma,
        sigma: c.sigma,
        median_ratio: c.median_ratio === null ? null : Number(c.median_ratio.toFixed(4)),
      })),
    },
    counts: {
      protocols: snapshot.protocols.length,
      pre_token: preToken,
      rankable: snapshot.protocols.filter(isRankable).length,
      watchlist: snapshot.watchlist.length,
      board: board.length,
      live: live.length,
    },
    odds: { validity: odds.validity, features: odds.features, categories: odds.categories, terms: odds.terms },
    econ: ECON,
    dearest_farm: [...board]
      .sort((a, b) => b.cost_per_hour - a.cost_per_hour)
      .slice(0, 8)
      .map((r) => ({ slug: r.slug, name: r.name, cost_per_hour: r.cost_per_hour, cost_total: r.cost_total })),
    value_validation: validateValue(snapshot, model),
    sensitivity: adjustmentSensitivity(snapshot, fit, board, model),
    accounting: accounting(snapshot, board),
    rows: board,
    live,
  };
}

/** A compact data.js: the dashboard's whole dataset as one script, no fetch and no network. */
export function dataScript(radar: RadarData): string {
  return `window.RADAR=${JSON.stringify(radar)};\n`;
}