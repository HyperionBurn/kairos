import type { Bar } from './types.ts';

/**
 * Elastic TimeScale
 *
 * Maps logical bar indices <-> pixel X coordinates using a cumulative width
 * prefix-sum array. Supports seamless, continuous morphing between:
 *  - Uniform Clock Time (all weights = 1)
 *  - Volume-Weighted Time (weights proportional to volume)
 *  - Entropy/Information-Weighted Time (weights proportional to negentropy & volatility)
 *
 * All lookups are O(1) forward (index -> x) and O(log N) inverse (x -> index).
 * Future projection steps (index >= N) extend smoothly at unit width 1.0.
 */
export class TimeScale {
  #barCount = 0;
  /** Prefix sum of bar logical widths: length = barCount + 1, cumPos[0] = 0 */
  #cumPos: Float64Array = new Float64Array(1);
  #weights: Float64Array = new Float64Array(0);

  /** Left-most visible logical coordinate (in bar-width units) */
  #leftLogical = 0;
  /** Pixels per 1.0 logical bar unit */
  #pixelsPerUnit = 10;
  #plotLeft = 0;
  #plotWidth = 800;

  readonly minPixelsPerUnit = 2.2;
  readonly maxPixelsPerUnit = 64;

  get leftLogical(): number {
    return this.#leftLogical;
  }

  get pixelsPerUnit(): number {
    return this.#pixelsPerUnit;
  }

  get totalLogicalSpan(): number {
    return this.#cumPos[this.#barCount] ?? 0;
  }

  get barCount(): number {
    return this.#barCount;
  }

