import {
  BinanceLiveFeed,
  ChartFeatures,
  ChartStyle,
  KairosChart,
  SimulatedLiveFeed,
  StateSnapshot,
  TimeWarpMode,
  Timeframe,
  formatPrice,
  generateHistoricalBars,
} from '../src/index.ts';

const SYMBOL_SEEDS: Record<string, { price: number; seed: number }> = {
  BTCUSDT: { price: 68420, seed: 1337 },
  ETHUSDT: { price: 3480, seed: 4242 },
  SOLUSDT: { price: 168.5, seed: 9001 },
};

const mount = document.getElementById('chart-mount') as HTMLElement;
const multiGrid = document.getElementById('multi-grid') as HTMLElement;
const symbolSelect = document.getElementById('symbol-select') as HTMLSelectElement;
const warpSlider = document.getElementById('warp-slider') as HTMLInputElement;
const warpPct = document.getElementById('warp-pct') as HTMLElement;
const feedToggle = document.getElementById('feed-toggle') as HTMLButtonElement;
const feedLabel = document.getElementById('feed-label') as HTMLElement;
const ohlcHud = document.getElementById('ohlc-hud') as HTMLElement;
const btnJumpLive = document.getElementById('btn-jump-live') as HTMLButtonElement;
const btnAutoScale = document.getElementById('btn-auto-scale') as HTMLButtonElement;
const regimeBadge = document.getElementById('regime-badge') as HTMLElement;
const entropyVal = document.getElementById('entropy-val') as HTMLElement;
const biasVal = document.getElementById('bias-val') as HTMLElement;
const biasBarFill = document.getElementById('bias-bar-fill') as HTMLElement;
const analogList = document.getElementById('analog-list') as HTMLElement;
const barCountLabel = document.getElementById('bar-count-label') as HTMLElement;
const tEvents = document.getElementById('t-events') as HTMLElement;
const tOoo = document.getElementById('t-ooo') as HTMLElement;
const tDupes = document.getElementById('t-dupes') as HTMLElement;
const tGaps = document.getElementById('t-gaps') as HTMLElement;
const perfLine = document.getElementById('perf-line') as HTMLElement;

let currentSymbol = 'BTCUSDT';
let currentTimeframe: Timeframe = '1m';
let currentStyle: ChartStyle = 'candles';
let feedMode: 'binance' | 'simulated' = 'binance';
let layoutMode: '1x' | '3x' = '1x';

const sharedFeatures: ChartFeatures = {
  showVolume: true,
  showEma: true,
  showEntropyRibbon: true,
  showQuantumField: true,
  showAnalogPaths: true,
  showGapSeams: true,
  timeWarpMode: 'clock',
  timeWarpStrength: 0,
};

let simFeed: SimulatedLiveFeed | null = null;
let binanceFeed: BinanceLiveFeed | null = null;
let chart: KairosChart | null = null;
let lastLoadedHistory: ReturnType<typeof generateHistoricalBars> = [];

interface MultiSlot {
  symbol: string;
  cellEl: HTMLElement;
  tagEl: HTMLElement;
  chart: KairosChart;
  binance: BinanceLiveFeed | null;
  sim: SimulatedLiveFeed | null;
  unsub: () => void;
  history: ReturnType<typeof generateHistoricalBars>;
}
let multiSlots: MultiSlot[] = [];
let focusedMultiIndex = 0;

function activeTheme(): 'dark' | 'light' {
  return document.body.classList.contains('light') ? 'light' : 'dark';
}

function createChart(target: HTMLElement, symbol: string, isPrimary = true): KairosChart {
  const instance = new KairosChart(target, {
    symbol,
    timeframe: currentTimeframe,
    style: currentStyle,
    theme: activeTheme(),
    features: { ...sharedFeatures },
  });

  if (isPrimary) {
    instance.subscribe(renderInspector);
  }
  return instance;
}

function stopPrimaryFeeds(): void {
  simFeed?.stop();
  simFeed = null;
  binanceFeed?.stop();
  binanceFeed = null;
}

