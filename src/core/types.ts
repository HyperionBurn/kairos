/**
 * ChartMaxx Core Types
 * 100% platform-agnostic (zero DOM, zero Canvas2D, zero browser globals).
 * Designed for direct 1:1 porting to Dart/Flutter.
 */

export type Timeframe = '1m' | '5m' | '15m' | '1h' | '4h' | '1d';

export const TIMEFRAME_MS: Record<Timeframe, number> = {
  '1m': 60_000,
  '5m': 300_000,
  '15m': 900_000,
  '1h': 3_600_000,
  '4h': 14_400_000,
  '1d': 86_400_000,
};

export type ChartStyle = 'candles' | 'hollow' | 'line' | 'area';

export type TimeWarpMode = 'clock' | 'volume' | 'entropy';

export type ThemeMode = 'dark' | 'light';

export type TimezoneMode = 'utc' | 'local';

export type ThemeInput = ThemeMode | (Partial<ChartTheme> & { mode?: ThemeMode });

export interface Bar {
  /** Unix timestamp in milliseconds (bucket start) */
  time: number;
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
}

export interface LiveTick {
  /** Unix timestamp in milliseconds (or Unix seconds — auto-normalized) */
  time: number;
  price: number;
  /** Optional intra-bar high/low wick bounds (e.g. from exchange kline WebSocket frames) */
  high?: number;
  low?: number;
  volume?: number;
  /** Optional explicit trade/update sequence id for deduplication */
  seq?: number | string;
}

export type IngestStatus =
  | 'appended'
  | 'updated'
  | 'out_of_order_merged'
  | 'duplicate_ignored'
  | 'invalid_ignored';

export interface IngestResult {
  status: IngestStatus;
  barIndex: number;
  gapDetected: boolean;
  gapDurationMs: number;
}

export interface GapMarker {
  /** Index of the bar immediately AFTER the gap */
  afterIndex: number;
  fromTime: number;
  toTime: number;
  missingBars: number;
  durationMs: number;
}

export interface FeedTelemetry {
  totalEvents: number;
  appended: number;
  updated: number;
  outOfOrder: number;
  duplicates: number;
  invalid: number;
  gapsCount: number;
  lastEventTime: number;
  lastTickPrice: number | null;
  connectionState: 'connected' | 'reconnecting' | 'disconnected' | 'simulated';
}

export interface ViewportSize {
  width: number;
  height: number;
  dpr: number;
}

export interface LayoutMetrics {
  width: number;
  height: number;
  plotLeft: number;
  plotTop: number;
  plotRight: number;
  plotBottom: number;
  plotWidth: number;
  plotHeight: number;
  priceAxisWidth: number;
  timeAxisHeight: number;
  entropyRibbonHeight: number;
}

export interface CrosshairState {
  active: boolean;
  x: number;
  y: number;
  barIndex: number;
  price: number;
  time: number | null;
  /** True if hovering in the future projection zone */
  inFuture: boolean;
  futureStep: number;
}

/** Shift+Drag window selecting a custom historical query pattern for the Quantum Field */
export interface PatternQueryWindow {
  startIndex: number;
  endIndex: number;
  active: boolean;
}

export interface AnalogMatch {
  startIndex: number;
  endIndex: number;
  /** Pearson correlation similarity in [-1, 1] */
  similarity: number;
  futureReturns: number[];
  projectedPrices: number[];
  outcomePercent: number;
  time: number;
}

export interface DensityCell {
  step: number;
  priceLow: number;
  priceHigh: number;
  /** Normalized probability density in [0, 1] */
  density: number;
}

export interface QuantumFieldResult {
  anchorIndex: number;
  anchorPrice: number;
  queryStart: number;
  queryEnd: number;
  horizon: number;
  currentEntropy: number;
  regime: 'coherent' | 'transitional' | 'chaotic';
  matches: AnalogMatch[];
  /** Outer 10th–90th percentile probability envelope */
  outerLower: number[];
  outerUpper: number[];
  /** Inner 25th–75th percentile (IQR) probability envelope */
  lowerBand: number[];
  upperBand: number[];
  /** 50th percentile consensus trajectory */
  medianPath: number[];
  densityGrid: DensityCell[];
  /** Overall directional bias in [-1, 1] */
  bias: number;
}

