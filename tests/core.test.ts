import assert from 'node:assert/strict';
import test from 'node:test';
import { buildWarpWeights, computeSeriesMetrics, updateSeriesMetricsTail } from '../src/core/entropy.ts';
import { computeQuantumField } from '../src/core/quantum.ts';
import { PriceScale, TimeScale } from '../src/core/scale.ts';
import { buildScene } from '../src/core/scene.ts';
import { ChartEngine } from '../src/core/state.ts';
import { SeriesStore } from '../src/core/store.ts';
import type { Bar } from '../src/core/types.ts';
import { generateHistoricalBars } from '../src/feeds/simulator.ts';
import { parseTwelveDataUtc } from '../src/feeds/twelvedata.ts';
import { DARK_THEME, getTheme } from '../src/render/theme.ts';

test('SeriesStore: handles live ticks, duplicates, out-of-order, gaps, and reconnect backfill', () => {
  const store = new SeriesStore();
  const baseTime = 1_700_000_040_000; // aligned to 1m
  const bars: Bar[] = [
    { time: baseTime, open: 100, high: 105, low: 99, close: 103, volume: 10 },
    { time: baseTime + 60_000, open: 103, high: 106, low: 102, close: 105, volume: 15 },
    { time: baseTime + 120_000, open: 105, high: 108, low: 104, close: 107, volume: 20 },
  ];
  store.setHistory(bars, '1m');
  assert.equal(store.length, 3);
  assert.equal(store.gaps.length, 0);

  // 1. Live update on current forming candle
  const r1 = store.ingestTick({ time: baseTime + 135_000, price: 110, volume: 5, seq: 's1' });
  assert.equal(r1.status, 'updated');
  assert.equal(store.getLastBar()?.high, 110);
  assert.equal(store.getLastBar()?.close, 110);
  assert.equal(store.getLastBar()?.volume, 25);

  // 2. Duplicate suppression (same seq)
  const rDup = store.ingestTick({ time: baseTime + 135_000, price: 110, volume: 5, seq: 's1' });
  assert.equal(rDup.status, 'duplicate_ignored');
  assert.equal(store.telemetry.duplicates, 1);
  assert.equal(store.getLastBar()?.volume, 25);

  // 3. Out-of-order tick into earlier candle (bar 1) must not corrupt live tip
  const rOoo = store.ingestTick({ time: baseTime + 65_000, price: 112, volume: 4, seq: 's2' });
  assert.equal(rOoo.status, 'out_of_order_merged');
  assert.equal(store.getBar(1)?.high, 112);
  assert.equal(store.getLastBar()?.close, 110);

  // 4. Gap detection (jump 4 minutes ahead)
  const rGap = store.ingestTick({ time: baseTime + 360_000, price: 115, volume: 8, seq: 's3' });
  assert.equal(rGap.status, 'appended');
  assert.equal(rGap.gapDetected, true);
  assert.equal(store.gaps.length, 1);
  assert.equal(store.gaps[0].missingBars, 3);

  // 5. Reconnect backfill heals the gap idempotently
  const healed = store.mergeBackfill([
    { time: baseTime + 180_000, open: 110, high: 111, low: 109, close: 111, volume: 12 },
    { time: baseTime + 240_000, open: 111, high: 113, low: 110, close: 112, volume: 11 },
    { time: baseTime + 300_000, open: 112, high: 115, low: 111, close: 114, volume: 14 },
  ]);
  assert.equal(healed, 3);
  assert.equal(store.gaps.length, 0);
  assert.equal(store.length, 7);
});

test('SeriesStore: auto-normalizes TradingView-style Unix seconds and milliseconds seamlessly', () => {
  const store = new SeriesStore();
  // Pass timestamps in Unix SECONDS (1700000040 = 2023-11-14T22:14:00Z)
  store.setHistory(
    [
      { time: 1700000040, open: 100, high: 102, low: 99, close: 101, volume: 10 },
      { time: 1700000100, open: 101, high: 103, low: 100, close: 102, volume: 12 },
    ],
    '1m'
  );
  assert.equal(store.length, 2);
  assert.equal(store.getBar(0)?.time, 1700000040_000);
  // Ingest live tick also in Unix SECONDS
  const res = store.ingestTick({ time: 1700000115, price: 104, volume: 3, seq: 'sec-1' });
  assert.equal(res.status, 'updated');
  assert.equal(store.getLastBar()?.high, 104);
});