function startFeedOnInstance(
  targetChart: KairosChart,
  symbol: string,
  mode: 'binance' | 'simulated',
  isPrimary: boolean,
  onAssigned: (bn: BinanceLiveFeed | null, sim: SimulatedLiveFeed | null) => void,
  onHistoryCaptured?: (bars: ReturnType<typeof generateHistoricalBars>) => void
): void {
  targetChart.setSymbol(symbol);

  if (mode === 'binance') {
    if (isPrimary) updateFeedPill('reconnecting', 'BINANCE · CONNECTING');
    const bn = new BinanceLiveFeed(symbol, currentTimeframe, {
      onHistory: (bars) => {
        onHistoryCaptured?.(bars);
        if (!targetChart.isDestroyed) targetChart.setHistory(bars, currentTimeframe);
      },
      onTick: (tick) => {
        if (!targetChart.isDestroyed) targetChart.updateTick(tick);
      },
      onBackfill: (bars) => {
        if (!targetChart.isDestroyed) targetChart.mergeBackfill(bars);
      },
      onConnectionChange: (state) => {
        if (!targetChart.isDestroyed) targetChart.setConnectionState(state);
        if (isPrimary) {
          if (state === 'connected') updateFeedPill('connected', 'LIVE · BINANCE');
          else if (state === 'reconnecting') updateFeedPill('reconnecting', 'BINANCE · RECONNECT');
          else updateFeedPill('disconnected', 'BINANCE · OFFLINE');
        }
      },
      onError: () => {
        if (targetChart.isDestroyed) return;
        if (isPrimary) feedMode = 'simulated';
        startFeedOnInstance(targetChart, symbol, 'simulated', isPrimary, onAssigned, onHistoryCaptured);
      },
    });
    onAssigned(bn, null);
    void bn.start();
    return;
  }

  const preset = SYMBOL_SEEDS[symbol] ?? SYMBOL_SEEDS.BTCUSDT;
  const history = generateHistoricalBars(420, currentTimeframe, preset.price, preset.seed);
  onHistoryCaptured?.(history);
  targetChart.setHistory(history, currentTimeframe);

  const last = history[history.length - 1];
  const sim = new SimulatedLiveFeed(last, currentTimeframe, {
    onTick: (tick) => {
      if (!targetChart.isDestroyed) targetChart.updateTick(tick);
    },
    onConnectionChange: (state) => {
      if (!targetChart.isDestroyed) targetChart.setConnectionState(state);
      if (isPrimary) {
        if (state === 'reconnecting') updateFeedPill('reconnecting', 'RECONNECTING…');
        else updateFeedPill('connected', 'SIMULATED · 1Hz');
      }
    },
    onBackfill: (bars) => {
      if (!targetChart.isDestroyed) targetChart.mergeBackfill(bars);
    },
  });
  onAssigned(null, sim);
  sim.start(950);
}

function startPrimaryFeed(): void {
  stopPrimaryFeeds();
  if (!chart || chart.isDestroyed) {
    chart = createChart(mount, currentSymbol, true);
  }
  startFeedOnInstance(
    chart,
    currentSymbol,
    feedMode,
    true,
    (bn, sim) => {
      binanceFeed = bn;
      simFeed = sim;
    },
    (bars) => {
      lastLoadedHistory = bars.slice();
    }
  );
}

function destroyMultiGrid(): void {
  for (const slot of multiSlots) {
    slot.unsub();
    slot.binance?.stop();
    slot.sim?.stop();
    slot.chart.destroy();
    slot.cellEl.onclick = null;
    slot.cellEl.classList.remove('focused');
  }
  multiSlots = [];
  focusedMultiIndex = 0;
}

function focusMultiSlot(idx: number): void {
  focusedMultiIndex = idx;
  multiSlots.forEach((s, i) => s.cellEl.classList.toggle('focused', i === idx));
  const slot = multiSlots[idx];
  if (slot) {
    currentSymbol = slot.symbol;
    symbolSelect.value = slot.symbol;
    renderInspector(slot.chart.getSnapshot());
  }
}

