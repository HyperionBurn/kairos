import { TIMEFRAME_MS } from '../core/types.ts';
import type { Bar, LiveTick, Timeframe } from '../core/types.ts';

export interface SimulatedFeedCallbacks {
  onTick: (tick: LiveTick) => void;
  onConnectionChange?: (state: 'simulated' | 'reconnecting') => void;
  onBackfill?: (bars: Bar[]) => void;
}

/**
 * Deterministic PRNG (Mulberry32) so demos & tests are reproducible.
 */
function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * Generates realistic multi-regime historical OHLCV data (alternating coherent
 * impulse waves and high-entropy consolidation chop) so both Elastic Entropy-Warp
 * and Live Pattern Echo showcase clear, realistic market structure.
 */
export function generateHistoricalBars(
  count = 420,
  timeframe: Timeframe = '1m',
  startPrice = 68400,
  seed = 1337
): Bar[] {
  const rand = mulberry32(seed);
  const stepMs = TIMEFRAME_MS[timeframe];
  const nowBucket = Math.floor(Date.now() / stepMs) * stepMs;
  const firstTime = nowBucket - (count - 1) * stepMs;

  const bars: Bar[] = [];
  let price = startPrice;
  let regime = 0; // 0 = coherent uptrend, 1 = high-entropy chop, 2 = coherent pullback
  let regimeLeft = 28;

  for (let i = 0; i < count; i++) {
    if (regimeLeft <= 0) {
      regime = (regime + 1 + (rand() > 0.65 ? 1 : 0)) % 3;
      regimeLeft = 18 + Math.floor(rand() * 34);
    }
    regimeLeft--;

    // Gaussian-ish noise via sum of uniforms
    const z = rand() + rand() + rand() - 1.5;
    let drift = 0;
    let volScale = 0.0014;
    let volumeBase = 40;

    if (regime === 0) {
      drift = 0.00075;
      volScale = 0.0016;
      volumeBase = 95;
    } else if (regime === 1) {
      drift = 0;
      volScale = 0.0007;
      volumeBase = 22;
    } else {
      drift = -0.00068;
      volScale = 0.0018;
      volumeBase = 110;
    }

    const open = price;
    const changePct = drift + z * volScale;
    const close = Math.max(1e-6, open * (1 + changePct));
    const wickUp = Math.abs(rand() * volScale * open * 0.9);
    const wickDn = Math.abs(rand() * volScale * open * 0.9);
    const high = Math.max(open, close) + wickUp;
    const low = Math.max(1e-6, Math.min(open, close) - wickDn);
    const volume = Math.max(1, volumeBase * (0.45 + rand() * 1.65) * (1 + Math.abs(changePct) * 180));

    bars.push({
      time: firstTime + i * stepMs,
      open,
      high,
      low,
      close,
      volume,
    });
    price = close;
  }

  return bars;
}

/**
 * SimulatedLiveFeed
 *
 * Emits ~1 tick/sec realistic live updates AND exposes explicit Chaos Test actions
 * (duplicate tick, out-of-order historical tick, missing interval gap, reconnect + backfill)
 * so judges can stress-test every real-time edge case live.
 */
export class SimulatedLiveFeed {
  #timer: ReturnType<typeof setInterval> | null = null;
  #reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  #lastBar: Bar;
  #timeframe: Timeframe;
  #callbacks: SimulatedFeedCallbacks;
  #seq = 1;
  #lastEmittedTick: LiveTick | null = null;
  #paused = false;

  constructor(lastBar: Bar | undefined, timeframe: Timeframe, callbacks: SimulatedFeedCallbacks) {
    const stepMs = TIMEFRAME_MS[timeframe];
    this.#lastBar = lastBar
      ? { ...lastBar }
      : {
          time: Math.floor(Date.now() / stepMs) * stepMs,
          open: 100,
          high: 100,
          low: 100,
          close: 100,
          volume: 10,
        };
    this.#timeframe = timeframe;
    this.#callbacks = callbacks;
  }