test('SeriesStore: aggregates 1m bars into 5m bars losslessly', () => {
  const store = new SeriesStore();
  const t0 = 1_700_000_100_000; // divisible by 300_000
  const bars: Bar[] = [];
  for (let i = 0; i < 10; i++) {
    bars.push({
      time: t0 + i * 60_000,
      open: 100 + i,
      high: 102 + i,
      low: 98 + i,
      close: 101 + i,
      volume: 10,
    });
  }
  store.setHistory(bars, '1m');
  assert.equal(store.length, 10);

  store.setTimeframe('5m');
  assert.equal(store.length, 2);
  assert.equal(store.getBar(0)?.open, 100);
  assert.equal(store.getBar(0)?.high, 106);
  assert.equal(store.getBar(0)?.low, 98);
  assert.equal(store.getBar(0)?.close, 105);
  assert.equal(store.getBar(0)?.volume, 50);
});

test('Elastic TimeScale: exact round-trip indexToX <-> xToIndex in uniform and entropy-warped space', () => {
  const bars = generateHistoricalBars(250, '1m', 50000, 99);
  const metrics = computeSeriesMetrics(bars);
  const ts = new TimeScale();
  ts.setLayout(0, 1000);

  for (const mode of ['clock', 'volume', 'entropy'] as const) {
    const weights = buildWarpWeights(metrics, mode, mode === 'clock' ? 0 : 1);
    ts.setWeights(weights, false);
    ts.fitRecent(80, 20);

    for (let i = 180; i < 245; i++) {
      const cx = ts.indexToX(i);
      const recovered = ts.xToIndex(cx);
      assert.equal(recovered, i, `Mismatch in mode=${mode} for index ${i}`);
    }

    // Cursor-anchored zoom must keep the logical coordinate under anchorX invariant
    const anchorX = 420;
    const beforeLogical = ts.xToLogical(anchorX);
    ts.zoomAtPixel(anchorX, 1.45);
    const afterLogical = ts.xToLogical(anchorX);
    assert.ok(Math.abs(beforeLogical - afterLogical) < 1e-6);
  }
});

test('PriceScale: nice ticks and auto-fit', () => {
  const ps = new PriceScale();
  ps.setLayout(10, 400);
  const bars = generateHistoricalBars(60, '1m', 1000, 42);
  ps.fitVisible(bars, 0, 59);
  const ticks = ps.getTicks(6);
  assert.ok(ticks.length >= 3);
  for (let i = 1; i < ticks.length; i++) {
    assert.ok(ticks[i] > ticks[i - 1]);
  }
});

test('QuantumField: detects planted historical twin with >0.95 correlation and ordered quantile bands', () => {
  const bars = generateHistoricalBars(240, '1m', 1000, 7);
  // Plant an exact 16-bar motif at index 40 and repeat it at the live tail
  const motif = [0, 0.004, 0.009, 0.006, 0.012, 0.018, 0.015, 0.022, 0.019, 0.014, 0.017, 0.024, 0.028, 0.025, 0.031, 0.035];
  for (let k = 0; k < motif.length; k++) {
    const p1 = 1000 * (1 + motif[k]);
    bars[40 + k] = { ...bars[40 + k], open: p1, high: p1 * 1.001, low: p1 * 0.999, close: p1 };
    const tailIdx = bars.length - motif.length + k;
    const p2 = 1200 * (1 + motif[k]);
    bars[tailIdx] = { ...bars[tailIdx], open: p2, high: p2 * 1.001, low: p2 * 0.999, close: p2 };
  }

  const metrics = computeSeriesMetrics(bars);
  const q = computeQuantumField(bars, metrics, { windowSize: 16, horizon: 15, maxMatches: 5 });
  if (!q) throw new Error('Expected non-null QuantumFieldResult');
  assert.ok(q.matches.length >= 1);
  assert.ok(q.matches[0].similarity > 0.95, `Expected >0.95 similarity, got ${q.matches[0].similarity}`);
  assert.equal(q.matches[0].startIndex, 40);

  for (let s = 0; s < q.horizon; s++) {
    assert.ok(q.lowerBand[s] <= q.medianPath[s] + 1e-6);
    assert.ok(q.medianPath[s] <= q.upperBand[s] + 1e-6);
  }
});

