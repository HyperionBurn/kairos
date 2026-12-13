import type { SeriesMetrics } from './entropy.ts';
import type { AnalogMatch, Bar, DensityCell, QuantumFieldResult } from './types.ts';

export interface QuantumFieldOptions {
  /** Number of bars in the pattern query window (default 16) */
  windowSize?: number;
  /** Number of future bars to project (default 20) */
  horizon?: number;
  /** Max historical analog twins to retain (default 5) */
  maxMatches?: number;
  /** Optional custom query range [start, end] inclusive; defaults to live tail */
  queryStart?: number;
  queryEnd?: number;
}

/**
 * Computes the Live Pattern Echo (historical structural analogs) and the
 * 2D Entropy-Modulated Probability Density Field Ψ(t, p) across future whitespace.
 *
 * Pure math — zero DOM, zero external dependencies, Dart/Flutter-portable.
 */
export function computeQuantumField(
  bars: readonly Bar[],
  metrics: SeriesMetrics,
  options: QuantumFieldOptions = {}
): QuantumFieldResult | null {
  const n = bars.length;
  const horizon = Math.max(1, Math.min(60, Math.floor(options.horizon ?? 20)));
  const maxMatches = Math.max(1, Math.min(10, Math.floor(options.maxMatches ?? 5)));
  if (n < 30) return null;

  const queryEnd = options.queryEnd !== undefined ? clampInt(options.queryEnd, 5, n - 1) : n - 1;
  const desiredWin =
    options.queryStart !== undefined
      ? clampInt(queryEnd - options.queryStart + 1, 6, 40)
      : options.windowSize ?? 16;
  const windowSize = Math.min(desiredWin, queryEnd + 1);
  const queryStart = queryEnd - windowSize + 1;

  if (windowSize < 6) return null;

  const PRICE_FLOOR = 1e-18;
  // 1. Z-normalize query pattern on log-returns (scale-invariant & avoids false monotonic-ramp matches)
  const retLen = windowSize - 1;
  const qNorm = new Float64Array(retLen);
  let qMean = 0;
  for (let k = 0; k < retLen; k++) {
    const r = Math.log(
      Math.max(PRICE_FLOOR, bars[queryStart + k + 1].close) /
        Math.max(PRICE_FLOOR, bars[queryStart + k].close)
    );
    qNorm[k] = r;
    qMean += r;
  }
  qMean /= retLen;
  let qVar = 0;
  for (let k = 0; k < retLen; k++) {
    const d = qNorm[k] - qMean;
    qNorm[k] = d;
    qVar += d * d;
  }
  const qStd = Math.sqrt(qVar);

  const anchorIndex = n - 1;
  const anchorPrice = Math.max(PRICE_FLOOR, bars[anchorIndex].close);
  const currentEntropy = metrics.entropy[anchorIndex] ?? 0.5;
  const localSigma = Math.max(metrics.localVol[anchorIndex] ?? metrics.meanVol, 0.0005);

  const regime: QuantumFieldResult['regime'] =
    currentEntropy < 0.48 ? 'coherent' : currentEntropy < 0.72 ? 'transitional' : 'chaotic';

  // 2. Sliding-window Pearson similarity search on log-returns (bounded lookback for <1.5ms live ticks)
  const candidates: Array<{ start: number; sim: number }> = [];
  const maxCandidateEnd = n - horizon - 1;
  const searchStart = Math.max(0, maxCandidateEnd - 1500);
  const cBuf = new Float64Array(retLen);

  if (qStd > 1e-15 && maxCandidateEnd >= windowSize - 1) {
    for (let s = searchStart; s + windowSize - 1 <= maxCandidateEnd; s++) {
      const e = s + windowSize - 1;
      if (e >= queryStart - 2 && s <= queryEnd + 2) continue;

      let cMean = 0;
      for (let k = 0; k < retLen; k++) {
        const r = Math.log(
          Math.max(PRICE_FLOOR, bars[s + k + 1].close) / Math.max(PRICE_FLOOR, bars[s + k].close)
        );
        cBuf[k] = r;
        cMean += r;
      }
      cMean /= retLen;

      let dot = 0;
      let cVar = 0;
      for (let k = 0; k < retLen; k++) {
        const d = cBuf[k] - cMean;
        dot += d * qNorm[k];
        cVar += d * d;
      }
      if (cVar <= 1e-30) continue;
      const sim = Math.max(-1, Math.min(1, dot / (qStd * Math.sqrt(cVar))));
      if (sim > 0.45) {
        candidates.push({ start: s, sim });
      }
    }
  }

  candidates.sort((a, b) => b.sim - a.sim);

  // Non-maximum suppression so matches come from distinct historical episodes
  const matches: AnalogMatch[] = [];
  const minSeparation = Math.max(4, Math.floor(windowSize * 0.65));

  for (let i = 0; i < candidates.length && matches.length < maxMatches; i++) {
    const c = candidates[i];
    let overlaps = false;
    for (let j = 0; j < matches.length; j++) {
      if (Math.abs(matches[j].startIndex - c.start) < minSeparation) {
        overlaps = true;
        break;
      }
    }
    if (overlaps) continue;

    const endIdx = c.start + windowSize - 1;
    const baseClose = Math.max(1e-9, bars[endIdx].close);
    const futureReturns: number[] = [];
    const projectedPrices: number[] = [];
    for (let step = 1; step <= horizon; step++) {
      const targetBar = bars[endIdx + step];
      const ret = (targetBar.close - baseClose) / baseClose;
      futureReturns.push(ret);
      projectedPrices.push(anchorPrice * (1 + ret));
    }
    matches.push({
      startIndex: c.start,
      endIndex: endIdx,
      similarity: c.sim,
      futureReturns,
      projectedPrices,
      outcomePercent: (futureReturns[futureReturns.length - 1] ?? 0) * 100,
      time: bars[c.start].time,
    });
  }

  // 3. Build 2D Entropy-Modulated Probability Density Field Ψ(t, p)
  // Low Shannon Entropy H => tight coherent beam; High H => wide diffusive wavepacket
  const entropyDispersion = 0.55 + 1.25 * currentEntropy;
  const outerLower: number[] = [];
  const lowerBand: number[] = [];
  const medianPath: number[] = [];
  const upperBand: number[] = [];
  const outerUpper: number[] = [];

  const driftLookback = Math.min(10, anchorIndex);
  const recentLogDrift =
    driftLookback > 0
      ? Math.log(anchorPrice / Math.max(PRICE_FLOOR, bars[anchorIndex - driftLookback].close)) /
        driftLookback
      : 0;

  let fieldMin = anchorPrice;
  let fieldMax = anchorPrice;
  for (let m = 0; m < matches.length; m++) {
    const proj = matches[m].projectedPrices;
    for (let s = 0; s < proj.length; s++) {
      if (proj[s] < fieldMin) fieldMin = proj[s];
      if (proj[s] > fieldMax) fieldMax = proj[s];
    }
  }
  // Ensure [fieldMin, fieldMax] always encompasses the drift-diffusion center across all steps (prevents underflow!)
  const endDriftMu = anchorPrice * Math.exp(Math.max(-0.5, Math.min(0.5, recentLogDrift * horizon * 0.45)));
  const diffRadius = anchorPrice * localSigma * entropyDispersion * Math.sqrt(horizon) * 2.4;
  fieldMin = Math.max(anchorPrice * 0.05, Math.min(fieldMin, anchorPrice - diffRadius, endDriftMu - diffRadius));
  fieldMax = Math.max(fieldMax, anchorPrice + diffRadius, endDriftMu + diffRadius, fieldMin * 1.0001);
  const priceRows = 48;
  const rowHeight = Math.max(1e-18, (fieldMax - fieldMin) / priceRows);
  const BG_SCALE = Math.sqrt(2.1);

  const densityGrid: DensityCell[] = [];

  for (let step = 1; step <= horizon; step++) {
    const stepSigma =
      anchorPrice * localSigma * entropyDispersion * Math.sqrt(step) * 0.72 + rowHeight * 0.65;
    const invTwoSigSq = 1 / (2 * stepSigma * stepSigma);
    const driftMu = anchorPrice * Math.exp(Math.max(-0.5, Math.min(0.5, recentLogDrift * step * 0.45)));

    const rowDensities = new Float64Array(priceRows);
    let maxD = 0;

    for (let r = 0; r < priceRows; r++) {
      const pLow = fieldMin + r * rowHeight;
      const pHigh = pLow + rowHeight;
      const pMid = (pLow + pHigh) * 0.5;
      let density = 0;

      if (matches.length > 0) {
        let wSum = 0;
        let analogD = 0;
        for (let m = 0; m < matches.length; m++) {
          const w = Math.pow(Math.max(0.1, matches[m].similarity), 3);
          const mu = matches[m].projectedPrices[step - 1];
          const diff = pMid - mu;
          analogD += w * Math.exp(-diff * diff * invTwoSigSq);
          wSum += w;
        }
        density += 0.72 * (analogD / Math.max(1e-9, wSum));
      }

      const diffB = pMid - driftMu;
      const bgD = Math.exp(-(diffB * diffB) / (2 * stepSigma * stepSigma * 2.1)) / BG_SCALE;
      density += (matches.length > 0 ? 0.28 : 1.0) * bgD;

      rowDensities[r] = density;
      if (density > maxD) maxD = density;
    }

    let totalMass = 0;
    for (let r = 0; r < priceRows; r++) totalMass += rowDensities[r];

    let cum = 0;
    const interpQ = (target: number): number => {
      if (totalMass <= 0) return anchorPrice;
      const targetMass = target * totalMass;
      let acc = 0;
      for (let r = 0; r < priceRows; r++) {
        const nextAcc = acc + rowDensities[r];
        if (nextAcc >= targetMass) {
          const frac = rowDensities[r] > 0 ? (targetMass - acc) / rowDensities[r] : 0.5;
          return fieldMin + (r + Math.max(0, Math.min(1, frac))) * rowHeight;
        }
        acc = nextAcc;
      }
      return fieldMax;
    };

    for (let r = 0; r < priceRows; r++) {
      const norm = maxD > 0 ? rowDensities[r] / maxD : 0;
      if (norm > 0.1) {
        const pLow = fieldMin + r * rowHeight;
        densityGrid.push({ step, priceLow: pLow, priceHigh: pLow + rowHeight, density: norm });
      }
      cum += rowDensities[r];
    }
    void cum;

    outerLower.push(interpQ(0.1));
    lowerBand.push(interpQ(0.25));
    medianPath.push(interpQ(0.5));
    upperBand.push(interpQ(0.75));
    outerUpper.push(interpQ(0.9));
  }

  const endMedian = medianPath[medianPath.length - 1] ?? anchorPrice;
  const biasRaw =
    (endMedian - anchorPrice) / Math.max(1e-9, anchorPrice * localSigma * Math.sqrt(horizon) * 1.5);

  return {
    anchorIndex,
    anchorPrice,
    queryStart,
    queryEnd,
    horizon,
    currentEntropy,
    regime,
    matches,
    outerLower,
    outerUpper,
    lowerBand,
    upperBand,
    medianPath,
    densityGrid,
    bias: Math.max(-1, Math.min(1, biasRaw)),
  };
}

function clampInt(v: number, lo: number, hi: number): number {
  const r = Math.round(v);
  return r < lo ? lo : r > hi ? hi : r;
}
