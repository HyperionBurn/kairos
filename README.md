# Kairos

> **Markets don't move on clock time. Neither should your chart.**

An information-theoretic, zero-dependency, portable financial charting engine built from scratch in TypeScript.

No Chart.js · No TradingView Lightweight Charts · No uPlot · No React/Vue/Angular · **0 runtime dependencies** · **~64 KB minified (~20 KB gzipped)** · **0% idle CPU** · **Flutter `CustomPainter` ready**.

---

## Why Kairos

In ancient Greek, *Chronos* is mechanical wall-clock time; **Kairos** is *meaningful, decisive time*.

Every mainstream financial charting library locks price action onto a rigid uniform X-axis, stops dead at `now`, and silently glues over dropped WebSocket intervals. **Kairos** replaces those passive assumptions with one unified, engine-native thesis: **Information-Theoretic & Integrity-First Charting**.

### 1. Elastic Time-Warp Coordinate Space (`Clock` ↔ `Volume` ↔ `Entropy`)
Standard charts waste 80% of horizontal space on low-volume sideways chop while crushing decisive breakouts into a few pixels.

In [`src/core/scale.ts`](src/core/scale.ts) and [`src/core/entropy.ts`](src/core/entropy.ts), `TimeScale` generalizes bar positioning to a **strictly causal prefix-sum `Float64Array` metric**:
- **Clock (`0%`)** — classic uniform bar spacing.
- **Volume / Entropy (`0% → 100%`)** — each bar smoothly expands proportional to participation or **negentropy $(1 - H_t)$ + true-range volatility**, where $H_t \in [0, 1]$ is rolling 5-state Shannon entropy of discretized log-returns normalized against a strictly causal 50-bar EMA baseline (historical weights never shift retroactively).
- **Signal-to-Noise Attenuation** — compressed high-entropy chop candles subtly dim while high-conviction structural moves stay razor-bright.
- **$O(1)$ forward / $O(\log N)$ inverse hit-testing** — pan, cursor-anchored zoom, pinch-zoom, magnetic crosshair, gap seams, and 1Hz live ticks all work natively in warped space, with history-anchored centering so toggling warp never teleports your view.

### 2. Entropy-Modulated Quantum Probability Field & Live Pattern Echo
In [`src/core/quantum.ts`](src/core/quantum.ts), the exact same rolling Shannon entropy $H_t$ drives a live probabilistic projection into the future whitespace:
- **Live Pattern Echo** — a sub-millisecond Z-normalized **log-return** Pearson sliding-window matcher (bounded to the most recent 1,500 bars) finds the top 5 non-overlapping historical structural twins of the live tail—or any custom **Shift+Drag** (or mobile 450ms long-press) selection.
- **Click-to-Glide Verification** — click any twin (`#1`–`#5`) in the sidebar or directly on the canvas to smoothly glide the camera to that historical episode, then click **`Live →`** to return.
- **Smooth Multi-Sigma Envelopes + Peak Cores** — combines a similarity-weighted analog kernel mixture with an entropy-modulated Fokker-Planck drift-diffusion wavepacket, linearly interpolating **10–90% outer** and **25–75% IQR** contours + high-density peak cores ($\Psi \ge 0.72$) + dashed median ridge.
- **Honest Trading Utility:** Pattern Echo is a fast visual context and hypothesis-checking tool, *not* a crystal ball. The real trading edge comes from **regime awareness** (staying out of `CHAOTIC` chop), **dispersion-aware stop placement**, and **feed integrity**.

### 3. Integrity-First `SeriesStore` & Live Chaos Deck
In [`src/core/store.ts`](src/core/store.ts):
- Explicit missing-interval **Gap Seams** (`⋮ 5m gap`) instead of silently gluing across dropped data.
- Idempotent duplicate suppression, $O(\log N)$ out-of-order reconciliation without viewport jumps, timestamp-anchored historical `mergeBackfill()` that never clobbers fresher live closes, intra-push `high`/`low` wick capture, Unix seconds ↔ milliseconds auto-normalization, and lossless upward timeframe aggregation.
- Built-in **Chaos Edge-Case Deck** (`+ Duplicate`, `+ Out-of-Order`, `+ 5-Bar Gap`, `Reconnect`, `Test destroy() & Re-init`) plus **`3× Live`** multi-symbol mode (`BTCUSDT`, `ETHUSDT`, `SOLUSDT` running as 3 isolated `KairosChart` instances).

---

## Architecture & Flutter Portability

`src/core/` contains **zero DOM, zero `window`/`document`, and zero Canvas2D imports**. It compiles only the visible slice ($O(\text{visible})$) into a deterministic, platform-agnostic `RenderCommand[]` DisplayList with semantic `FontToken`s (`mono11 | mono10 | sans11 | sans10`).

```mermaid
flowchart LR
  Feeds["Feeds (Binance WS / Twelve Data / Simulator)"] --> Store["SeriesStore (#private fields, dedup, OOO, gaps)"]
  Store --> Metrics["Entropy & O(1) Tail Metrics (Float64Array)"]
  Metrics --> Scale["Elastic TimeScale & PriceScale"]
  Metrics --> Quantum["Quantum Field & Log-Return Analogs"]
  Scale --> Engine["ChartEngine (Pure State Machine)"]
  Quantum --> Engine
  Engine --> Scene["SceneBuilder O(visible) -> RenderCommand[]"]
  Scene --> Web["Canvas2DRenderer (HTML5 Web)"]
  Scene --> Flutter["KairosPainter (Flutter CustomPainter)"]
```