test('Headless portability & O(visible) scaling: builds DisplayList for 10,000 bars in Node with zero DOM', () => {
  const bars = generateHistoricalBars(10_000, '1m', 65000, 2026);
  const t0 = performance.now();
  const engine = new ChartEngine({ symbol: 'BTCUSDT', timeframe: '1m' });
  engine.resize(1200, 640, 2);
  engine.setHistory(bars, '1m');
  engine.setTimeWarp('entropy', 0.9);
  const scene = buildScene(engine, DARK_THEME);
  const elapsed = performance.now() - t0;

  assert.ok(scene.length > 100);
  // Scene should only contain visible bars (~90), NOT all 10,000 bars!
  assert.ok(scene.length < 4000, `Scene bloated (${scene.length} cmds) — should be O(visible)`);
  assert.ok(elapsed < 400, `10k-bar init + quantum + scene took too long: ${elapsed.toFixed(1)}ms`);
});

test('Zero idle CPU: tickAnimation settles cleanly after live tick arrival ripple', () => {
  const engine = new ChartEngine({ symbol: 'BTCUSDT', timeframe: '1m' });
  engine.resize(900, 500, 1);
  const bars = generateHistoricalBars(120, '1m', 50000, 11);
  engine.setHistory(bars, '1m');
  engine.markClean();

  const last = bars[bars.length - 1];
  engine.ingestTick({ time: last.time + 10_000, price: last.close * 1.001, volume: 3, seq: 'p1' });
  assert.equal(engine.isDirty, true);

  // Advance ~1.2s in 30ms frames; ripple should decay to 0 and stop dirtying
  for (let i = 0; i < 40; i++) {
    engine.markClean();
    engine.tickAnimation(30);
  }
  engine.markClean();
  assert.equal(engine.tickAnimation(16), false, 'Engine should be 0% CPU idle after ripple settles');
});

test('Data hygiene: raw series arrays are private and never exposed on enumerable keys or JSON', () => {
  const store = new SeriesStore();
  store.setHistory(generateHistoricalBars(100, '1m', 60000, 55), '1m');
  assert.deepEqual(Object.keys(store), []);
  assert.equal(JSON.stringify(store), '{}');
});

test('Out-of-order historical bar insertion preserves viewport without layout jump', () => {
  const engine = new ChartEngine({ symbol: 'BTCUSDT', timeframe: '1m' });
  engine.resize(1000, 500, 1);
  const bars = generateHistoricalBars(150, '1m', 60000, 33);
  // Remove bar at index 20 to create a historical hole
  const missingTime = bars[20].time;
  bars.splice(20, 1);
  engine.setHistory(bars, '1m');

  const lastIdxBefore = engine.store.length - 1;
  const lastXBefore = engine.timeScale.indexToX(lastIdxBefore);

  // Insert out-of-order tick into the historical hole at index 20
  const res = engine.ingestTick({ time: missingTime, price: 60100, volume: 5, seq: 'ooo-hole' });
  assert.equal(res.status, 'out_of_order_merged');

  const lastIdxAfter = engine.store.length - 1;
  const lastXAfter = engine.timeScale.indexToX(lastIdxAfter);
  assert.ok(
    Math.abs(lastXAfter - lastXBefore) < 0.5,
    `Viewport jumped on out-of-order insert: before=${lastXBefore}, after=${lastXAfter}`
  );
});

