import { Bar, LiveTick, Timeframe } from '../core/types.ts';

export interface BinanceFeedCallbacks {
  onHistory: (bars: Bar[]) => void;
  onTick: (tick: LiveTick) => void;
  onBackfill: (bars: Bar[]) => void;
  onConnectionChange: (state: 'connected' | 'reconnecting' | 'disconnected') => void;
  onError?: (err: Error) => void;
}

/**
 * BinanceLiveFeed
 *
 * Zero-API-key real market data adapter (Binance public REST klines + WebSocket kline stream).
 * Handles automatic exponential-backoff reconnects and REST backfill on recovery.
 */
export class BinanceLiveFeed {
  #symbol: string;
  #timeframe: Timeframe;
  #callbacks: BinanceFeedCallbacks;
  #ws: WebSocket | null = null;
  #reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  #abortCtrl: AbortController | null = null;
  #stopped = false;
  #runId = 0;
  #reconnectAttempts = 0;
  #hasLoadedInitial = false;
  /** Bounded recent per-bar cumulative volume map (handles out-of-order frames accurately) */
  #barCumVol = new Map<number, number>();

  constructor(symbol: string, timeframe: Timeframe, callbacks: BinanceFeedCallbacks) {
    this.#symbol = symbol.toUpperCase();
    this.#timeframe = timeframe;
    this.#callbacks = callbacks;
  }

  async start(): Promise<void> {
    this.stop();
    const runId = ++this.#runId;
    this.#stopped = false;
    this.#callbacks.onConnectionChange('reconnecting');
    try {
      const bars = await this.#fetchKlines(400);
      if (this.#stopped || runId !== this.#runId) return;
      this.#hasLoadedInitial = true;
      this.#seedBarVolumes(bars);
      this.#callbacks.onHistory(bars);
      this.#connectWs(runId);
    } catch (err) {
      if (this.#stopped || runId !== this.#runId) return;
      this.#callbacks.onConnectionChange('disconnected');
      this.#callbacks.onError?.(err instanceof Error ? err : new Error(String(err)));
    }
  }

  stop(): void {
    this.#stopped = true;
    this.#runId++;
    this.#reconnectAttempts = 0;
    if (this.#abortCtrl) {
      this.#abortCtrl.abort();
      this.#abortCtrl = null;
    }
    if (this.#reconnectTimer !== null) {
      clearTimeout(this.#reconnectTimer);
      this.#reconnectTimer = null;
    }
    if (this.#ws) {
      this.#ws.onopen = null;
      this.#ws.onmessage = null;
      this.#ws.onclose = null;
      this.#ws.onerror = null;
      this.#ws.close();
      this.#ws = null;
    }
  }

  async #fetchKlines(limit: number): Promise<Bar[]> {
    this.#abortCtrl?.abort();
    this.#abortCtrl = new AbortController();
    const url = `https://api.binance.com/api/v3/klines?symbol=${encodeURIComponent(this.#symbol)}&interval=${encodeURIComponent(this.#timeframe)}&limit=${limit}`;
    const res = await fetch(url, { signal: this.#abortCtrl.signal });
    if (!res.ok) {
      throw new Error(`Binance REST error: ${res.status}`);
    }
    const raw = (await res.json()) as Array<Array<string | number>>;
    return raw.map((row) => ({
      time: Number(row[0]),
      open: Number(row[1]),
      high: Number(row[2]),
      low: Number(row[3]),
      close: Number(row[4]),
      volume: Number(row[5]),
    }));
  }

  #connectWs(runId: number): void {
    if (this.#stopped || runId !== this.#runId) return;
    const stream = `${this.#symbol.toLowerCase()}@kline_${this.#timeframe}`;
    const ws = new WebSocket(`wss://stream.binance.com:9443/ws/${stream}`);
    this.#ws = ws;

    ws.onopen = async () => {
      if (this.#stopped || runId !== this.#runId) return;
      const wasReconnect = this.#reconnectAttempts > 0;
      this.#reconnectAttempts = 0;
      this.#callbacks.onConnectionChange('connected');
      if (wasReconnect && this.#hasLoadedInitial) {
        try {
          const recent = await this.#fetchKlines(25);
          if (!this.#stopped && runId === this.#runId) {
            this.#seedBarVolumes(recent);
            this.#callbacks.onBackfill(recent);
          }
        } catch {
          // Best-effort backfill
        }
      }
    };

    ws.onmessage = (ev) => {
      if (this.#stopped || runId !== this.#runId) return;
      try {
        const msg = JSON.parse(String(ev.data)) as {
          E?: number;
          k?: { t: number; h: string; l: string; c: string; v: string };
        };
        if (!msg.k) return;
        const barTime = Number(msg.k.t);
        const cumVol = Number(msg.k.v);
        const prevVol = this.#barCumVol.get(barTime) ?? 0;
        const deltaVol = Math.max(0, cumVol - prevVol);
        this.#rememberBarVolume(barTime, Math.max(prevVol, cumVol));
        const tick: LiveTick = {
          time: barTime,
          price: Number(msg.k.c),
          high: Number(msg.k.h),
          low: Number(msg.k.l),
          volume: deltaVol,
          seq: msg.E ? `bn-${msg.E}-${msg.k.c}-${msg.k.v}` : undefined,
        };
        this.#callbacks.onTick(tick);
      } catch {
        // Ignore malformed frame
      }
    };

    ws.onerror = () => {
      // onclose handles reconnect
    };

    ws.onclose = () => {
      if (this.#stopped || runId !== this.#runId) return;
      this.#callbacks.onConnectionChange('reconnecting');
      const delay = Math.min(12_000, 800 * Math.pow(1.7, this.#reconnectAttempts++));
      this.#reconnectTimer = setTimeout(() => this.#connectWs(runId), delay);
    };
  }

  #seedBarVolumes(bars: readonly Bar[]): void {
    const start = Math.max(0, bars.length - 8);
    for (let i = start; i < bars.length; i++) {
      const prev = this.#barCumVol.get(bars[i].time) ?? 0;
      this.#rememberBarVolume(bars[i].time, Math.max(prev, bars[i].volume));
    }
  }

  #rememberBarVolume(barTime: number, cumVol: number): void {
    this.#barCumVol.set(barTime, cumVol);
    if (this.#barCumVol.size > 8) {
      const oldestKey = this.#barCumVol.keys().next().value;
      if (oldestKey !== undefined) this.#barCumVol.delete(oldestKey);
    }
  }
}
