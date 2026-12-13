import type { Bar, TimeWarpMode } from './types.ts';

export interface SeriesMetrics {
  /** Rolling normalized Shannon entropy in [0, 1] per bar */
  entropy: Float64Array;
  /** Relative volume weight per bar */
  volumeWeight: Float64Array;
  /** Information/negentropy + volatility weight per bar */
  entropyWeight: Float64Array;
  /** 20-period Exponential Moving Average */
  ema20: Float64Array;
  /** Cumulative VWAP */
  vwap: Float64Array;
  /** Local rolling return volatility (std dev of log returns) */
  localVol: Float64Array;
  /** Mean return volatility across series */
  meanVol: number;
  /** Exact causal accumulators at bar n-1 and n-2 for bit-identical O(1) tail updates */
  _tail: {
    cumPV: number;
    cumV: number;
    prevCumPV: number;
    prevCumV: number;
    causalAvgVol: number;
    causalAvgTR: number;
    prevCausalAvgVol: number;
    prevCausalAvgTR: number;
    volSum: number;
    prevVolSum: number;
  };
}

const LOG2_5 = Math.log2(5);

/**
 * Compute information-theoretic and technical metrics in O(N) passes.
 * 100% pure math, zero DOM, Flutter/Dart-portable.
 */
export function computeSeriesMetrics(bars: readonly Bar[], rawWindow = 18): SeriesMetrics {
  const entropyWindow = Math.max(4, Math.floor(Number.isFinite(rawWindow) ? rawWindow : 18));
  const n = bars.length;
  const entropy = new Float64Array(n);
  const volumeWeight = new Float64Array(n);
  const entropyWeight = new Float64Array(n);
  const ema20 = new Float64Array(n);
  const vwap = new Float64Array(n);
  const localVol = new Float64Array(n);

  const emptyTail = {
    cumPV: 0,
    cumV: 0,
    prevCumPV: 0,
    prevCumV: 0,
    causalAvgVol: 0,
    causalAvgTR: 0,
    prevCausalAvgVol: 0,
    prevCausalAvgTR: 0,
    volSum: 0,
    prevVolSum: 0,
  };

  if (n === 0) {
    return { entropy, volumeWeight, entropyWeight, ema20, vwap, localVol, meanVol: 0.002, _tail: emptyTail };
  }

  // 1. Log returns, true range, EMA20, VWAP, and causal rolling volume/TR baselines
  const returns = new Float64Array(n);
  const trueRangePct = new Float64Array(n);
  const causalAvgVol = new Float64Array(n);
  const causalAvgTR = new Float64Array(n);
  let cumPV = 0;
  let cumV = 0;
  let prevCumPV = 0;
  let prevCumV = 0;
  const k = 2 / (20 + 1);
  const baseAlpha = 2 / (50 + 1); // Causal ~50-bar EMA baseline (historical weights never shift retroactively)
  const PRICE_FLOOR = 1e-18;

  for (let i = 0; i < n; i++) {
    if (i === n - 1) {
      prevCumPV = cumPV;
      prevCumV = cumV;
    }
    const b = bars[i];
    const close = Math.max(PRICE_FLOOR, Number.isFinite(b.close) ? b.close : PRICE_FLOOR);
    const high = Math.max(close, Number.isFinite(b.high) ? b.high : close);
    const low = Math.max(PRICE_FLOOR, Math.min(close, Number.isFinite(b.low) ? b.low : close));
    const vol = Number.isFinite(b.volume) && b.volume > 0 ? b.volume : 0;

    const typical = (high + low + close) / 3;
    if (Number.isFinite(cumPV + typical * vol) && Number.isFinite(cumV + vol)) {
      cumPV += typical * vol;
      cumV += vol;
    }
    vwap[i] = cumV > 0 ? cumPV / cumV : close;

    if (i === 0) {
      ema20[i] = close;
      returns[i] = 0;
      trueRangePct[i] = (high - low) / close;
      causalAvgVol[i] = vol;
      causalAvgTR[i] = trueRangePct[i];
    } else {
      const prevClose = Math.max(
        PRICE_FLOOR,
        Number.isFinite(bars[i - 1].close) ? bars[i - 1].close : close
      );
      ema20[i] = close * k + ema20[i - 1] * (1 - k);
      returns[i] = Math.log(close / prevClose);
      const tr = Math.max(high - low, Math.abs(high - prevClose), Math.abs(low - prevClose));
      trueRangePct[i] = tr / prevClose;
      causalAvgVol[i] = vol * baseAlpha + causalAvgVol[i - 1] * (1 - baseAlpha);
      causalAvgTR[i] = trueRangePct[i] * baseAlpha + causalAvgTR[i - 1] * (1 - baseAlpha);
    }
  }

  // 2. Causal rolling std dev of preceding returns (avoids spike self-contamination)
  let volSum = 0;
  for (let i = 0; i < n; i++) {
    const endIdx = i >= 2 ? i - 1 : i;
    const start = Math.max(1, endIdx - entropyWindow + 1);
    const count = endIdx - start + 1;
    if (count < 2) {
      localVol[i] = Math.max(1e-5, causalAvgTR[i] * 0.5);
    } else {
      let mean = 0;
      for (let j = start; j <= endIdx; j++) mean += returns[j];
      mean /= count;
      let variance = 0;
      for (let j = start; j <= endIdx; j++) {
        const d = returns[j] - mean;
        variance += d * d;
      }
      localVol[i] = Math.max(1e-5, Math.sqrt(variance / count));
    }
    volSum += localVol[i];
  }
  const meanVol = Math.max(1e-5, volSum / n);

  // 3. Rolling 5-state Shannon Entropy H_t in [0, 1]
  const counts = new Int32Array(5);
  const symbols = new Uint8Array(n);

  for (let i = 0; i < n; i++) {
    const sigma = Math.max(1e-5, localVol[i]);
    const r = Number.isFinite(returns[i]) ? returns[i] : 0;
    const z = r / sigma;
    let sym = 2;
    if (z < -0.85) sym = 0;
    else if (z < -0.22) sym = 1;
    else if (z <= 0.22) sym = 2;
    else if (z <= 0.85) sym = 3;
    else sym = 4;
    symbols[i] = sym;
  }

  for (let i = 0; i < n; i++) {
    counts[symbols[i]]++;
    if (i >= entropyWindow) {
      counts[symbols[i - entropyWindow]]--;
    }
    const winLen = Math.min(i + 1, entropyWindow);
    let h = 0;
    for (let s = 0; s < 5; s++) {
      if (counts[s] > 0) {
        const p = counts[s] / winLen;
        h -= p * Math.log2(p);
      }
    }
    // Finite-sample blend for early bars + dead-flat market guard
    const isDeadFlat = causalAvgTR[i] <= 1e-12 && Math.abs(returns[i]) <= 1e-12;
    let normH = Math.max(0, Math.min(1, h / LOG2_5));
    if (winLen < 6) {
      const trust = winLen / 6;
      normH = normH * trust + 0.5 * (1 - trust);
    }
    if (isDeadFlat) normH = 1;
    entropy[i] = normH;

    // Causal volume-weighted warp factor (zero-volume series stays neutral 1.0)
    if (causalAvgVol[i] <= 1e-12) {
      volumeWeight[i] = 1;
    } else {
      const safeVol = Number.isFinite(bars[i].volume) && bars[i].volume > 0 ? bars[i].volume : 0;
      const relVol = safeVol / causalAvgVol[i];
      volumeWeight[i] = clamp(0.35 + 0.65 * Math.sqrt(Math.max(0.05, relVol)), 0.35, 2.75);
    }

    // Causal entropy/information-weighted warp factor
    if (isDeadFlat) {
      entropyWeight[i] = 0.5;
    } else {
      const negentropy = 1 - normH;
      const relTR = causalAvgTR[i] > 1e-12 ? trueRangePct[i] / causalAvgTR[i] : 1;
      const infoScore = 0.45 * (0.4 + 1.6 * negentropy) + 0.55 * Math.sqrt(Math.max(0.05, relTR));
      entropyWeight[i] = clamp(infoScore, 0.32, 2.85);
    }
  }

  return {
    entropy,
    volumeWeight,
    entropyWeight,
    ema20,
    vwap,
    localVol,
    meanVol,
    _tail: {
      cumPV,
      cumV,
      prevCumPV,
      prevCumV,
      causalAvgVol: causalAvgVol[n - 1] ?? 0,
      causalAvgTR: causalAvgTR[n - 1] ?? 0,
      prevCausalAvgVol: n > 1 ? causalAvgVol[n - 2] : 0,
      prevCausalAvgTR: n > 1 ? causalAvgTR[n - 2] : 0,
      volSum,
      prevVolSum: n > 1 ? volSum - localVol[n - 1] : 0,
    },
  };
}