test('Lifecycle & zero-leak proof: KairosChart.destroy() cleans up every listener, RAF, ResizeObserver, and canvas', async () => {
  const { KairosChart } = await import('../src/platform/kairos-chart.ts');

  let activeListeners = 0;
  let activeRafs = new Set<number>();
  let nextRaf = 1;
  let activeObservers = 0;
  const children: unknown[] = [];

  const mockCtx = {
    save() {},
    restore() {},
    setTransform() {},
    fillRect() {},
    strokeRect() {},
    beginPath() {},
    rect() {},
    clip() {},
    moveTo() {},
    lineTo() {},
    quadraticCurveTo() {},
    closePath() {},
    fill() {},
    stroke() {},
    arc() {},
    setLineDash() {},
    fillText() {},
    createLinearGradient() {
      return { addColorStop() {} };
    },
  };

  const makeEl = () => ({
    style: {} as Record<string, string>,
    width: 0,
    height: 0,
    parentNode: null as unknown,
    setAttribute() {},
    getContext: () => mockCtx,
    getBoundingClientRect: () => ({ left: 0, top: 0, width: 800, height: 460 }),
    addEventListener() {
      activeListeners++;
    },
    removeEventListener() {
      activeListeners--;
    },
    setPointerCapture() {},
    releasePointerCapture() {},
    hasPointerCapture: () => false,
    appendChild(child: { parentNode: unknown }) {
      child.parentNode = this;
      children.push(child);
    },
    removeChild(child: { parentNode: unknown }) {
      const idx = children.indexOf(child);
      if (idx >= 0) children.splice(idx, 1);
      child.parentNode = null;
    },
  });

  const g = globalThis as unknown as Record<string, unknown>;
  const origDoc = g.document;
  const origWin = g.window;
  const origRaf = g.requestAnimationFrame;
  const origCaf = g.cancelAnimationFrame;
  const origRO = g.ResizeObserver;

  try {
    g.document = { createElement: () => makeEl() };
    g.window = {
      devicePixelRatio: 1,
      addEventListener() {
        activeListeners++;
      },
      removeEventListener() {
        activeListeners--;
      },
    };
    g.requestAnimationFrame = () => {
      const id = nextRaf++;
      activeRafs.add(id);
      return id;
    };
    g.cancelAnimationFrame = (id: number) => {
      activeRafs.delete(id);
    };
    g.ResizeObserver = class {
      observe() {
        activeObservers++;
      }
      disconnect() {
        activeObservers--;
      }
    };

    const container = makeEl() as unknown as HTMLElement;
    const chart = new KairosChart(container, { symbol: 'BTCUSDT', timeframe: '1m' });
    chart.setHistory(generateHistoricalBars(120, '1m', 65000, 12), '1m');

    assert.ok(activeListeners > 0);
    // True on-demand RAF: 0 idle RAF loops scheduled after synchronous setHistory paint!
    assert.equal(activeRafs.size, 0, 'Should schedule 0 idle RAF loops when no animation is active');
    // Live tick wakes the on-demand RAF loop
    const lastBar = chart.getSnapshot().lastBar!;
    chart.updateTick({ time: lastBar.time + 5_000, price: lastBar.close * 1.001, volume: 2, seq: 'wake-1' });
    assert.equal(activeRafs.size, 1);
    assert.equal(activeObservers, 1);
    assert.equal(children.length, 1);

    chart.destroy();

    assert.equal(chart.isDestroyed, true);
    assert.equal(activeListeners, 0, 'Leaked DOM/window event listeners after destroy()');
    assert.equal(activeRafs.size, 0, 'Leaked requestAnimationFrame loop after destroy()');
    assert.equal(activeObservers, 0, 'Leaked ResizeObserver after destroy()');
    assert.equal(children.length, 0, 'Canvas not removed from container on destroy()');
    assert.throws(() => chart.resetView(), /destroyed/);
  } finally {
    g.document = origDoc;
    g.window = origWin;
    g.requestAnimationFrame = origRaf;
    g.cancelAnimationFrame = origCaf;
    g.ResizeObserver = origRO;
  }
});

test('Regression: jumpToLive converges cleanly on short series without infinite RAF spin', () => {
  const engine = new ChartEngine({ symbol: 'BTCUSDT', timeframe: '1m' });
  engine.resize(1400, 600, 1);
  engine.setHistory(generateHistoricalBars(15, '1m', 65000, 77), '1m');
  engine.jumpToLive();
  for (let i = 0; i < 60; i++) {
    engine.markClean();
    engine.tickAnimation(16);
  }
  engine.markClean();
  assert.equal(engine.tickAnimation(16), false, 'jumpToLive must converge to 0% idle CPU');
});

test('Regression: downward setTimeframe is safely rejected and negative tick timestamps are ignored', () => {
  const store = new SeriesStore();
  store.setHistory(generateHistoricalBars(60, '15m', 65000, 88), '15m');
  assert.equal(store.setTimeframe('1m'), false);
  assert.equal(store.timeframe, '15m');
  assert.equal(store.gaps.length, 0);

  const bad = store.ingestTick({ time: -5000, price: 65000, volume: 1 });
  assert.equal(bad.status, 'invalid_ignored');
  assert.equal(store.length, 60);
});

