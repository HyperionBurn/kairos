import {
  buildWarpWeights,
  computeSeriesMetrics,
  updateSeriesMetricsTail,
} from './entropy.ts';
import type { SeriesMetrics } from './entropy.ts';
import { computeQuantumField } from './quantum.ts';
import { PriceScale, TimeScale } from './scale.ts';
import { SeriesStore } from './store.ts';
import type {
  Bar,
  ChartConfig,
  ChartFeatures,
  ChartStyle,
  CrosshairState,
  IngestResult,
  LayoutMetrics,
  LiveTick,
  PatternQueryWindow,
  QuantumFieldResult,
  RenderStats,
  StateSnapshot,
  ThemeInput,
  ThemeMode,
  TimeWarpMode,
  Timeframe,
  TimezoneMode,
  ViewportSize,
} from './types.ts';

export type EngineListener = (snapshot: StateSnapshot) => void;

const DEFAULT_FEATURES: ChartFeatures = {
  showVolume: true,
  showEma: true,
  showEntropyRibbon: true,
  showQuantumField: true,
  showAnalogPaths: true,
  showGapSeams: true,
  timeWarpMode: 'clock',
  timeWarpStrength: 0,
};

/**
 * ChartEngine
 *
 * Pure, framework-agnostic, DOM-free state machine orchestrating:
 *   SeriesStore -> Entropy Metrics -> Elastic TimeScale & PriceScale -> Quantum Field
 */
export class ChartEngine {
  readonly store = new SeriesStore();
  readonly timeScale = new TimeScale();
  readonly priceScale = new PriceScale();

  #symbol: string;
  #style: ChartStyle;
  #theme: ThemeInput;
  #timezone: TimezoneMode;
  #features: ChartFeatures;
  #futureBarsPadding: number;

  #viewport: ViewportSize = { width: 900, height: 500, dpr: 1 };
  #layout: LayoutMetrics = computeLayout(900, 500, true);

  #metrics: SeriesMetrics = computeSeriesMetrics([]);
  #quantum: QuantumFieldResult | null = null;
  #patternQuery: PatternQueryWindow | null = null;
  #highlightedAnalogIndex: number | null = null;