function enterMultiGrid(): void {
  // Cleanly destroy the 1x chart so we run strictly 3 instances (never 4!)
  stopPrimaryFeeds();
  chart?.destroy();
  chart = null;

  destroyMultiGrid();
  mount.classList.add('hidden');
  ohlcHud.classList.add('hidden');
  btnJumpLive.classList.add('hidden');
  btnAutoScale.classList.add('hidden');
  multiGrid.classList.remove('hidden');

  const specs: Array<{ sym: string; id: string }> = [
    { sym: 'BTCUSDT', id: 'mount-btc' },
    { sym: 'ETHUSDT', id: 'mount-eth' },
    { sym: 'SOLUSDT', id: 'mount-sol' },
  ];

  for (let i = 0; i < specs.length; i++) {
    const el = document.getElementById(specs[i].id) as HTMLElement;
    const cellEl = el.parentElement as HTMLElement;
    const tagEl = cellEl.querySelector('.multi-tag') as HTMLElement;
    const c = createChart(el, specs[i].sym, false);
    const unsub = c.subscribe((snap) => {
      const last = snap.lastBar;
      if (last && tagEl) {
        const pct = (((last.close - last.open) / Math.max(1e-9, last.open)) * 100).toFixed(2);
        const sign = last.close >= last.open ? '+' : '';
        tagEl.textContent = `${specs[i].sym} · ${formatPrice(last.close)} (${sign}${pct}%)`;
      }
      if (layoutMode === '3x' && focusedMultiIndex === i) {
        renderInspector(snap);
      }
    });
    const slot: MultiSlot = {
      symbol: specs[i].sym,
      cellEl,
      tagEl,
      chart: c,
      binance: null,
      sim: null,
      unsub,
      history: [],
    };
    cellEl.onclick = () => focusMultiSlot(i);
    multiSlots.push(slot);
    startFeedOnInstance(
      c,
      specs[i].sym,
      feedMode,
      i === 0,
      (bn, sim) => {
        slot.binance = bn;
        slot.sim = sim;
      },
      (bars) => {
        slot.history = bars.slice();
      }
    );
  }
  focusMultiSlot(0);
}

function exitMultiGrid(): void {
  destroyMultiGrid();
  multiGrid.classList.add('hidden');
  mount.classList.remove('hidden');
  ohlcHud.classList.remove('hidden');
  chart = createChart(mount, currentSymbol, true);
  startPrimaryFeed();
}

function activeCharts(): KairosChart[] {
  if (layoutMode === '3x') return multiSlots.map((s) => s.chart);
  return chart && !chart.isDestroyed ? [chart] : [];
}

function focusedChart(): KairosChart | null {
  if (layoutMode === '3x') {
    return multiSlots[focusedMultiIndex]?.chart ?? null;
  }
  return chart && !chart.isDestroyed ? chart : null;
}

function updateFeedPill(statusClass: string, text: string): void {
  feedToggle.className = `status-pill ${statusClass}`;
  feedLabel.textContent = text;
}

/** XSS-safe DOM builder for the floating OHLCV / Quantum HUD */
function setHudItems(items: Array<{ text?: string; label?: string; value?: string; cls?: string }>): void {
  ohlcHud.replaceChildren();
  for (const item of items) {
    const span = document.createElement('span');
    if (item.text !== undefined) {
      span.className = item.cls ?? 'hud-sym';
      span.textContent = item.text;
    } else {
      span.className = item.cls ? `hud-kv ${item.cls}` : 'hud-kv';
      span.append(document.createTextNode(`${item.label ?? ''} `));
      const strong = document.createElement('strong');
      strong.textContent = item.value ?? '';
      span.append(strong);
    }
    ohlcHud.append(span);
  }
}