test('Regression: getSnapshot() returns cloned Bar objects (mutating snapshot never mutates store)', () => {
  const engine = new ChartEngine({ symbol: 'BTCUSDT', timeframe: '1m' });
  engine.setHistory(generateHistoricalBars(50, '1m', 65000, 99), '1m');
  const snap = engine.getSnapshot();
  const originalClose = snap.lastBar!.close;
  snap.lastBar!.close = 1;
  assert.equal(engine.store.getLastBar()?.close, originalClose);
});

test('Regression: setTimeWarp smoothly morphs back to clock and applies immediately when strength is explicit', () => {
  const engine = new ChartEngine({ symbol: 'BTCUSDT', timeframe: '1m' });
  engine.resize(1000, 500, 1);
  engine.setHistory(generateHistoricalBars(120, '1m', 65000, 101), '1m');
  engine.setTimeWarp('entropy', 0.9);
  assert.equal(engine.features.timeWarpStrength, 0.9);
  // Morph back to clock smoothly (should not snap immediately to 0)
  engine.setTimeWarp('clock');
  engine.tickAnimation(16);
  assert.ok(engine.features.timeWarpStrength > 0.1 && engine.features.timeWarpStrength < 0.9);
});

test('Regression: Elastic Time-Warp weights are strictly causal (100x live spike never shifts history)', () => {
  const bars = generateHistoricalBars(120, '1m', 65000, 303);
  const m1 = computeSeriesMetrics(bars);
  const prevVolW50 = m1.volumeWeight[50];
  const prevEntW50 = m1.entropyWeight[50];

  // Append a massive 100x volume & 10% range spike at the live tip
  const last = bars[bars.length - 1];
  bars.push({
    time: last.time + 60_000,
    open: last.close,
    high: last.close * 1.1,
    low: last.close * 0.92,
    close: last.close * 1.08,
    volume: last.volume * 100,
  });
  const m2 = computeSeriesMetrics(bars);
  assert.equal(m2.volumeWeight[50], prevVolW50, 'Historical volumeWeight must not drift retroactively');
  assert.equal(m2.entropyWeight[50], prevEntW50, 'Historical entropyWeight must not drift retroactively');
});

test('Regression: LiveTick high/low intra-push wicks merge cleanly and getSnapshot().quantum is deeply isolated', () => {
  const engine = new ChartEngine({ symbol: 'BTCUSDT', timeframe: '1m' });
  const bars = generateHistoricalBars(120, '1m', 65000, 404);
  engine.setHistory(bars, '1m');

  const last = bars[bars.length - 1];
  engine.ingestTick({
    time: last.time + 10_000,
    price: last.close,
    high: last.high + 250,
    low: last.low - 250,
    volume: 5,
    seq: 'wick-1',
  });
  assert.equal(engine.store.getLastBar()?.high, last.high + 250);
  assert.equal(engine.store.getLastBar()?.low, last.low - 250);

  const snap = engine.getSnapshot();
  if (!snap.quantum) throw new Error('Expected quantum field');
  const origMed = snap.quantum.medianPath[0];
  snap.quantum.medianPath[0] = -999;
  assert.equal(engine.quantum?.medianPath[0], origMed);
});

test('Portability: buildScene emits only semantic FontTokens (zero CSS font strings) and is deterministic with nowMs', () => {
  const engine = new ChartEngine({ symbol: 'BTCUSDT', timeframe: '1m' });
  engine.resize(1000, 500, 1);
  const bars = generateHistoricalBars(100, '1m', 65000, 505);
  engine.setHistory(bars, '1m');

  const fixedNow = bars[bars.length - 1].time + 20_000;
  const s1 = buildScene(engine, DARK_THEME, fixedNow);
  const s2 = buildScene(engine, DARK_THEME, fixedNow);
  assert.deepEqual(s1, s2, 'buildScene must be 100% deterministic for a given nowMs');

  const validTokens = new Set(['mono11', 'mono10', 'sans11', 'sans10']);
  for (const cmd of s1) {
    if (cmd.type === 'text') {
      assert.ok(validTokens.has(cmd.font), `Unexpected raw font string in core DisplayList: ${cmd.font}`);
    }
  }
});