  #crosshair: CrosshairState = {
    active: false,
    x: 0,
    y: 0,
    barIndex: -1,
    price: 0,
    time: null,
    inFuture: false,
    futureStep: 0,
  };

  #panVelocity = 0;
  /** Smooth camera glide target logical X (null when not gliding) */
  #glideTargetLogical: number | null = null;
  /** Event-driven tick arrival ripple in [0, 1] (decays to 0 so idle CPU = 0%) */
  #pulseEnergy = 0;
  #targetWarpStrength = 0;
  /** Last non-clock warp basis so morphing back to 'clock' smoothly lerps down to 0 */
  #warpBasis: 'volume' | 'entropy' = 'entropy';
  #renderStats: RenderStats = { paintMs: 0, visibleBars: 0, commandCount: 0 };

  #dirty = true;
  #metricsVersion = -1;
  #listeners = new Set<EngineListener>();

  constructor(config: ChartConfig = {}) {
    this.#symbol = config.symbol ?? 'BTCUSDT';
    this.#style = config.style ?? 'candles';
    this.#theme = config.theme ?? 'dark';
    this.#timezone = config.timezone ?? 'utc';
    this.#features = { ...DEFAULT_FEATURES, ...config.features };
    this.#targetWarpStrength = this.#features.timeWarpStrength;
    if (this.#features.timeWarpMode !== 'clock') {
      this.#warpBasis = this.#features.timeWarpMode;
    }
    this.#futureBarsPadding = config.futureBarsPadding ?? 24;
    if (config.timeframe) {
      this.store.setTimeframe(config.timeframe);
    }
    this.#updateLayout();
  }

  get symbol(): string {
    return this.#symbol;
  }
  get style(): ChartStyle {
    return this.#style;
  }
  get theme(): ThemeInput {
    return this.#theme;
  }
  get themeMode(): ThemeMode {
    return typeof this.#theme === 'string' ? this.#theme : this.#theme.mode ?? 'dark';
  }
  get timezone(): TimezoneMode {
    return this.#timezone;
  }
  get features(): Readonly<ChartFeatures> {
    return this.#features;
  }
  get viewport(): Readonly<ViewportSize> {
    return this.#viewport;
  }
  get layout(): Readonly<LayoutMetrics> {
    return this.#layout;
  }
  get metrics(): Readonly<SeriesMetrics> {
    return this.#metrics;
  }
  get quantum(): QuantumFieldResult | null {
    return this.#quantum;
  }
  get patternQuery(): PatternQueryWindow | null {
    return this.#patternQuery;
  }
  get crosshair(): Readonly<CrosshairState> {
    return this.#crosshair;
  }
  get pulseEnergy(): number {
    return this.#pulseEnergy;
  }
  get highlightedAnalogIndex(): number | null {
    return this.#highlightedAnalogIndex;
  }
  get isDirty(): boolean {
    return this.#dirty;
  }

  /** True whenever an animation (glide, inertia, warp morph, or tick ripple) requires RAF ticks */
  hasActiveAnimation(): boolean {
    return (
      this.#glideTargetLogical !== null ||
      Math.abs(this.#panVelocity) > 8 ||
      Math.abs(this.#targetWarpStrength - this.#features.timeWarpStrength) > 0.001 ||
      this.#pulseEnergy > 0
    );
  }

  markClean(): void {
    this.#dirty = false;
  }
  markDirty(): void {
    this.#dirty = true;
  }

  subscribe(listener: EngineListener): () => void {
    this.#listeners.add(listener);
    return () => {
      this.#listeners.delete(listener);
    };
  }

  setSymbol(symbol: string): void {
    this.#symbol = symbol;
    this.#patternQuery = null;
    this.#highlightedAnalogIndex = null;
    this.#dirty = true;
    this.#emit();
  }

  setHistory(bars: Bar[], baseTimeframe?: Timeframe): void {
    this.store.setHistory(bars, baseTimeframe ?? this.store.timeframe);
    this.#patternQuery = null;
    this.#highlightedAnalogIndex = null;
    this.#glideTargetLogical = null;
    this.#panVelocity = 0;
    this.#pulseEnergy = 0;
    this.clearCrosshair();
    this.#recomputeDerived(false, false);
    const futurePad = this.#effectiveFuturePadding();
    const visibleBars = this.#layout.plotWidth < 460 ? 45 : 90;
    this.timeScale.fitRecent(visibleBars, futurePad);
    this.priceScale.setAutoScale(true);
    this.#fitPriceScale();
    this.#dirty = true;
    this.#emit();
  }

  ingestTick(tick: LiveTick): IngestResult {
    const res = this.store.ingestTick(tick);
    if (res.status === 'duplicate_ignored' || res.status === 'invalid_ignored') {
      this.#emit();
      return res;
    }

    // Preserve right anchor on updated & out-of-order ticks; use O(1) incremental tail metrics on live tip
    const preserveAnchor = res.status !== 'appended';
    const isTailUpdate = res.status === 'updated' || res.status === 'appended';
    this.#recomputeDerived(preserveAnchor, isTailUpdate);

    if (res.status === 'appended') {
      const addedW = this.timeScale.getBarWeight(this.store.length - 1);
      this.timeScale.followTipIfAtRightEdge(addedW, this.#effectiveFuturePadding());
    }

    this.#fitPriceScale();
    this.#pulseEnergy = 1;
    this.#dirty = true;
    this.#emit();
    return res;
  }

  mergeBackfill(bars: Bar[]): number {
    const centerTime = this.#captureScrolledCenterTime();
    const count = this.store.mergeBackfill(bars);
    if (count > 0) {
      const targetCenterIdx =
        centerTime !== null ? this.store.findIndexByTime(centerTime) : undefined;
      this.#recomputeDerived(true, false, targetCenterIdx);
      this.#fitPriceScale();
      this.#dirty = true;
      this.#emit();
    }
    return count;
  }

  setTimeframe(tf: Timeframe): boolean {
    if (!this.store.setTimeframe(tf)) return false;
    this.#patternQuery = null;
    this.#highlightedAnalogIndex = null;
    this.#glideTargetLogical = null;
    this.#panVelocity = 0;
    this.#pulseEnergy = 0;
    this.clearCrosshair();
    this.#recomputeDerived(false, false);
    const futurePad = this.#effectiveFuturePadding();
    const visibleBars = this.#layout.plotWidth < 460 ? 45 : 90;
    this.timeScale.fitRecent(visibleBars, futurePad);
    this.priceScale.setAutoScale(true);
    this.#fitPriceScale();
    this.#dirty = true;
    this.#emit();
    return true;
  }

  setStyle(style: ChartStyle): void {
    if (this.#style === style) return;
    this.#style = style;
    this.#dirty = true;
    this.#emit();
  }

  setTheme(theme: ThemeInput): void {
    this.#theme = theme;
    this.#dirty = true;
    this.#emit();
  }

  setTimezone(tz: TimezoneMode): void {
    if (this.#timezone === tz) return;
    this.#timezone = tz;
    this.#dirty = true;
    this.#emit();
  }

  setFeatures(patch: Partial<ChartFeatures>): void {
    const prevRibbon = this.#features.showEntropyRibbon;
    const prevQuantum = this.#features.showQuantumField;
    const prevAnalogs = this.#features.showAnalogPaths;
    const prevWarpMode = this.#features.timeWarpMode;
    const prevWarpStrength = this.#features.timeWarpStrength;

    this.#features = { ...this.#features, ...patch };
    if (patch.timeWarpMode === 'clock' && patch.timeWarpStrength === undefined) {
      this.#features.timeWarpStrength = 0;
      this.#targetWarpStrength = 0;
    } else if (patch.timeWarpMode && patch.timeWarpMode !== 'clock') {
      this.#warpBasis = patch.timeWarpMode;
    }
    if (patch.timeWarpStrength !== undefined) {
      this.#targetWarpStrength = clamp(patch.timeWarpStrength, 0, 1);
      this.#features.timeWarpStrength = this.#targetWarpStrength;
    }

    if (prevRibbon !== this.#features.showEntropyRibbon) {
      this.#updateLayout();
    }

    if (
      prevWarpMode !== this.#features.timeWarpMode ||
      prevWarpStrength !== this.#features.timeWarpStrength
    ) {
      const weights = buildWarpWeights(
        this.#metrics,
        this.#features.timeWarpMode,
        this.#features.timeWarpStrength
      );
      this.timeScale.setWeights(weights, true);
    }

    if (
      prevQuantum !== this.#features.showQuantumField ||
      prevAnalogs !== this.#features.showAnalogPaths
    ) {
      this.#recomputeQuantum();
    }

    this.#fitPriceScale();
    this.#dirty = true;
    this.#emit();
  }

  setTimeWarp(mode: TimeWarpMode, strength?: number): void {
    if (mode !== 'clock') {
      this.#warpBasis = mode;
    }
    this.#features.timeWarpMode = mode;

    if (strength !== undefined) {
      // Explicit strength applies immediately (works deterministically in headless mode too)
      const clamped = mode === 'clock' ? 0 : clamp(strength, 0, 1);
      this.#targetWarpStrength = clamped;
      this.#features.timeWarpStrength = clamped;
      const weights = buildWarpWeights(
        this.#metrics,
        clamped > 0.001 ? this.#warpBasis : 'clock',
        clamped
      );
      this.timeScale.setWeights(weights, true);
      this.#fitPriceScale();
    } else {
      const nextStrength =
        mode === 'clock'
          ? 0
          : this.#features.timeWarpStrength > 0.05
            ? this.#features.timeWarpStrength
            : 0.85;
      this.#targetWarpStrength = nextStrength;
      if (mode !== 'clock' && this.#features.timeWarpStrength === 0) {
        this.#features.timeWarpStrength = 0.05;
      }
    }
    this.#dirty = true;
    this.#emit();
  }

  resize(width: number, height: number, dpr = 1): void {
    if (!Number.isFinite(width) || !Number.isFinite(height) || !Number.isFinite(dpr)) return;
    const w = Math.max(40, Math.floor(width));
    const h = Math.max(40, Math.floor(height));
    const r = Math.max(1, Math.min(3, dpr));
    if (w === this.#viewport.width && h === this.#viewport.height && r === this.#viewport.dpr) {
      return;
    }
    this.#viewport = { width: w, height: h, dpr: r };
    this.#updateLayout();
    if (this.#glideTargetLogical !== null) {
      this.#glideTargetLogical = this.timeScale.clampLeftLogical(this.#glideTargetLogical);
    }
    this.#fitPriceScale();
    this.#dirty = true;
  }

  panBy(dxPixels: number, dyPixels = 0): void {
    this.#glideTargetLogical = null;
    this.timeScale.panByPixels(dxPixels);
    if (!this.priceScale.autoScale && dyPixels !== 0) {
      this.priceScale.panByPixels(dyPixels);
    }
    this.#fitPriceScale();
    this.#dirty = true;
    this.#emit();
  }

  setPanVelocity(vxPxPerSec: number): void {
    this.#panVelocity = clamp(vxPxPerSec, -3500, 3500);
  }

  zoomAt(anchorX: number, scaleFactor: number): void {
    this.#panVelocity = 0;
    this.#glideTargetLogical = null;
    this.timeScale.zoomAtPixel(anchorX, scaleFactor);
    this.#fitPriceScale();
    this.#dirty = true;
    this.#emit();
  }

  scalePriceByDrag(dyPixels: number): void {
    this.priceScale.scaleByDrag(dyPixels);
    this.#dirty = true;
    this.#emit();
  }

  resetView(): void {
    this.#panVelocity = 0;
    this.#glideTargetLogical = null;
    this.#highlightedAnalogIndex = null;
    this.priceScale.setAutoScale(true);
    const futurePad = this.#effectiveFuturePadding();
    const visibleBars = this.#layout.plotWidth < 460 ? 45 : 90;
    this.timeScale.fitRecent(visibleBars, futurePad);
    this.#fitPriceScale();
    this.#dirty = true;
    this.#emit();
  }

  /** Hit-test top analog bracket labels (#1..#5) on canvas for direct click-to-focus */
  hitTestAnalogBadge(x: number, y: number): number | null {
    const q = this.#quantum;
    if (!q || (!this.#features.showQuantumField && !this.#features.showAnalogPaths)) return null;
    const L = this.#layout;
    if (y < L.plotTop || y > L.plotTop + 72) return null;
    for (let m = 0; m < q.matches.length; m++) {
      const match = q.matches[m];
      const x1 = this.timeScale.barPixelBounds(match.startIndex).left;
      const x2 = Math.max(x1 + 56, this.timeScale.barPixelBounds(match.endIndex).right);
      if (x >= x1 && x <= x2) return m;
    }
    return null;
  }

  /** Smoothly glide the viewport to inspect a specific historical Analog Twin */
  focusAnalog(index: number): void {
    const match = this.#quantum?.matches[index];
    if (!match) return;
    this.#panVelocity = 0;
    this.#highlightedAnalogIndex = index;
    const midBar = Math.round((match.startIndex + match.endIndex) * 0.5);
    this.#glideTargetLogical = this.timeScale.getLeftLogicalForCenter(midBar);
    this.priceScale.setAutoScale(true);
    this.#dirty = true;
    this.#emit();
  }

  /** Smoothly glide back to the live edge (clamped to scrollable bounds so glide always converges) */
  jumpToLive(): void {
    this.#panVelocity = 0;
    this.#highlightedAnalogIndex = null;
    const total = this.timeScale.totalLogicalSpan;
    const visibleUnits = this.#layout.plotWidth / this.timeScale.pixelsPerUnit;
    this.#glideTargetLogical = this.timeScale.clampLeftLogical(
      total + this.#effectiveFuturePadding() - visibleUnits
    );
    this.priceScale.setAutoScale(true);
    this.#dirty = true;
    this.#emit();
  }

  setAutoScale(enabled: boolean): void {
    this.priceScale.setAutoScale(enabled);
    if (enabled) this.#fitPriceScale();
    this.#dirty = true;
    this.#emit();
  }

  /** Releases all retained listeners, series data, TimeScale arrays, and derived typed-array buffers */
  destroy(): void {
    this.#listeners.clear();
    this.store.clear();
    this.timeScale.clear();
    this.#metrics = computeSeriesMetrics([]);
    this.#quantum = null;
    this.#patternQuery = null;
    this.#glideTargetLogical = null;
    this.#panVelocity = 0;
    this.#pulseEnergy = 0;
  }

  setRenderStats(paintMs: number, visibleBars: number, commandCount: number): void {
    this.#renderStats = { paintMs, visibleBars, commandCount };
  }

  setCrosshair(x: number, y: number): void {
    const n = this.store.length;
    if (n === 0) {
      this.clearCrosshair();
      return;
    }
    const L = this.#layout;
    if (x < L.plotLeft || x > L.plotRight || y < L.plotTop || y > L.plotBottom) {
      this.clearCrosshair();
      return;
    }
    const idx = this.timeScale.xToIndex(x);
    const inFuture = idx >= n;
    const clampedIdx = Math.max(0, Math.min(n - 1, idx));
    const bar = !inFuture ? this.store.getBar(clampedIdx) : undefined;
    const price = this.priceScale.yToPrice(y);

    // Magnetic X-snap to candle center for historical bars; fluid in future Quantum zone
    const snappedX = !inFuture && bar ? this.timeScale.indexToX(clampedIdx) : x;

    this.#crosshair = {
      active: true,
      x: snappedX,
      y,
      barIndex: inFuture ? n - 1 : clampedIdx,
      price,
      time: bar ? bar.time : null,
      inFuture,
      futureStep: inFuture ? idx - n + 1 : 0,
    };
    this.#dirty = true;
    this.#emit();
  }

  clearCrosshair(): void {
    if (!this.#crosshair.active) return;
    this.#crosshair = { ...this.#crosshair, active: false };
    this.#dirty = true;
    this.#emit();
  }

  // ---- Shift+Drag Custom Pattern Query ----

  beginPatternQuery(x: number): void {
    if (this.store.length === 0) return;
    const idx = clampInt(this.timeScale.xToIndex(x), 0, this.store.length - 1);
    this.#patternQuery = { startIndex: idx, endIndex: idx, active: true };
    this.#dirty = true;
  }

  updatePatternQuery(x: number): void {
    if (!this.#patternQuery || !this.#patternQuery.active || this.store.length === 0) return;
    const idx = clampInt(this.timeScale.xToIndex(x), 0, this.store.length - 1);
    this.#patternQuery.endIndex = idx;
    this.#recomputeQuantum();
    this.#dirty = true;
    this.#emit();
  }

  endPatternQuery(): void {
    if (!this.#patternQuery) return;
    if (Math.abs(this.#patternQuery.endIndex - this.#patternQuery.startIndex) < 5) {
      this.clearPatternQuery();
      return;
    }
    this.#patternQuery.active = false;
    this.#recomputeQuantum();
    this.#dirty = true;
    this.#emit();
  }

  clearPatternQuery(): void {
    if (!this.#patternQuery) return;
    this.#patternQuery = null;
    this.#recomputeQuantum();
    this.#dirty = true;
    this.#emit();
  }

  highlightAnalog(index: number | null): void {
    this.#highlightedAnalogIndex = index;
    this.#dirty = true;
  }

  tickAnimation(dtMs: number): boolean {
    const dt = Math.min(0.05, Math.max(0.001, dtMs / 1000));
    let changed = false;

    if (this.#glideTargetLogical !== null) {
      const diff = this.#glideTargetLogical - this.timeScale.leftLogical;
      if (Math.abs(diff) > 0.08) {
        this.timeScale.setLeftLogical(this.timeScale.leftLogical + diff * Math.min(1, dt * 16));
        this.#fitPriceScale();
        changed = true;
      } else {
        this.timeScale.setLeftLogical(this.#glideTargetLogical);
        this.#glideTargetLogical = null;
        this.#fitPriceScale();
        changed = true;
        this.#emit();
      }
    }

    if (Math.abs(this.#panVelocity) > 8) {
      this.timeScale.panByPixels(this.#panVelocity * dt);
      this.#panVelocity *= Math.pow(0.04, dt);
      this.#fitPriceScale();
      changed = true;
    } else if (this.#panVelocity !== 0) {
      this.#panVelocity = 0;
    }

    const warpDiff = this.#targetWarpStrength - this.#features.timeWarpStrength;
    if (Math.abs(warpDiff) > 0.004) {
      this.#features.timeWarpStrength += warpDiff * Math.min(1, dt * 11);
      const weights = buildWarpWeights(
        this.#metrics,
        this.#features.timeWarpStrength > 0.004 ? this.#warpBasis : 'clock',
        this.#features.timeWarpStrength
      );
      this.timeScale.setWeights(weights, true);
      this.#fitPriceScale();
      changed = true;
    } else if (Math.abs(warpDiff) > 0) {
      this.#features.timeWarpStrength = this.#targetWarpStrength;
      const weights = buildWarpWeights(
        this.#metrics,
        this.#features.timeWarpStrength > 0.004 ? this.#warpBasis : 'clock',
        this.#features.timeWarpStrength
      );
      this.timeScale.setWeights(weights, true);
      this.#fitPriceScale();
      changed = true;
      this.#emit();
    }

    // Event-driven tick arrival ripple: animates for ~700ms on live tick, then 0% CPU idle
    if (this.#pulseEnergy > 0.01) {
      this.#pulseEnergy = Math.max(0, this.#pulseEnergy - dt * 1.45);
      changed = true;
    } else if (this.#pulseEnergy !== 0) {
      this.#pulseEnergy = 0;
      changed = true;
    }

    if (changed) this.#dirty = true;
    return this.#dirty;
  }

  getSnapshot(): StateSnapshot {
    const rawLast = this.store.getLastBar();
    const rawHovered =
      this.#crosshair.active && !this.#crosshair.inFuture
        ? this.store.getBar(this.#crosshair.barIndex) ?? null
        : null;

    return {
      symbol: this.#symbol,
      timeframe: this.store.timeframe,
      style: this.#style,
      theme: this.themeMode,
      barCount: this.store.length,
      // Shallow-clone Bar objects so external callers cannot mutate private store internals
      lastBar: rawLast ? { ...rawLast } : null,
      hoveredBar: rawHovered ? { ...rawHovered } : null,
      crosshair: { ...this.#crosshair },
      features: { ...this.#features },
      telemetry: this.store.telemetry,
      quantum: this.#quantum ? cloneQuantumField(this.#quantum) : null,
      patternQuery: this.#patternQuery ? { ...this.#patternQuery } : null,
      priceAutoScale: this.priceScale.autoScale,
      isAtLiveEdge: this.timeScale.isAtLiveEdge(),
      renderStats: { ...this.#renderStats },
    };
  }

  #updateLayout(): void {
    this.#layout = computeLayout(
      this.#viewport.width,
      this.#viewport.height,
      this.#features.showEntropyRibbon
    );
    this.timeScale.setLayout(this.#layout.plotLeft, this.#layout.plotWidth);
    this.priceScale.setLayout(this.#layout.plotTop, this.#layout.plotHeight);
  }

  #effectiveFuturePadding(): number {
    return Math.min(this.#futureBarsPadding, Math.max(8, Math.floor(this.#layout.plotWidth / 34)));
  }

  #captureScrolledCenterTime(): number | null {
    if (this.store.length === 0 || this.timeScale.isAtLiveEdge(8)) return null;
    const centerX = this.#layout.plotLeft + this.#layout.plotWidth * 0.5;
    const idx = Math.max(0, Math.min(this.store.length - 1, this.timeScale.xToIndex(centerX)));
    return this.store.getBar(idx)?.time ?? null;
  }

  #recomputeDerived(
    preserveAnchor: boolean,
    preferIncremental = false,
    targetCenterIndex?: number
  ): void {
    if (this.#metricsVersion !== this.store.version) {
      const bars = this.store.getAllBarsReadonly();
      const inc = preferIncremental ? updateSeriesMetricsTail(bars, this.#metrics) : null;
      this.#metrics = inc ?? computeSeriesMetrics(bars);
      this.#metricsVersion = this.store.version;
    }
    const activeWarpMode = this.#features.timeWarpStrength > 0.004 ? this.#warpBasis : 'clock';
    const weights = buildWarpWeights(
      this.#metrics,
      activeWarpMode,
      this.#features.timeWarpStrength
    );
    this.timeScale.setWeights(weights, preserveAnchor, targetCenterIndex);
    this.#recomputeQuantum();
  }

  #recomputeQuantum(): void {
    if (!this.#features.showQuantumField && !this.#features.showAnalogPaths) {
      this.#quantum = null;
      return;
    }
    const bars = this.store.getAllBarsReadonly();
    const q = this.#patternQuery;
    const useQuery = q && Math.abs(q.endIndex - q.startIndex) >= 5;
    this.#quantum = computeQuantumField(bars, this.#metrics, {
      windowSize: 16,
      horizon: 20,
      maxMatches: 5,
      queryStart: useQuery ? Math.min(q.startIndex, q.endIndex) : undefined,
      queryEnd: useQuery ? Math.max(q.startIndex, q.endIndex) : undefined,
    });
  }

  #fitPriceScale(): void {
    if (!this.priceScale.autoScale) return;
    const { start, end, visibleFutureSteps } = this.timeScale.getVisibleRange();
    let extraMin: number | undefined;
    let extraMax: number | undefined;

    if (this.#quantum && visibleFutureSteps > 2) {
      const steps = Math.min(visibleFutureSteps, this.#quantum.horizon);
      let lo = Infinity;
      let hi = -Infinity;
      for (let i = 0; i < steps; i++) {
        if (this.#quantum.lowerBand[i] < lo) lo = this.#quantum.lowerBand[i];
        if (this.#quantum.upperBand[i] > hi) hi = this.#quantum.upperBand[i];
      }
      if (Number.isFinite(lo)) extraMin = lo;
      if (Number.isFinite(hi)) extraMax = hi;
    }

    this.priceScale.fitVisible(this.store.getAllBarsReadonly(), start, end, extraMin, extraMax);
  }

  #emit(): void {
    if (this.#listeners.size === 0) return;
    const snap = this.getSnapshot();
    for (const fn of this.#listeners) {
      fn(snap);
    }
  }
}

export function computeLayout(
  width: number,
  height: number,
  showEntropyRibbon: boolean
): LayoutMetrics {
  const priceAxisWidth = Math.min(74, Math.max(36, Math.floor(width * 0.32)));
  const timeAxisHeight = Math.min(28, Math.max(18, Math.floor(height * 0.22)));
  const entropyRibbonHeight = showEntropyRibbon && height >= 120 ? 18 : 0;
  const plotLeft = 0;
  const plotTop = 8;
  const plotRight = Math.max(20, width - priceAxisWidth);
  const plotBottom = Math.max(20, height - timeAxisHeight - entropyRibbonHeight);

  return {
    width,
    height,
    plotLeft,
    plotTop,
    plotRight,
    plotBottom,
    plotWidth: Math.max(1, plotRight - plotLeft),
    plotHeight: Math.max(1, plotBottom - plotTop),
    priceAxisWidth,
    timeAxisHeight,
    entropyRibbonHeight,
  };
}

function cloneQuantumField(q: QuantumFieldResult): QuantumFieldResult {
  return {
    ...q,
    outerLower: q.outerLower.slice(),
    outerUpper: q.outerUpper.slice(),
    lowerBand: q.lowerBand.slice(),
    upperBand: q.upperBand.slice(),
    medianPath: q.medianPath.slice(),
    densityGrid: q.densityGrid.map((c) => ({ ...c })),
    matches: q.matches.map((m) => ({
      ...m,
      futureReturns: m.futureReturns.slice(),
      projectedPrices: m.projectedPrices.slice(),
    })),
  };
}

function clamp(v: number, lo: number, hi: number): number {
  if (!Number.isFinite(v)) return lo;
  return v < lo ? lo : v > hi ? hi : v;
}

function clampInt(v: number, lo: number, hi: number): number {
  const r = Math.round(v);
  return r < lo ? lo : r > hi ? hi : r;
}