function renderInspector(snap: StateSnapshot): void {
  if (layoutMode === '1x') {
    const ch = snap.crosshair;
    const q = snap.quantum;
    if (ch.active && ch.inFuture && q && ch.futureStep >= 1 && ch.futureStep <= q.horizon) {
      const idx = ch.futureStep - 1;
      const med = q.medianPath[idx];
      const lo = q.lowerBand[idx];
      const hi = q.upperBand[idx];
      let localD = 0;
      for (let i = 0; i < q.densityGrid.length; i++) {
        const cell = q.densityGrid[i];
        if (cell.step === ch.futureStep && ch.price >= cell.priceLow && ch.price <= cell.priceHigh) {
          localD = Math.max(localD, cell.density);
        }
      }
      const deltaPct = (((med - q.anchorPrice) / Math.max(1e-9, q.anchorPrice)) * 100).toFixed(2);
      const sign = med >= q.anchorPrice ? '+' : '';
      setHudItems([
        { text: `QUANTUM +${ch.futureStep}b` },
        { label: 'Median', value: `${formatPrice(med)} (${sign}${deltaPct}%)` },
        { label: 'IQR', value: `${formatPrice(lo)}–${formatPrice(hi)}` },
        { label: 'Ψ Density', value: `${Math.round(localD * 100)}%` },
      ]);
    } else {
      const bar = snap.hoveredBar ?? snap.lastBar;
      if (bar) {
        const bull = bar.close >= bar.open;
        const pct = (((bar.close - bar.open) / Math.max(1e-9, bar.open)) * 100).toFixed(2);
        const sign = bull ? '+' : '';
        setHudItems([
          { text: `${snap.symbol} · ${snap.timeframe}` },
          { label: 'O', value: formatPrice(bar.open) },
          { label: 'H', value: formatPrice(bar.high) },
          { label: 'L', value: formatPrice(bar.low) },
          { label: 'C', value: `${formatPrice(bar.close)} (${sign}${pct}%)`, cls: bull ? 'bull' : 'bear' },
          { label: 'V', value: bar.volume.toFixed(1) },
        ]);
      }
    }
    btnJumpLive.classList.toggle('hidden', snap.isAtLiveEdge);
    btnAutoScale.classList.toggle('hidden', snap.priceAutoScale);
  }

  barCountLabel.textContent = `${snap.barCount} bars`;
  tEvents.textContent = String(snap.telemetry.totalEvents);
  tOoo.textContent = String(snap.telemetry.outOfOrder);
  tDupes.textContent = String(snap.telemetry.duplicates);
  tGaps.textContent = String(snap.telemetry.gapsCount);

  const rs = snap.renderStats;
  perfLine.textContent = `${rs.paintMs.toFixed(2)}ms · ${rs.visibleBars}/${snap.barCount} bars · ${rs.commandCount} cmds`;

  const q = snap.quantum;
  if (q) {
    regimeBadge.textContent = q.regime.toUpperCase();
    regimeBadge.className = `regime-badge ${q.regime}`;
    entropyVal.textContent = q.currentEntropy.toFixed(3);

    const biasPct = Math.round(q.bias * 100);
    biasVal.textContent = `${biasPct >= 0 ? '+' : ''}${biasPct}%`;
    const halfW = Math.min(50, Math.abs(biasPct) * 0.5);
    if (biasPct >= 0) {
      biasBarFill.style.left = '50%';
      biasBarFill.style.width = `${halfW}%`;
    } else {
      biasBarFill.style.left = `${50 - halfW}%`;
      biasBarFill.style.width = `${halfW}%`;
    }

    analogList.replaceChildren();
    if (q.matches.length === 0) {
      const empty = document.createElement('div');
      empty.className = 'analog-item';
      empty.textContent = 'No strong analogs (>45%)';
      analogList.append(empty);
    } else {
      q.matches.forEach((m, idx) => {
        const row = document.createElement('div');
        row.className = 'analog-item';
        row.dataset.analog = String(idx);
        row.title = 'Click to glide chart to this historical twin';

        const t = new Date(m.time);
        const hhmm = `${String(t.getHours()).padStart(2, '0')}:${String(t.getMinutes()).padStart(2, '0')}`;
        const left = document.createElement('span');
        left.textContent = `#${idx + 1} · ${Math.round(m.similarity * 100)}% · ${hhmm}`;

        const sign = m.outcomePercent >= 0 ? '+' : '';
        const right = document.createElement('span');
        right.className = m.outcomePercent >= 0 ? 'analog-pos' : 'analog-neg';
        right.textContent = `${sign}${m.outcomePercent.toFixed(2)}%`;

        row.append(left, right);
        analogList.append(row);
      });
    }
  } else {
    regimeBadge.textContent = 'OFF';
    regimeBadge.className = 'regime-badge';
    analogList.replaceChildren();
  }

  const pct = Math.round(snap.features.timeWarpStrength * 100);
  if (document.activeElement !== warpSlider) {
    warpSlider.value = String(pct);
  }
  warpPct.textContent = `${pct}%`;
}

// ---- Boot Live-First ----
chart = createChart(mount, currentSymbol, true);
startPrimaryFeed();

// ---- Wire Controls ----
symbolSelect.addEventListener('change', () => {
  currentSymbol = symbolSelect.value;
  if (layoutMode === '1x') startPrimaryFeed();
  else {
    const idx = multiSlots.findIndex((s) => s.symbol === currentSymbol);
    if (idx >= 0) focusMultiSlot(idx);
  }
});