test('Regression: smooth trend never underflows Quantum cone and projected prices stay positive', () => {
  const t0 = 1_700_000_040_000;
  const smoothTrend: Bar[] = [];
  let p = 100;
  for (let i = 0; i < 80; i++) {
    const next = p * 1.006; // Very smooth 0.6%/bar steady uptrend
    smoothTrend.push({ time: t0 + i * 60_000, open: p, high: next, low: p, close: next, volume: 10 });
    p = next;
  }
  const metrics = computeSeriesMetrics(smoothTrend);
  const q = computeQuantumField(smoothTrend, metrics, { windowSize: 16, horizon: 20 });
  if (!q) throw new Error('Expected QuantumFieldResult on smooth trend');
  assert.ok(q.medianPath[q.horizon - 1] > q.anchorPrice, 'Smooth uptrend median should project upward, not collapse to anchorPrice');
  assert.ok(q.outerLower[q.horizon - 1] > 0, 'Projected prices must stay strictly positive');
});

test('Regression: flat-price, zero-volume, NaN scale inputs, and TwelveData daily UTC parsing', () => {
  const t0 = 1_700_000_040_000;
  const flatBars: Bar[] = Array.from({ length: 40 }, (_, i) => ({
    time: t0 + i * 60_000,
    open: 1.12,
    high: 1.12,
    low: 1.12,
    close: 1.12,
    volume: 0,
  }));
  const m = computeSeriesMetrics(flatBars);
  assert.equal(m.entropy[39], 1, 'Dead-flat market must have H=1 (zero directional info)');
  assert.equal(m.volumeWeight[39], 1, 'Zero-volume series must keep neutral volumeWeight=1');

  const ts = new TimeScale();
  ts.setLayout(0, 800);
  ts.setWeights(new Float64Array(40).fill(1), false);
  ts.fitRecent(30, 10);
  const before = ts.leftLogical;
  ts.panByPixels(Number.NaN);
  ts.zoomAtPixel(Number.NaN, Number.NaN);
  assert.equal(ts.leftLogical, before, 'NaN pan/zoom must never corrupt TimeScale');

  assert.equal(parseTwelveDataUtc('2026-04-01'), Date.parse('2026-04-01T00:00:00Z'));
  assert.equal(parseTwelveDataUtc('2026-04-01 09:30:00'), Date.parse('2026-04-01T09:30:00Z'));
});

test('Regression: toggling Time-Warp while scrolled back in history pins visible center without teleporting', () => {
  const bars = generateHistoricalBars(600, '1m', 50000, 707);
  const metrics = computeSeriesMetrics(bars);
  const ts = new TimeScale();
  ts.setLayout(0, 900);
  ts.setWeights(buildWarpWeights(metrics, 'clock', 0), false);
  ts.fitRecent(80, 20);

  // Scroll way back to inspect bar ~120
  ts.setLeftLogical(ts.getLeftLogicalForCenter(120));
  const centerBefore = ts.xToIndex(450);

  // Switch to 100% Entropy Warp
  ts.setWeights(buildWarpWeights(metrics, 'entropy', 1), true);
  const centerAfter = ts.xToIndex(450);
  assert.ok(
    Math.abs(centerAfter - centerBefore) <= 2,
    `History viewport teleported on Time-Warp toggle: before=${centerBefore}, after=${centerAfter}`
  );
});

test('Regression: mid-glide resize, resize(NaN), custom ChartTheme, 1-bar line, and UTC determinism', () => {
  const engine = new ChartEngine({
    symbol: 'BTCUSDT',
    timeframe: '1d',
    style: 'line',
    theme: { mode: 'dark', bg: '#121212' },
    timezone: 'utc',
  });
  engine.resize(400, 300, 1);
  engine.setHistory(
    [{ time: Date.parse('2026-04-01T00:00:00Z'), open: 100, high: 105, low: 98, close: 103, volume: 10 }],
    '1d'
  );
  // 1-bar line chart must emit a visible circle point marker (not blank!)
  const customTheme = getTheme(engine.theme);
  assert.equal(customTheme.bg, '#121212');
  const scene1 = buildScene(engine, customTheme, Date.parse('2026-04-01T12:00:00Z'));
  assert.ok(scene1.some((c) => c.type === 'circle'));
  assert.ok(scene1.some((c) => c.type === 'text' && c.text === 'Apr 01'), '1d UTC bar must format as Apr 01 in UTC');

  // Mid-glide resize & NaN resize must never cause infinite RAF spin or NaN poisoning
  engine.setHistory(generateHistoricalBars(200, '1m', 65000, 808), '1m');
  engine.jumpToLive();
  engine.resize(1200, 600, 1);
  engine.resize(Number.NaN, 500, 1);
  assert.equal(engine.viewport.width, 1200);
  for (let i = 0; i < 60; i++) {
    engine.markClean();
    engine.tickAnimation(16);
  }
  assert.equal(engine.hasActiveAnimation(), false, 'Mid-glide resize must converge cleanly');

  // setHistory([]) must clear crosshair
  engine.setCrosshair(300, 200);
  engine.setHistory([], '1m');
  assert.equal(engine.getSnapshot().crosshair.active, false);
});