  start(intervalMs = 950): void {
    this.stop();
    this.#callbacks.onConnectionChange?.('simulated');
    this.#timer = setInterval(() => {
      if (this.#paused) return;
      const now = Date.now();
      const stepMs = TIMEFRAME_MS[this.#timeframe];
      const deltaPct = (Math.random() - 0.495) * 0.0014;
      const nextPrice = Math.max(1e-6, this.#lastBar.close * (1 + deltaPct));
      const vol = 4 + Math.random() * 18;

      const tick: LiveTick = {
        time: Math.max(now, this.#lastBar.time),
        price: nextPrice,
        volume: vol,
        seq: this.#seq++,
      };

      const bucket = Math.floor(tick.time / stepMs) * stepMs;
      if (bucket > this.#lastBar.time) {
        this.#lastBar = {
          time: bucket,
          open: nextPrice,
          high: nextPrice,
          low: nextPrice,
          close: nextPrice,
          volume: vol,
        };
      } else {
        this.#lastBar.close = nextPrice;
        this.#lastBar.high = Math.max(this.#lastBar.high, nextPrice);
        this.#lastBar.low = Math.min(this.#lastBar.low, nextPrice);
        this.#lastBar.volume += vol;
      }

      this.#lastEmittedTick = tick;
      this.#callbacks.onTick(tick);
    }, intervalMs);
  }

  stop(): void {
    this.#paused = false;
    if (this.#timer !== null) {
      clearInterval(this.#timer);
      this.#timer = null;
    }
    if (this.#reconnectTimer !== null) {
      clearTimeout(this.#reconnectTimer);
      this.#reconnectTimer = null;
    }
  }

  /** Chaos 1: Re-send exact last tick (tests idempotent deduplication) */
  injectDuplicate(): void {
    if (!this.#lastEmittedTick) return;
    this.#callbacks.onTick({ ...this.#lastEmittedTick });
  }

  /** Chaos 2: Send a delayed out-of-order tick from 6 bars ago */
  injectOutOfOrder(): void {
    const stepMs = TIMEFRAME_MS[this.#timeframe];
    const pastTime = this.#lastBar.time - stepMs * 6;
    const price = this.#lastBar.close * (1 + (Math.random() - 0.5) * 0.004);
    this.#callbacks.onTick({
      time: pastTime,
      price,
      volume: 12,
      seq: `ooo-${this.#seq++}`,
    });
  }

  /** Chaos 3: Jump forward 5 intervals leaving a visible missing-interval gap seam */
  injectGap(missingBars = 5): void {
    const stepMs = TIMEFRAME_MS[this.#timeframe];
    const jumpedTime = this.#lastBar.time + stepMs * (missingBars + 1);
    const jumpedPrice = this.#lastBar.close * (1 + (Math.random() > 0.5 ? 0.0045 : -0.0045));
    this.#lastBar = {
      time: jumpedTime,
      open: jumpedPrice,
      high: jumpedPrice,
      low: jumpedPrice,
      close: jumpedPrice,
      volume: 35,
    };
    const tick: LiveTick = {
      time: jumpedTime,
      price: jumpedPrice,
      volume: 35,
      seq: `gap-${this.#seq++}`,
    };
    this.#lastEmittedTick = tick;
    this.#callbacks.onTick(tick);
  }

  /** Chaos 4: Drop connection for 1.6s, then reconnect and backfill missed bars cleanly */
  simulateReconnect(): void {
    if (this.#paused) return;
    this.#paused = true;
    this.#callbacks.onConnectionChange?.('reconnecting');
    const stepMs = TIMEFRAME_MS[this.#timeframe];
    const baseTime = this.#lastBar.time;
    const basePrice = this.#lastBar.close;

    this.#reconnectTimer = setTimeout(() => {
      const backfill: Bar[] = [];
      let p = basePrice;
      for (let i = 1; i <= 3; i++) {
        const open = p;
        const close = open * (1 + (Math.random() - 0.48) * 0.002);
        backfill.push({
          time: baseTime + i * stepMs,
          open,
          high: Math.max(open, close) * 1.0006,
          low: Math.min(open, close) * 0.9994,
          close,
          volume: 30 + Math.random() * 40,
        });
        p = close;
      }
      this.#lastBar = { ...backfill[backfill.length - 1] };
      this.#paused = false;
      this.#callbacks.onBackfill?.(backfill);
      this.#callbacks.onConnectionChange?.('simulated');
    }, 1600);
  }
}