```text
src/
├── core/                      # 100% pure TypeScript — runs headlessly in Node.js
│   ├── types.ts               # Explicit structs, FontToken, RenderCommand union
│   ├── store.ts               # Private #fields, dedup, OOO merge, gaps, backfill, sec/ms norm
│   ├── entropy.ts             # Causal Shannon entropy H_t, O(1) tail updates, warp weights, EMA20
│   ├── scale.ts               # Elastic prefix-sum TimeScale (O(log N)) & nice-tick PriceScale
│   ├── quantum.ts             # Log-return analog matcher + 48-row interpolated probability field
│   ├── state.ts               # ChartEngine state machine (pan, zoom, inertia, glide, morph)
│   └── scene.ts               # O(visible) deterministic DisplayList compiler (UTC/local)
├── render/
│   ├── canvas2d.ts            # Stateless Canvas2D DisplayList interpreter
│   └── theme.ts               # Obsidian (Dark), Alabaster (Light), and custom ChartTheme support
├── platform/
│   ├── controller.ts          # Focus-scoped keyboard, mouse/touch pan, pinch-zoom, long-press, ResizeObserver
│   └── kairos-chart.ts        # Public API with true on-demand RAF (0% idle CPU) & clean destroy()
└── feeds/
    ├── binance.ts             # Live public Binance REST + WS (exact vol delta, wicks, #runId, backfill)
    ├── twelvedata.ts          # Optional Twelve Data REST + WS (UTC, 1d parsing, backend-proxy security note)
    └── simulator.ts           # Deterministic 1Hz simulator + Chaos injector

ports/
└── kairos_painter.dart        # Full 10-command Flutter CustomPainter reference (outer clip, dash guard, FontToken)
```

---

## Competitive Benchmark & Deliberate Trade-Offs

| Library | Strengths | Friction We Solved |
| :--- | :--- | :--- |
| **TradingView / Lightweight Charts** | Fast canvas, index axis | Rigid uniform X-axis, silent gap gluing, DOM-coupled lifecycle |
| **uPlot** | Tiny, typed-array speed | Sparse financial UX (no candlesticks, gap semantics, or touch inertia) |
| **Highcharts Stock / amCharts** | Broad widget catalog | 300 KB–1 MB+ bundles, heavy SVG DOM updates at high frequency |
| **ECharts / D3** | Flexible primitives | Heavy mutable option trees / requires custom Canvas engine for 60fps streaming |

**What we deliberately cut to avoid bloat:**
- We prototyped interactive "What-If" future path sketching and inline Volume-at-Price (VAP) micro-profiles, then **removed both** because they behaved like bolted-on toolbar modes rather than cohesive consequences of the core engine.
- We evaluated **Rust/WASM** for Flutter sharing, measured our pure TypeScript core at **25ms for 10,000 bars** and **0.62ms/tick at 50,000 bars**, and chose synchronous zero-build-chain JS + a Dart-portable DisplayList over WASM async init and boundary marshaling.

---

## Quick Start & Public API

```bash
npm install
npm run build      # Builds minified ESM (~64 KB / ~20 KB gz), IIFE, .d.ts, and demo bundle
npm test           # Runs all 25 headless Node.js test & performance suites
npm run dev        # Starts dev server at http://127.0.0.1:4173 (demo + vanilla.html)
```

### TypeScript / ESM
```ts
import { KairosChart } from 'kairos-chart';

const chart = new KairosChart(document.getElementById('mount')!, {
  symbol: 'BTCUSDT',
  timeframe: '1m',
  theme: 'dark',          // 'dark' | 'light' | Partial<ChartTheme>
  timezone: 'utc',        // 'utc' | 'local'
});

chart.setHistory(historicalBars, '1m');
chart.updateTick({ time: Date.now(), price: 68512.5, high: 68520, low: 68500, volume: 4.2, seq: 1042 });
chart.setTimeWarp('entropy', 0.85);
chart.setTimeframe('5m');
chart.resize(1200, 600);

// Cancels RAF, removes every listener & ResizeObserver, clears typed arrays & GPU bitmap
chart.destroy();
```

### Vanilla JS (Zero Bundler)
Drop `<script src="./dist/kairos.iife.js"></script>` into any page (see [`demo/vanilla.html`](demo/vanilla.html)):
```js
const chart = new window.Kairos(document.getElementById('mount'), { symbol: 'BTCUSDT' });
```

---

## Benchmarks & Automated Verification

| Check | Result |
| :--- | :--- |
| **`npm run typecheck`** | **0 errors** (strict TypeScript, verified across `Bundler` / `NodeNext`) |
| **`npm test`** | **25 / 25 suites passing** in ~280ms |
| **10,000-bar headless DisplayList** | **~24ms** end-to-end in Node.js (zero DOM, $O(\text{visible})$ commands) |
| **50,000-bar 100 live ticks** | **~63ms total (~0.63ms/tick)** via bit-identical $O(1)$ tail metrics |
| **Live Canvas2D paint** | **0.20ms–0.40ms** per frame, **0% idle CPU** (true on-demand RAF) |
| **`destroy()` leak proof** | Automated assertion: **0** listeners, **0** RAFs, **0** ResizeObservers, detached `0×0` canvas |

---

## Data Hygiene (Honest Client-Side Boundaries)

- **Enforced client-side:** Raw OHLCV arrays live strictly in ES `#private` fields of `SeriesStore` (never on `window` or DOM `data-*` attributes); `getSnapshot()` returns cloned `Bar` and deeply isolated `quantum` objects; `buildScene()` renders only $O(\text{visible})$ bars; zero `innerHTML` sinks in the demo; `destroy()` releases all backing buffers.
- **Honest security boundary:** Any market data or query-parameter API key (such as browser-direct `TwelveDataFeed`) sent to a browser can be inspected via DevTools/Network panels. Production deployments requiring credential or feed protection must proxy through a backend with short-lived server-issued entitlements.