  setLayout(plotLeft: number, plotWidth: number): void {
    const nextWidth = Math.max(1, plotWidth);
    if (this.#barCount > 0 && this.#plotWidth > 1 && nextWidth !== this.#plotWidth) {
      // Anchor the right edge on resize so the live candle & future field never get clipped offscreen
      const rightLogical = this.#leftLogical + this.#plotWidth / this.#pixelsPerUnit;
      this.#leftLogical = rightLogical - nextWidth / this.#pixelsPerUnit;
    }
    this.#plotLeft = plotLeft;
    this.#plotWidth = nextWidth;
    if (this.#barCount > 0) this.#clampScroll();
  }

  /**
   * Update bar count and elastic warp weights while preserving the right-edge anchor
   * so toggling or scrubbing Time-Warp feels completely smooth with zero jump!
   */
  setWeights(weights: Float64Array, preserveAnchor = true, targetCenterIndex?: number): void {
    const prevTotal = this.totalLogicalSpan;
    const wasAtLiveEdge = this.isAtLiveEdge(8);
    const prevRightLogical = this.#leftLogical + this.#plotWidth / this.#pixelsPerUnit;
    const prevDistFromRight = prevTotal - prevRightLogical;
    const centerPixel = this.#plotLeft + this.#plotWidth * 0.5;
    const prevCenterIdx = this.#barCount > 0 ? this.xToIndex(centerPixel) : 0;

    const n = weights.length;
    this.#barCount = n;
    this.#weights = weights;

    if (this.#cumPos.length !== n + 1) {
      this.#cumPos = new Float64Array(n + 1);
    }
    this.#cumPos[0] = 0;
    for (let i = 0; i < n; i++) {
      const w = Number.isFinite(weights[i]) && weights[i] > 0 ? weights[i] : 1;
      this.#cumPos[i + 1] = this.#cumPos[i] + w;
    }

    if (preserveAnchor && prevTotal > 0 && n > 0) {
      if (wasAtLiveEdge && targetCenterIndex === undefined) {
        const newTotal = this.#cumPos[n];
        const newRightLogical = newTotal - prevDistFromRight;
        this.#leftLogical = newRightLogical - this.#plotWidth / this.#pixelsPerUnit;
      } else {
        // Pin exact timestamp-resolved center bar (prevents teleport on historical backfill or warp toggle)
        const anchorIdx = targetCenterIndex !== undefined ? targetCenterIndex : prevCenterIdx;
        const clampedIdx = Math.max(0, Math.min(n - 1, anchorIdx));
        const newCenterLogical = (this.#cumPos[clampedIdx] + this.#cumPos[clampedIdx + 1]) * 0.5;
        this.#leftLogical = newCenterLogical - (this.#plotWidth * 0.5) / this.#pixelsPerUnit;
      }
      this.#clampScroll();
    }
  }

  /** Releases internal typed-array buffers on destroy() */
  clear(): void {
    this.#barCount = 0;
    this.#cumPos = new Float64Array(1);
    this.#weights = new Float64Array(0);
    this.#leftLogical = 0;
  }

  /** Fit the most recent `visibleUnits` bars plus `futurePadding` units on the right */
  fitRecent(visibleUnits = 85, futurePadding = 22): void {
    if (this.#barCount === 0) {
      this.#leftLogical = 0;
      return;
    }
    const span = Math.max(15, visibleUnits + futurePadding);
    this.#pixelsPerUnit = clamp(
      this.#plotWidth / span,
      this.minPixelsPerUnit,
      this.maxPixelsPerUnit
    );
    const total = this.totalLogicalSpan;
    const rightLogical = total + futurePadding;
    this.#leftLogical = rightLogical - this.#plotWidth / this.#pixelsPerUnit;
    this.#clampScroll();
  }

  /** Keep the live right edge pinned if the user was already watching the right tip */
  followTipIfAtRightEdge(addedLogicalWidth: number, futurePadding = 22): void {
    if (addedLogicalWidth <= 0) return;
    const total = this.totalLogicalSpan;
    const rightLogical = this.#leftLogical + this.#plotWidth / this.#pixelsPerUnit;
    // If the right edge of the chart is within the live tail zone, advance smoothly
    if (rightLogical >= total - addedLogicalWidth - 4 && rightLogical <= total + futurePadding + 30) {
      this.#leftLogical += addedLogicalWidth;
    }
  }

  panByPixels(dxPixels: number): void {
    if (!Number.isFinite(dxPixels)) return;
    this.#leftLogical -= dxPixels / this.#pixelsPerUnit;
    this.#clampScroll();
  }

  /** Zoom smoothly anchored around a specific pixel X coordinate (mouse cursor or pinch center) */
  zoomAtPixel(anchorX: number, scaleFactor: number): void {
    if (!Number.isFinite(anchorX) || !Number.isFinite(scaleFactor) || scaleFactor <= 0) return;
    const anchorLogical = this.xToLogical(anchorX);
    const nextPpu = clamp(
      this.#pixelsPerUnit * scaleFactor,
      this.minPixelsPerUnit,
      this.maxPixelsPerUnit
    );
    if (Math.abs(nextPpu - this.#pixelsPerUnit) < 1e-6) return;
    this.#pixelsPerUnit = nextPpu;
    this.#leftLogical = anchorLogical - (anchorX - this.#plotLeft) / this.#pixelsPerUnit;
    this.#clampScroll();
  }

  logicalToX(logical: number): number {
    return this.#plotLeft + (logical - this.#leftLogical) * this.#pixelsPerUnit;
  }

  xToLogical(x: number): number {
    return this.#leftLogical + (x - this.#plotLeft) / this.#pixelsPerUnit;
  }

  /** Center X coordinate of bar `index` (supports future indices >= barCount too!) */
  indexToX(index: number): number {
    if (this.#barCount === 0) return this.#plotLeft;
    if (index < 0) {
      return this.logicalToX(index + 0.5);
    }
    if (index >= this.#barCount) {
      const futureOffset = index - this.#barCount;
      return this.logicalToX(this.totalLogicalSpan + futureOffset + 0.5);
    }
    const center = (this.#cumPos[index] + this.#cumPos[index + 1]) * 0.5;
    return this.logicalToX(center);
  }

  /** Left & right pixel bounds of bar `index` */
  barPixelBounds(index: number): { left: number; right: number; center: number; width: number } {
    if (index < 0 || index >= this.#barCount) {
      const c = this.indexToX(index);
      const w = this.#pixelsPerUnit;
      return { left: c - w * 0.5, right: c + w * 0.5, center: c, width: w };
    }
    const left = this.logicalToX(this.#cumPos[index]);
    const right = this.logicalToX(this.#cumPos[index + 1]);
    return { left, right, center: (left + right) * 0.5, width: right - left };
  }

  /** O(log N) lookup from pixel X to bar index (returns >= barCount if in future zone) */
  xToIndex(x: number): number {
    const logical = this.xToLogical(x);
    if (this.#barCount === 0) return 0;
    if (logical < 0) return Math.floor(logical);
    const total = this.totalLogicalSpan;
    if (logical >= total) {
      return this.#barCount + Math.floor(logical - total);
    }
    // Binary search cumPos
    let lo = 0;
    let hi = this.#barCount - 1;
    while (lo <= hi) {
      const mid = (lo + hi) >>> 1;
      if (logical < this.#cumPos[mid]) {
        hi = mid - 1;
      } else if (logical >= this.#cumPos[mid + 1]) {
        lo = mid + 1;
      } else {
        return mid;
      }
    }
    return clamp(lo, 0, this.#barCount - 1);
  }

  /** Returns the inclusive visible bar index range [start, end] for O(visible) rendering */
  getVisibleRange(): { start: number; end: number; visibleFutureSteps: number } {
    if (this.#barCount === 0) {
      return { start: 0, end: -1, visibleFutureSteps: 0 };
    }
    const rawStart = this.xToIndex(this.#plotLeft) - 1;
    const rawEnd = this.xToIndex(this.#plotLeft + this.#plotWidth) + 1;
    const start = Math.max(0, Math.min(this.#barCount - 1, rawStart));
    const end = Math.max(0, Math.min(this.#barCount - 1, rawEnd));
    const rightLogical = this.#leftLogical + this.#plotWidth / this.#pixelsPerUnit;
    const visibleFutureSteps = Math.max(0, Math.ceil(rightLogical - this.totalLogicalSpan));
    return { start, end, visibleFutureSteps };
  }

  getBarWeight(index: number): number {
    return this.#weights[index] ?? 1;
  }

  /** Logical center of a bar index (used for smooth camera glide) */
  getBarCenterLogical(index: number): number {
    if (this.#barCount === 0) return 0;
    const clamped = clamp(Math.round(index), 0, this.#barCount - 1);
    return (this.#cumPos[clamped] + this.#cumPos[clamped + 1]) * 0.5;
  }

  /** Compute clamped target leftLogical to center a given bar index in the viewport */
  getLeftLogicalForCenter(index: number): number {
    const center = this.getBarCenterLogical(index);
    const visibleUnits = this.#plotWidth / this.#pixelsPerUnit;
    return this.clampLeftLogical(center - visibleUnits * 0.45);
  }

  /** Clamp any candidate leftLogical strictly within scrollable bounds (prevents RAF glide stalls) */
  clampLeftLogical(value: number): number {
    const total = this.totalLogicalSpan;
    const visibleUnits = this.#plotWidth / this.#pixelsPerUnit;
    const minLeft = -visibleUnits * 0.25;
    const maxLeft = total - visibleUnits * 0.25;
    if (maxLeft > minLeft) {
      return clamp(value, minLeft, maxLeft);
    }
    return minLeft;
  }

  setLeftLogical(value: number): void {
    this.#leftLogical = this.clampLeftLogical(value);
  }

  isAtLiveEdge(toleranceUnits = 6): boolean {
    if (this.#barCount === 0) return true;
    const rightLogical = this.#leftLogical + this.#plotWidth / this.#pixelsPerUnit;
    return rightLogical >= this.totalLogicalSpan - toleranceUnits;
  }

  #clampScroll(): void {
    this.#leftLogical = this.clampLeftLogical(this.#leftLogical);
  }
}

/**
 * PriceScale
 *
 * Maps price <-> pixel Y with nice-number grid ticks, auto-fitting to visible
 * bars, and manual drag-scaling override.
 */
export class PriceScale {
  #min = 0;
  #max = 100;
  #plotTop = 0;
  #plotHeight = 400;
  #autoScale = true;

  get min(): number {
    return this.#min;
  }

  get max(): number {
    return this.#max;
  }

  get autoScale(): boolean {
    return this.#autoScale;
  }

  setAutoScale(enabled: boolean): void {
    this.#autoScale = enabled;
  }

  setLayout(plotTop: number, plotHeight: number): void {
    this.#plotTop = plotTop;
    this.#plotHeight = Math.max(1, plotHeight);
  }

  /** Auto-fit min/max to the visible bars (+ optional extra prices like Quantum Field bounds) */
  fitVisible(
    bars: readonly Bar[],
    start: number,
    end: number,
    extraMin?: number,
    extraMax?: number
  ): void {
    if (!this.#autoScale || bars.length === 0 || start > end) return;
    let lo = Infinity;
    let hi = -Infinity;
    for (let i = start; i <= end; i++) {
      const b = bars[i];
      if (!b) continue;
      if (b.low < lo) lo = b.low;
      if (b.high > hi) hi = b.high;
    }
    if (extraMin !== undefined && Number.isFinite(extraMin)) lo = Math.min(lo, extraMin);
    if (extraMax !== undefined && Number.isFinite(extraMax)) hi = Math.max(hi, extraMax);

    if (!Number.isFinite(lo) || !Number.isFinite(hi)) return;
    const span = Math.max(hi - lo, Math.abs(hi) * 0.002, Math.abs(hi) * 1e-6, 1e-12);
    // 10% top padding, 18% bottom padding (leaves breathing room for volume & entropy ribbon)
    this.#max = hi + span * 0.1;
    this.#min = lo - span * 0.18;
  }

  /** Manual Y-axis drag zoom (drag up = zoom in, drag down = zoom out) */
  scaleByDrag(dyPixels: number): void {
    if (!Number.isFinite(dyPixels)) return;
    this.#autoScale = false;
    const factor = Math.exp(clamp(dyPixels, -400, 400) * 0.006);
    const mid = (this.#min + this.#max) * 0.5;
    const half = Math.max((this.#max - this.#min) * 0.5 * factor, Math.abs(mid) * 1e-5, 1e-6);
    this.#min = mid - half;
    this.#max = mid + half;
  }

  /** Manual Y-axis vertical pan when autoScale is disabled */
  panByPixels(dyPixels: number): void {
    if (this.#autoScale || !Number.isFinite(dyPixels)) return;
    const deltaPrice = (dyPixels / this.#plotHeight) * (this.#max - this.#min);
    this.#min += deltaPrice;
    this.#max += deltaPrice;
  }

  priceToY(price: number): number {
    const span = Math.max(1e-9, this.#max - this.#min);
    return this.#plotTop + ((this.#max - price) / span) * this.#plotHeight;
  }

  yToPrice(y: number): number {
    const span = this.#max - this.#min;
    return this.#max - ((y - this.#plotTop) / this.#plotHeight) * span;
  }

  /** Generate human-friendly "nice number" tick values (1, 2, 2.5, 5 × 10^k) */
  getTicks(targetCount = 6): number[] {
    const span = this.#max - this.#min;
    if (!Number.isFinite(span) || span <= 0) return [];
    const rawStep = span / Math.max(2, targetCount);
    const exp = Math.floor(Math.log10(rawStep));
    const base = Math.pow(10, exp);
    const frac = rawStep / base;
    let niceFrac = 1;
    if (frac <= 1.2) niceFrac = 1;
    else if (frac <= 2.2) niceFrac = 2;
    else if (frac <= 3.0) niceFrac = 2.5;
    else if (frac <= 6.0) niceFrac = 5;
    else niceFrac = 10;

    const step = niceFrac * base;
    const first = Math.ceil(this.#min / step) * step;
    const ticks: number[] = [];
    for (let v = first; v <= this.#max + step * 0.001; v += step) {
      ticks.push(Number(v.toPrecision(12)));
      if (ticks.length > 48) break;
    }
    return ticks;
  }
}

export function formatPrice(price: number): string {
  if (!Number.isFinite(price)) return '--';
  const abs = Math.abs(price);
  if (abs === 0) return '0.00';
  if (abs >= 10000) return price.toFixed(1);
  if (abs >= 100) return price.toFixed(2);
  if (abs >= 1) return price.toFixed(3);
  if (abs >= 0.001) return price.toFixed(5);
  return price.toPrecision(4);
}

function clamp(v: number, lo: number, hi: number): number {
  if (!Number.isFinite(v)) return lo;
  return v < lo ? lo : v > hi ? hi : v;
}