export interface ChartFeatures {
  showVolume: boolean;
  showEma: boolean;
  showEntropyRibbon: boolean;
  showQuantumField: boolean;
  showAnalogPaths: boolean;
  showGapSeams: boolean;
  timeWarpMode: TimeWarpMode;
  /** Continuous morph factor in [0, 1]: 0 = uniform clock, 1 = full warp */
  timeWarpStrength: number;
}

export interface ChartTheme {
  mode: ThemeMode;
  bg: string;
  surface: string;
  futureShade: string;
  grid: string;
  axisText: string;
  axisBorder: string;
  crosshair: string;
  crosshairLabelBg: string;
  crosshairLabelText: string;
  liveTagText: string;
  liveCountdownText: string;
  bullBody: string;
  bullWick: string;
  bearBody: string;
  bearWick: string;
  lineColor: string;
  areaTop: string;
  areaBottom: string;
  volumeBull: string;
  volumeBear: string;
  emaColor: string;
  gapLine: string;
  gapBg: string;
  gapText: string;
  quantumLow: string;
  quantumMid: string;
  quantumHigh: string;
  quantumMedian: string;
  analogGhost: string;
  queryBg: string;
  queryBorder: string;
  entropyOrder: string;
  entropyMid: string;
  entropyChaos: string;
  textPrimary: string;
  textMuted: string;
}

export interface ChartConfig {
  symbol?: string;
  timeframe?: Timeframe;
  style?: ChartStyle;
  theme?: ThemeInput;
  timezone?: TimezoneMode;
  features?: Partial<ChartFeatures>;
  futureBarsPadding?: number;
}

export type FontToken = 'mono11' | 'mono10' | 'sans11' | 'sans10';

/**
 * Platform-agnostic DisplayList commands.
 * Any renderer (HTML5 Canvas2D, Flutter CustomPainter, Skia, SVG) simply
 * iterates over RenderCommand[] and paints them in order.
 */
export type RenderCommand =
  | { type: 'clear'; color: string }
  | { type: 'clip'; x: number; y: number; w: number; h: number }
  | { type: 'unclip' }
  | {
      type: 'rect';
      x: number;
      y: number;
      w: number;
      h: number;
      fill?: string;
      stroke?: string;
      lineWidth?: number;
      radius?: number;
      alpha?: number;
    }
  | {
      type: 'line';
      x1: number;
      y1: number;
      x2: number;
      y2: number;
      stroke: string;
      lineWidth?: number;
      dash?: number[];
      alpha?: number;
    }
  | {
      type: 'polyline';
      points: Array<{ x: number; y: number }>;
      stroke: string;
      lineWidth?: number;
      dash?: number[];
      alpha?: number;
    }
  | {
      type: 'polygon';
      points: Array<{ x: number; y: number }>;
      fill: string;
      stroke?: string;
      lineWidth?: number;
      alpha?: number;
    }
  | {
      type: 'gradientArea';
      points: Array<{ x: number; y: number }>;
      baselineY: number;
      topColor: string;
      bottomColor: string;
      stroke?: string;
      lineWidth?: number;
    }
  | {
      type: 'circle';
      cx: number;
      cy: number;
      r: number;
      fill?: string;
      stroke?: string;
      lineWidth?: number;
      alpha?: number;
    }
  | {
      type: 'text';
      x: number;
      y: number;
      text: string;
      color: string;
      font: FontToken;
      align?: 'left' | 'center' | 'right';
      baseline?: 'top' | 'middle' | 'bottom' | 'alphabetic';
      alpha?: number;
    };

export interface RenderStats {
  paintMs: number;
  visibleBars: number;
  commandCount: number;
}

export interface StateSnapshot {
  symbol: string;
  timeframe: Timeframe;
  style: ChartStyle;
  theme: ThemeMode;
  barCount: number;
  lastBar: Bar | null;
  hoveredBar: Bar | null;
  crosshair: CrosshairState;
  features: ChartFeatures;
  telemetry: FeedTelemetry;
  quantum: QuantumFieldResult | null;
  patternQuery: PatternQueryWindow | null;
  priceAutoScale: boolean;
  isAtLiveEdge: boolean;
  renderStats: RenderStats;
}
