import { TIMEFRAME_MS } from './types.ts';
import type {
  Bar,
  FeedTelemetry,
  GapMarker,
  IngestResult,
  LiveTick,
  Timeframe,
} from './types.ts';

/**
 * SeriesStore
 *
 * Encapsulates raw OHLCV data inside private fields (data hygiene: never exposed
 * on globals or DOM nodes). Supports:
 *  - O(log N) timestamp lookup via binary search
 *  - Idempotent duplicate rejection (by seq or identical tick signature)
 *  - Safe out-of-order tick/bar reconciliation without corrupting the live tip
 *  - Explicit missing-interval (gap) detection
 *  - Lossless timeframe aggregation from base bars
 */
export class SeriesStore {
  #baseBars: Bar[] = [];
  #baseTimeframe: Timeframe = '1m';
  #activeTimeframe: Timeframe = '1m';
  #viewBars: Bar[] = [];
  #gaps: GapMarker[] = [];

  /** Bounded recent tick signature ring for O(1) duplicate suppression */
  #recentKeys: Set<string> = new Set();
  #recentKeyQueue: string[] = [];
  #maxRecentKeys = 512;

  #telemetry: FeedTelemetry = {
    totalEvents: 0,
    appended: 0,
    updated: 0,
    outOfOrder: 0,
    duplicates: 0,
    invalid: 0,
    gapsCount: 0,
    lastEventTime: 0,
    lastTickPrice: null,
    connectionState: 'simulated',
  };

  #version = 0;

  get version(): number {
    return this.#version;
  }

  get timeframe(): Timeframe {
    return this.#activeTimeframe;
  }

  get baseTimeframe(): Timeframe {
    return this.#baseTimeframe;
  }

  get length(): number {
    return this.#viewBars.length;
  }

  get gaps(): readonly GapMarker[] {
    return this.#gaps;
  }

  get telemetry(): FeedTelemetry {
    return { ...this.#telemetry };
  }

  setConnectionState(state: FeedTelemetry['connectionState']): void {
    this.#telemetry.connectionState = state;
  }

  /**
   * Read a single bar by index (returns a direct readonly reference for hot render loops;
   * callers must treat bars as immutable).
   */
  getBar(index: number): Bar | undefined {
    return this.#viewBars[index];
  }

  getLastBar(): Bar | null {
    const n = this.#viewBars.length;
    return n > 0 ? this.#viewBars[n - 1] : null;
  }

  /** Returns a shallow slice of bars for the requested visible index range [start, end] inclusive. */
  getSlice(startIndex: number, endIndex: number): Bar[] {
    const n = this.#viewBars.length;
    if (n === 0) return [];
    const s = Math.max(0, startIndex);
    const e = Math.min(n - 1, endIndex);
    if (s > e) return [];
    return this.#viewBars.slice(s, e + 1);
  }

  /** Internal read-only view for core math modules (entropy, quantum, scale). */
  getAllBarsReadonly(): readonly Bar[] {
    return this.#viewBars;
  }

  /**
   * Replace full historical dataset. Sorts, deduplicates timestamps, sanitizes OHLCV,
   * and computes gaps.
   */
  setHistory(bars: Bar[], baseTimeframe: Timeframe = this.#baseTimeframe): void {
    this.#baseTimeframe = baseTimeframe;
    const stepMs = TIMEFRAME_MS[baseTimeframe];

    // Sort raw input chronologically first so same-bucket collisions merge in true time order
    const ordered = bars.slice().sort((a, b) => (a?.time ?? 0) - (b?.time ?? 0));
    const map = new Map<number, Bar>();
    for (let i = 0; i < ordered.length; i++) {
      const b = ordered[i];
      if (!isValidBar(b)) {
        this.#telemetry.invalid++;
        continue;
      }
      const bucket = alignTimestamp(normalizeEpochMs(b.time), stepMs);
      const existing = map.get(bucket);
      if (!existing) {
        map.set(bucket, {
          time: bucket,
          open: b.open,
          high: Math.max(b.open, b.high, b.low, b.close),
          low: Math.min(b.open, b.high, b.low, b.close),
          close: b.close,
          volume: Math.max(0, b.volume),
        });
      } else {
        existing.high = Math.max(existing.high, b.open, b.high, b.low, b.close);
        existing.low = Math.min(existing.low, b.open, b.high, b.low, b.close);
        existing.close = b.close;
        existing.volume += Math.max(0, b.volume);
      }
    }

    const sorted = Array.from(map.values()).sort((a, b) => a.time - b.time);
    this.#baseBars = sorted;
    this.#recentKeys.clear();
    this.#recentKeyQueue.length = 0;

    if (TIMEFRAME_MS[this.#activeTimeframe] < TIMEFRAME_MS[this.#baseTimeframe]) {
      this.#activeTimeframe = this.#baseTimeframe;
    }

    this.#rebuildView();
    const last = this.getLastBar();
    this.#telemetry.lastTickPrice = last ? last.close : null;
    this.#telemetry.lastEventTime = Date.now();
    this.#version++;
  }

  /**
   * Switch active display timeframe. Aggregates from base bars if active >= base.
   * Rejects downward switches below baseTimeframe to prevent false gap/countdown corruption.
   */
  setTimeframe(tf: Timeframe): boolean {
    if (tf === this.#activeTimeframe) return false;
    if (TIMEFRAME_MS[tf] < TIMEFRAME_MS[this.#baseTimeframe]) {
      return false;
    }
    this.#activeTimeframe = tf;
    this.#rebuildView();
    this.#version++;
    return true;
  }

  /**
   * Ingest a live tick (e.g., from WebSocket ~1 event/sec).
   * Handles duplicates, out-of-order timestamps, gap detection, and live tip updates.
   */
  ingestTick(tick: LiveTick): IngestResult {
    this.#telemetry.totalEvents++;
    this.#telemetry.lastEventTime = Date.now();

    if (
      !Number.isFinite(tick.time) ||
      tick.time <= 0 ||
      !Number.isFinite(tick.price) ||
      tick.price <= 0 ||
      (tick.volume !== undefined && (!Number.isFinite(tick.volume) || tick.volume < 0))
    ) {
      this.#telemetry.invalid++;
      return { status: 'invalid_ignored', barIndex: -1, gapDetected: false, gapDurationMs: 0 };
    }

    const normTime = normalizeEpochMs(tick.time);
    const vol = tick.volume ?? 0;
    const dedupKey =
      tick.seq !== undefined
        ? `seq:${tick.seq}`
        : `t:${normTime}|p:${tick.price}|v:${vol}`;

    if (this.#recentKeys.has(dedupKey)) {
      this.#telemetry.duplicates++;
      return {
        status: 'duplicate_ignored',
        barIndex: this.#viewBars.length - 1,
        gapDetected: false,
        gapDurationMs: 0,
      };
    }
    this.#rememberKey(dedupKey);

    const tickHigh =
      tick.high !== undefined && Number.isFinite(tick.high) && tick.high > 0
        ? Math.max(tick.price, tick.high)
        : tick.price;
    const tickLow =
      tick.low !== undefined && Number.isFinite(tick.low) && tick.low > 0
        ? Math.min(tick.price, tick.low)
        : tick.price;

    // 1. Apply to baseBars
    const baseStep = TIMEFRAME_MS[this.#baseTimeframe];
    const baseBucket = alignTimestamp(normTime, baseStep);
    const baseOutcome = this.#applyTickToArray(
      this.#baseBars,
      baseBucket,
      tick.price,
      tickHigh,
      tickLow,
      vol,
      baseStep
    );

    // 2. Apply directly to viewBars (fast path if same timeframe, or aggregate bucket)
    let viewOutcome: IngestResult;
    if (this.#activeTimeframe === this.#baseTimeframe) {
      this.#viewBars = this.#baseBars;
      viewOutcome = baseOutcome;
    } else if (baseOutcome.status === 'out_of_order_merged') {
      // Rebuild aggregated view on higher-TF out-of-order inserts so open/OHLCV stays 100% consistent
      this.#rebuildView();
      viewOutcome = {
        status: 'out_of_order_merged',
        barIndex: this.findIndexByTime(alignTimestamp(normTime, TIMEFRAME_MS[this.#activeTimeframe])),
        gapDetected: false,
        gapDurationMs: 0,
      };
    } else {
      const viewStep = TIMEFRAME_MS[this.#activeTimeframe];
      const viewBucket = alignTimestamp(normTime, viewStep);
      viewOutcome = this.#applyTickToArray(
        this.#viewBars,
        viewBucket,
        tick.price,
        tickHigh,
        tickLow,
        vol,
        viewStep
      );
    }

    if (viewOutcome.gapDetected || viewOutcome.status === 'out_of_order_merged') {
      this.#recomputeGaps();
    }

    if (viewOutcome.status === 'appended') this.#telemetry.appended++;
    else if (viewOutcome.status === 'updated') this.#telemetry.updated++;
    else if (viewOutcome.status === 'out_of_order_merged') this.#telemetry.outOfOrder++;

    const last = this.getLastBar();
    this.#telemetry.lastTickPrice = last ? last.close : tick.price;
    this.#version++;
    return viewOutcome;
  }

  /**
   * Merge a batch of bars (e.g., after a WebSocket reconnect backfill).
   * Idempotently merges without losing existing bars or causing duplicates.
   */
  mergeBackfill(bars: Bar[]): number {
    if (bars.length === 0) return 0;
    const stepMs = TIMEFRAME_MS[this.#baseTimeframe];
    const map = new Map<number, Bar>();
    for (let i = 0; i < this.#baseBars.length; i++) {
      map.set(this.#baseBars[i].time, this.#baseBars[i]);
    }
    const liveTipTime = this.#baseBars.length > 0 ? this.#baseBars[this.#baseBars.length - 1].time : -1;
    let mergedCount = 0;
    for (let i = 0; i < bars.length; i++) {
      const b = bars[i];
      if (!isValidBar(b)) {
        this.#telemetry.invalid++;
        continue;
      }
      const bucket = alignTimestamp(normalizeEpochMs(b.time), stepMs);
      const existing = map.get(bucket);
      if (!existing) {
        map.set(bucket, {
          time: bucket,
          open: b.open,
          high: Math.max(b.open, b.high, b.low, b.close),
          low: Math.min(b.open, b.high, b.low, b.close),
          close: b.close,
          volume: Math.max(0, b.volume),
        });
        mergedCount++;
      } else {
        existing.open = b.open;
        existing.high = Math.max(existing.high, b.open, b.high, b.low, b.close);
        existing.low = Math.min(existing.low, b.open, b.high, b.low, b.close);
        // Never overwrite fresher live WebSocket close on the active right-tip candle with stale REST backfill
        if (bucket < liveTipTime) {
          existing.close = b.close;
        }
        existing.volume = Math.max(existing.volume, b.volume);
        mergedCount++;
      }
    }
    this.#baseBars = Array.from(map.values()).sort((a, b) => a.time - b.time);
    this.#rebuildView();
    const latest = this.getLastBar();
    if (latest) {
      this.#telemetry.lastTickPrice = latest.close;
      this.#telemetry.lastEventTime = Date.now();
    }
    this.#version++;
    return mergedCount;
  }

  /** Binary search for the bar index closest to a timestamp */
  findIndexByTime(time: number): number {
    const arr = this.#viewBars;
    let lo = 0;
    let hi = arr.length - 1;
    while (lo <= hi) {
      const mid = (lo + hi) >>> 1;
      const t = arr[mid].time;
      if (t === time) return mid;
      if (t < time) lo = mid + 1;
      else hi = mid - 1;
    }
    return Math.max(0, Math.min(arr.length - 1, lo));
  }

  clear(): void {
    this.#baseBars = [];
    this.#viewBars = [];
    this.#gaps = [];
    this.#recentKeys.clear();
    this.#recentKeyQueue.length = 0;
    this.#telemetry.gapsCount = 0;
    this.#telemetry.lastTickPrice = null;
    this.#version++;
  }

  #applyTickToArray(
    arr: Bar[],
    bucket: number,
    price: number,
    tickHigh: number,
    tickLow: number,
    volume: number,
    stepMs: number
  ): IngestResult {
    const n = arr.length;
    if (n === 0) {
      arr.push({ time: bucket, open: price, high: tickHigh, low: tickLow, close: price, volume });
      return { status: 'appended', barIndex: 0, gapDetected: false, gapDurationMs: 0 };
    }

    const last = arr[n - 1];

    // Fast path 1: update current forming candle
    if (bucket === last.time) {
      if (tickHigh > last.high) last.high = tickHigh;
      if (tickLow < last.low) last.low = tickLow;
      last.close = price;
      last.volume += volume;
      return { status: 'updated', barIndex: n - 1, gapDetected: false, gapDurationMs: 0 };
    }

    // Fast path 2: new candle appended at right tip
    if (bucket > last.time) {
      const diff = bucket - last.time;
      const gapDetected = diff > stepMs * 1.5;
      const gapDurationMs = gapDetected ? diff - stepMs : 0;
      arr.push({
        time: bucket,
        open: price,
        high: tickHigh,
        low: tickLow,
        close: price,
        volume,
      });
      return { status: 'appended', barIndex: n, gapDetected, gapDurationMs };
    }

    // Out-of-order path: binary search into history
    let lo = 0;
    let hi = n - 1;
    while (lo <= hi) {
      const mid = (lo + hi) >>> 1;
      const t = arr[mid].time;
      if (t === bucket) {
        const target = arr[mid];
        if (tickHigh > target.high) target.high = tickHigh;
        if (tickLow < target.low) target.low = tickLow;
        target.volume += volume;
        return { status: 'out_of_order_merged', barIndex: mid, gapDetected: false, gapDurationMs: 0 };
      }
      if (t < bucket) lo = mid + 1;
      else hi = mid - 1;
    }

    // Insert missing historical bar at index `lo`
    arr.splice(lo, 0, {
      time: bucket,
      open: price,
      high: tickHigh,
      low: tickLow,
      close: price,
      volume,
    });
    return { status: 'out_of_order_merged', barIndex: lo, gapDetected: false, gapDurationMs: 0 };
  }

  #rebuildView(): void {
    const baseStep = TIMEFRAME_MS[this.#baseTimeframe];
    const activeStep = TIMEFRAME_MS[this.#activeTimeframe];

    if (activeStep <= baseStep) {
      this.#viewBars = this.#baseBars;
    } else {
      const aggregated: Bar[] = [];
      let current: Bar | null = null;
      for (let i = 0; i < this.#baseBars.length; i++) {
        const b = this.#baseBars[i];
        const bucket = alignTimestamp(b.time, activeStep);
        if (!current || current.time !== bucket) {
          current = {
            time: bucket,
            open: b.open,
            high: b.high,
            low: b.low,
            close: b.close,
            volume: b.volume,
          };
          aggregated.push(current);
        } else {
          if (b.high > current.high) current.high = b.high;
          if (b.low < current.low) current.low = b.low;
          current.close = b.close;
          current.volume += b.volume;
        }
      }
      this.#viewBars = aggregated;
    }
    this.#recomputeGaps();
  }

  #recomputeGaps(): void {
    const gaps: GapMarker[] = [];
    const stepMs = TIMEFRAME_MS[this.#activeTimeframe];
    const arr = this.#viewBars;
    for (let i = 1; i < arr.length; i++) {
      const diff = arr[i].time - arr[i - 1].time;
      if (diff > stepMs * 1.5) {
        const missingBars = Math.max(1, Math.round(diff / stepMs) - 1);
        gaps.push({
          afterIndex: i,
          fromTime: arr[i - 1].time,
          toTime: arr[i].time,
          missingBars,
          durationMs: diff - stepMs,
        });
      }
    }
    this.#gaps = gaps;
    this.#telemetry.gapsCount = gaps.length;
  }

  #rememberKey(key: string): void {
    this.#recentKeys.add(key);
    this.#recentKeyQueue.push(key);
    if (this.#recentKeyQueue.length > this.#maxRecentKeys) {
      const oldest = this.#recentKeyQueue.shift();
      if (oldest !== undefined) this.#recentKeys.delete(oldest);
    }
  }
}

/** Auto-normalizes Unix epoch seconds (e.g. TradingView format) to milliseconds */
export function normalizeEpochMs(time: number): number {
  return time > 0 && time < 1e11 ? Math.round(time * 1000) : time;
}

export function alignTimestamp(timeMs: number, stepMs: number): number {
  return Math.floor(timeMs / stepMs) * stepMs;
}

function isValidBar(b: Bar): boolean {
  return (
    b != null &&
    Number.isFinite(b.time) &&
    b.time > 0 &&
    Number.isFinite(b.open) &&
    Number.isFinite(b.high) &&
    Number.isFinite(b.low) &&
    Number.isFinite(b.close) &&
    Number.isFinite(b.volume) &&
    b.open > 0 &&
    b.high > 0 &&
    b.low > 0 &&
    b.close > 0 &&
    b.volume >= 0
  );
}