document.getElementById('tf-group')?.addEventListener('click', (e) => {
  const btn = (e.target as HTMLElement).closest('button[data-tf]') as HTMLButtonElement | null;
  if (!btn) return;
  const tf = btn.dataset.tf as Timeframe;
  if (tf === currentTimeframe) return;
  currentTimeframe = tf;
  document.querySelectorAll('#tf-group .btn').forEach((b) => b.classList.toggle('active', b === btn));
  if (layoutMode === '3x') {
    enterMultiGrid();
  } else {
    startPrimaryFeed();
  }
});

document.getElementById('style-group')?.addEventListener('click', (e) => {
  const btn = (e.target as HTMLElement).closest('button[data-style]') as HTMLButtonElement | null;
  if (!btn) return;
  currentStyle = btn.dataset.style as ChartStyle;
  document.querySelectorAll('#style-group .btn').forEach((b) => b.classList.toggle('active', b === btn));
  activeCharts().forEach((c) => c.setStyle(currentStyle));
});

document.getElementById('warp-group')?.addEventListener('click', (e) => {
  const btn = (e.target as HTMLElement).closest('button[data-warp]') as HTMLButtonElement | null;
  if (!btn) return;
  const mode = btn.dataset.warp as TimeWarpMode;
  document.querySelectorAll('#warp-group .btn').forEach((b) => b.classList.toggle('active', b === btn));
  sharedFeatures.timeWarpMode = mode;
  sharedFeatures.timeWarpStrength = mode === 'clock' ? 0 : sharedFeatures.timeWarpStrength > 0.05 ? sharedFeatures.timeWarpStrength : 0.85;
  activeCharts().forEach((c) => c.setTimeWarp(mode));
});

warpSlider.addEventListener('input', () => {
  const strength = Number(warpSlider.value) / 100;
  let mode = sharedFeatures.timeWarpMode;
  if (strength > 0 && mode === 'clock') {
    mode = 'entropy';
    document
      .querySelectorAll('#warp-group .btn')
      .forEach((b) => b.classList.toggle('active', (b as HTMLElement).dataset.warp === 'entropy'));
  }
  sharedFeatures.timeWarpMode = mode;
  sharedFeatures.timeWarpStrength = strength;
  activeCharts().forEach((c) => c.setFeatures({ timeWarpMode: mode, timeWarpStrength: strength }));
});

const toggleQuantum = document.getElementById('toggle-quantum') as HTMLButtonElement;
toggleQuantum.addEventListener('click', () => {
  const next = !toggleQuantum.classList.contains('active');
  toggleQuantum.classList.toggle('active', next);
  sharedFeatures.showQuantumField = next;
  sharedFeatures.showAnalogPaths = next;
  activeCharts().forEach((c) => c.setFeatures({ showQuantumField: next, showAnalogPaths: next }));
});

const toggleEma = document.getElementById('toggle-ema') as HTMLButtonElement;
toggleEma.addEventListener('click', () => {
  const next = !toggleEma.classList.contains('active');
  toggleEma.classList.toggle('active', next);
  sharedFeatures.showEma = next;
  activeCharts().forEach((c) => c.setFeatures({ showEma: next }));
});

const toggleGaps = document.getElementById('toggle-gaps') as HTMLButtonElement;
toggleGaps.addEventListener('click', () => {
  const next = !toggleGaps.classList.contains('active');
  toggleGaps.classList.toggle('active', next);
  sharedFeatures.showGapSeams = next;
  activeCharts().forEach((c) => c.setFeatures({ showGapSeams: next }));
});

document.getElementById('layout-group')?.addEventListener('click', (e) => {
  const btn = (e.target as HTMLElement).closest('button[data-layout]') as HTMLButtonElement | null;
  if (!btn) return;
  const next = btn.dataset.layout as '1x' | '3x';
  if (next === layoutMode) return;
  layoutMode = next;
  document.querySelectorAll('#layout-group .btn').forEach((b) => b.classList.toggle('active', b === btn));
  if (layoutMode === '3x') {
    enterMultiGrid();
  } else {
    exitMultiGrid();
  }
});

const btnTheme = document.getElementById('btn-theme') as HTMLButtonElement;
btnTheme.addEventListener('click', () => {
  const isLight = document.body.classList.toggle('light');
  btnTheme.textContent = isLight ? 'Dark' : 'Light';
  activeCharts().forEach((c) => c.setTheme(isLight ? 'light' : 'dark'));
});