test('Performance: 100 rapid live ticks on 50,000 bars complete in <200ms with O(1) tail metrics', () => {
  const bars = generateHistoricalBars(50_000, '1m', 65000, 909);
  const engine = new ChartEngine({
    symbol: 'BTCUSDT',
    timeframe: '1m',
    features: { showQuantumField: false, showAnalogPaths: false },
  });
  engine.resize(1200, 600, 1);
  engine.setHistory(bars, '1m');

  const last = bars[bars.length - 1];
  const t0 = performance.now();
  for (let i = 1; i <= 100; i++) {
    engine.ingestTick({
      time: last.time + i * 500,
      price: last.close * (1 + (i % 2 === 0 ? 0.0002 : -0.0002)),
      volume: 1.5,
      seq: `perf-${i}`,
    });
  }
  const elapsed = performance.now() - t0;
  assert.ok(elapsed < 200, `100 live ticks on 50k bars too slow: ${elapsed.toFixed(1)}ms`);
});

test('Regression: O(1) updateSeriesMetricsTail matches full computeSeriesMetrics across appends & updates', () => {
  const full = generateHistoricalBars(120, '1m', 65000, 1212);
  const subset = full.slice(0, 100);
  let inc = computeSeriesMetrics(subset);
  for (let i = 100; i < 120; i++) {
    subset.push(full[i]);
    const next = updateSeriesMetricsTail(subset, inc);
    if (!next) throw new Error('Expected incremental metrics');
    inc = next;
  }
  const ref = computeSeriesMetrics(subset);
  const last = subset.length - 1;
  assert.ok(Math.abs(inc.vwap[last] - ref.vwap[last]) < 1e-6, `VWAP mismatch: ${inc.vwap[last]} vs ${ref.vwap[last]}`);
  assert.ok(Math.abs(inc.meanVol - ref.meanVol) < 1e-9, `meanVol mismatch: ${inc.meanVol} vs ${ref.meanVol}`);
  assert.ok(Math.abs(inc.volumeWeight[last] - ref.volumeWeight[last]) < 1e-9);
  assert.ok(Math.abs(inc.entropyWeight[last] - ref.entropyWeight[last]) < 1e-9);
  assert.ok(Math.abs(inc.entropy[last] - ref.entropy[last]) < 1e-9);
});

test('Regression: mergeBackfill of older history while scrolled back pins exact candle timestamp (zero teleport)', () => {
  const all = generateHistoricalBars(500, '1m', 65000, 1313);
  const engine = new ChartEngine({ symbol: 'BTCUSDT', timeframe: '1m' });
  engine.resize(1000, 500, 1);
  engine.setHistory(all.slice(200), '1m');

  // Scroll back to inspect bar index 60 (timestamp = all[260].time)
  engine.timeScale.setLeftLogical(engine.timeScale.getLeftLogicalForCenter(60));
  const centerIdxBefore = engine.timeScale.xToIndex(engine.layout.plotWidth * 0.5);
  const centerTimeBefore = engine.store.getBar(centerIdxBefore)!.time;

  // Backfill 200 older historical bars [0..199]
  engine.mergeBackfill(all.slice(0, 200));
  const centerIdxAfter = engine.timeScale.xToIndex(engine.layout.plotWidth * 0.5);
  const centerTimeAfter = engine.store.getBar(centerIdxAfter)!.time;

  assert.equal(centerTimeAfter, centerTimeBefore, 'Scrolled-back viewport must stay anchored to the exact candle timestamp');
});