/**
 * O(1) incremental tail update for live `updated` / `appended` ticks on large series (e.g. 50k bars).
 * Uses exact causal EMA/VWAP accumulators from `_tail` for bit-identical parity with `computeSeriesMetrics`.
 */
export function updateSeriesMetricsTail(
  bars: readonly Bar[],
  prev: SeriesMetrics,
  entropyWindow = 18
): SeriesMetrics | null {
  const n = bars.length;
  const prevN = prev.entropy.length;
  if (n <= 1 || prevN === 0 || (n !== prevN && n !== prevN + 1)) {
    return null;
  }

  const win = Math.max(4, Math.floor(entropyWindow));
  const idx = n - 1;
  const isAppend = n === prevN + 1;
  const PRICE_FLOOR = 1e-18;
  const k = 2 / (20 + 1);
  const baseAlpha = 2 / (50 + 1);

  const grow = (arr: Float64Array): Float64Array => {
    if (!isAppend) return arr;
    const next = new Float64Array(n);
    next.set(arr);
    return next;
  };

  const entropy = grow(prev.entropy);
  const volumeWeight = grow(prev.volumeWeight);
  const entropyWeight = grow(prev.entropyWeight);
  const ema20 = grow(prev.ema20);
  const vwap = grow(prev.vwap);
  const localVol = grow(prev.localVol);

  const b = bars[idx];
  const close = Math.max(PRICE_FLOOR, Number.isFinite(b.close) ? b.close : PRICE_FLOOR);
  const high = Math.max(close, Number.isFinite(b.high) ? b.high : close);
  const low = Math.max(PRICE_FLOOR, Math.min(close, Number.isFinite(b.low) ? b.low : close));
  const vol = Number.isFinite(b.volume) && b.volume > 0 ? b.volume : 0;
  const prevClose = Math.max(
    PRICE_FLOOR,
    Number.isFinite(bars[idx - 1].close) ? bars[idx - 1].close : close
  );

  // Base accumulators from bar idx - 1 (prev._tail.cum* on append, prev._tail.prevCum* on intra-bar update)
  const baseCumPV = isAppend ? prev._tail.cumPV : prev._tail.prevCumPV;
  const baseCumV = isAppend ? prev._tail.cumV : prev._tail.prevCumV;
  const baseAvgVol = isAppend ? prev._tail.causalAvgVol : prev._tail.prevCausalAvgVol;
  const baseAvgTR = isAppend ? prev._tail.causalAvgTR : prev._tail.prevCausalAvgTR;
  const baseVolSum = isAppend ? prev._tail.volSum : prev._tail.prevVolSum;

  const typical = (high + low + close) / 3;
  const nextCumPV =
    Number.isFinite(baseCumPV + typical * vol) && Number.isFinite(baseCumV + vol)
      ? baseCumPV + typical * vol
      : baseCumPV;
  const nextCumV =
    Number.isFinite(baseCumPV + typical * vol) && Number.isFinite(baseCumV + vol)
      ? baseCumV + vol
      : baseCumV;

  vwap[idx] = nextCumV > 0 ? nextCumPV / nextCumV : close;
  ema20[idx] = close * k + ema20[idx - 1] * (1 - k);

  const tr = Math.max(high - low, Math.abs(high - prevClose), Math.abs(low - prevClose));
  const trPct = tr / prevClose;
  const nextAvgVol = vol * baseAlpha + baseAvgVol * (1 - baseAlpha);
  const nextAvgTR = trPct * baseAlpha + baseAvgTR * (1 - baseAlpha);

  // Causal localVol over preceding `win` bars [start..idx-1]
  const endV = idx >= 2 ? idx - 1 : idx;
  const startV = Math.max(1, endV - win + 1);
  const countV = endV - startV + 1;
  if (countV < 2) {
    localVol[idx] = Math.max(1e-5, nextAvgTR * 0.5);
  } else {
    let mean = 0;
    const retWin = new Float64Array(countV);
    for (let j = 0; j < countV; j++) {
      const bi = startV + j;
      const c1 = Math.max(PRICE_FLOOR, Number.isFinite(bars[bi].close) ? bars[bi].close : PRICE_FLOOR);
      const c0 = Math.max(PRICE_FLOOR, Number.isFinite(bars[bi - 1].close) ? bars[bi - 1].close : c1);
      const r = Math.log(c1 / c0);
      retWin[j] = r;
      mean += r;
    }
    mean /= countV;
    let vSum = 0;
    for (let j = 0; j < countV; j++) {
      const d = retWin[j] - mean;
      vSum += d * d;
    }
    localVol[idx] = Math.max(1e-5, Math.sqrt(vSum / countV));
  }

  const nextVolSum = baseVolSum + localVol[idx];
  const meanVol = Math.max(1e-5, nextVolSum / n);

  // Rolling 5-state Shannon entropy over [idx - win + 1 .. idx]
  const counts = new Int32Array(5);
  const winStart = Math.max(0, idx - win + 1);
  const winLen = idx - winStart + 1;
  for (let j = winStart; j <= idx; j++) {
    const c1 = Math.max(PRICE_FLOOR, Number.isFinite(bars[j].close) ? bars[j].close : PRICE_FLOOR);
    const r =
      j > 0
        ? Math.log(c1 / Math.max(PRICE_FLOOR, Number.isFinite(bars[j - 1].close) ? bars[j - 1].close : c1))
        : 0;
    const sig = Math.max(1e-5, localVol[j] ?? meanVol);
    const z = (Number.isFinite(r) ? r : 0) / sig;
    let sym = 2;
    if (z < -0.85) sym = 0;
    else if (z < -0.22) sym = 1;
    else if (z <= 0.22) sym = 2;
    else if (z <= 0.85) sym = 3;
    else sym = 4;
    counts[sym]++;
  }

  let h = 0;
  for (let s = 0; s < 5; s++) {
    if (counts[s] > 0) {
      const p = counts[s] / winLen;
      h -= p * Math.log2(p);
    }
  }

  const lastRet = Math.log(close / prevClose);
  const isDeadFlat = nextAvgTR <= 1e-12 && Math.abs(lastRet) <= 1e-12;
  let normH = Math.max(0, Math.min(1, h / LOG2_5));
  if (winLen < 6) {
    const trust = winLen / 6;
    normH = normH * trust + 0.5 * (1 - trust);
  }
  if (isDeadFlat) normH = 1;
  entropy[idx] = normH;

  if (nextAvgVol <= 1e-12) {
    volumeWeight[idx] = 1;
  } else {
    volumeWeight[idx] = clamp(0.35 + 0.65 * Math.sqrt(Math.max(0.05, vol / nextAvgVol)), 0.35, 2.75);
  }

  if (isDeadFlat) {
    entropyWeight[idx] = 0.5;
  } else {
    const relTR = nextAvgTR > 1e-12 ? trPct / nextAvgTR : 1;
    const infoScore = 0.45 * (0.4 + 1.6 * (1 - normH)) + 0.55 * Math.sqrt(Math.max(0.05, relTR));
    entropyWeight[idx] = clamp(infoScore, 0.32, 2.85);
  }

  return {
    entropy,
    volumeWeight,
    entropyWeight,
    ema20,
    vwap,
    localVol,
    meanVol,
    _tail: {
      cumPV: nextCumPV,
      cumV: nextCumV,
      prevCumPV: baseCumPV,
      prevCumV: baseCumV,
      causalAvgVol: nextAvgVol,
      causalAvgTR: nextAvgTR,
      prevCausalAvgVol: baseAvgVol,
      prevCausalAvgTR: baseAvgTR,
      volSum: nextVolSum,
      prevVolSum: baseVolSum,
    },
  };
}

/**
 * Returns the active per-bar logical width array for the Elastic Time-Warp Axis.
 */
export function buildWarpWeights(
  metrics: SeriesMetrics,
  mode: TimeWarpMode,
  strength: number
): Float64Array {
  const n = metrics.entropy.length;
  const weights = new Float64Array(n);
  const t = clamp(strength, 0, 1);

  if (mode === 'clock' || t <= 0.001) {
    weights.fill(1);
    return weights;
  }

  const src = mode === 'volume' ? metrics.volumeWeight : metrics.entropyWeight;
  for (let i = 0; i < n; i++) {
    weights[i] = 1 + (src[i] - 1) * t;
  }
  return weights;
}

function clamp(v: number, lo: number, hi: number): number {
  return v < lo ? lo : v > hi ? hi : v;
}
