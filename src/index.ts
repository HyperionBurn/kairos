// Public Library Entry Point — Kairos
export { KairosChart } from './platform/kairos-chart.ts';

// Portable Core Exports (zero DOM — runs in Node, Web Workers, or maps 1:1 to Flutter)
export { ChartEngine, computeLayout } from './core/state.ts';
export { SeriesStore, alignTimestamp } from './core/store.ts';
export { TimeScale, PriceScale, formatPrice } from './core/scale.ts';
export { computeSeriesMetrics, updateSeriesMetricsTail, buildWarpWeights } from './core/entropy.ts';
export { computeQuantumField } from './core/quantum.ts';
export { buildScene } from './core/scene.ts';
export { DARK_THEME, LIGHT_THEME, getTheme } from './render/theme.ts';

// Optional Data Feed Adapters
export { generateHistoricalBars, SimulatedLiveFeed } from './feeds/simulator.ts';
export { BinanceLiveFeed } from './feeds/binance.ts';
export { TwelveDataFeed } from './feeds/twelvedata.ts';

export type {
  AnalogMatch,
  Bar,
  ChartConfig,
  ChartFeatures,
  ChartStyle,
  ChartTheme,
  CrosshairState,
  DensityCell,
  FeedTelemetry,
  FontToken,
  GapMarker,
  IngestResult,
  IngestStatus,
  LayoutMetrics,
  LiveTick,
  PatternQueryWindow,
  QuantumFieldResult,
  RenderCommand,
  StateSnapshot,
  ThemeInput,
  ThemeMode,
  TimeWarpMode,
  Timeframe,
  TimezoneMode,
  ViewportSize,
} from './core/types.ts';