document.getElementById('btn-reset')?.addEventListener('click', () => {
  activeCharts().forEach((c) => c.resetView());
});

btnJumpLive.addEventListener('click', () => {
  focusedChart()?.jumpToLive();
});

btnAutoScale.addEventListener('click', () => {
  focusedChart()?.resetView();
});

feedToggle.addEventListener('click', () => {
  feedMode = feedMode === 'simulated' ? 'binance' : 'simulated';
  if (layoutMode === '3x') enterMultiGrid();
  else startPrimaryFeed();
});

analogList.addEventListener('mouseover', (e) => {
  const item = (e.target as HTMLElement).closest('.analog-item[data-analog]') as HTMLElement | null;
  if (item) focusedChart()?.highlightAnalog(Number(item.dataset.analog));
});
analogList.addEventListener('mouseleave', () => {
  focusedChart()?.highlightAnalog(null);
});
analogList.addEventListener('click', (e) => {
  const item = (e.target as HTMLElement).closest('.analog-item[data-analog]') as HTMLElement | null;
  if (item) focusedChart()?.focusAnalog(Number(item.dataset.analog));
});

// ---- Chaos Edge-Case Deck (works cleanly on BOTH Live Binance WS and Simulator!) ----
document.getElementById('chaos-dupe')?.addEventListener('click', (e) => {
  (e.currentTarget as HTMLButtonElement).blur();
  if (layoutMode === '1x' && simFeed) {
    simFeed.injectDuplicate();
    return;
  }
  const target = focusedChart();
  const last = target?.getSnapshot().lastBar;
  if (target && last) {
    const key = `chaos-dupe-${Date.now()}`;
    target.updateTick({ time: last.time, price: last.close, volume: 0, seq: key });
    target.updateTick({ time: last.time, price: last.close, volume: 0, seq: key });
  }
});

document.getElementById('chaos-ooo')?.addEventListener('click', (e) => {
  (e.currentTarget as HTMLButtonElement).blur();
  if (layoutMode === '1x' && simFeed) {
    simFeed.injectOutOfOrder();
    return;
  }
  const target = focusedChart();
  const last = target?.getSnapshot().lastBar;
  if (target && last) {
    target.updateTick({
      time: last.time - 360_000,
      price: last.close * 0.9985,
      volume: 10,
      seq: `chaos-ooo-${Date.now()}`,
    });
  }
});

document.getElementById('chaos-gap')?.addEventListener('click', (e) => {
  (e.currentTarget as HTMLButtonElement).blur();
  const target = focusedChart();
  if (!target) return;
  // Inject a clean recent 5-bar gap WITHOUT pushing the live tip into the future
  // (keeps real Binance WS ticks ordered and the live candle countdown intact!)
  const sourceHistory =
    layoutMode === '3x' ? multiSlots[focusedMultiIndex]?.history ?? [] : lastLoadedHistory;
  if (sourceHistory.length > 25) {
    const cutStart = sourceHistory.length - 14;
    const gapped = [...sourceHistory.slice(0, cutStart), ...sourceHistory.slice(cutStart + 5)];
    target.setHistory(gapped, currentTimeframe);
  } else if (simFeed) {
    simFeed.injectGap(5);
  }
});

document.getElementById('chaos-reconnect')?.addEventListener('click', (e) => {
  (e.currentTarget as HTMLButtonElement).blur();
  if (layoutMode === '1x' && simFeed) {
    simFeed.simulateReconnect();
  } else if (layoutMode === '3x') {
    enterMultiGrid();
  } else {
    startPrimaryFeed();
  }
});

document.getElementById('btn-lifecycle')?.addEventListener('click', (e) => {
  (e.currentTarget as HTMLButtonElement).blur();
  if (layoutMode === '3x') {
    enterMultiGrid();
    return;
  }
  stopPrimaryFeeds();
  chart?.destroy();
  sharedFeatures.timeWarpMode = 'clock';
  sharedFeatures.timeWarpStrength = 0;
  document
    .querySelectorAll('#warp-group .btn')
    .forEach((b) => b.classList.toggle('active', (b as HTMLElement).dataset.warp === 'clock'));
  chart = createChart(mount, currentSymbol, true);
  startPrimaryFeed();
});
