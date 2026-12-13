import type { Bar, LiveTick, Timeframe } from '../core/types.ts';

export interface TwelveDataCallbacks {
  onHistory: (bars: Bar[]) => void;
  onTick: (tick: LiveTick) => void;
  onBackfill: (bars: Bar[]) => void;
  onConnectionChange: (state: 'connected' | 'reconnecting' | 'disconnected') => void;
  onError?: (err: Error) => void;
}

const TD_INTERVAL: Record<Timeframe, string> = {
  '1m': '1min',
  '5m': '5min',
  '15m': '15min',
  '1h': '1h',
  '4h': '4h',
  '1d': '1day',
};

/**
 * TwelveDataFeed
 *
 * Optional REST time_series + WebSocket price stream adapter for Twelve Data.
 *
 * Security note: The API key is never persisted to localStorage, globals, or DOM,
 * but Twelve Data's browser REST/WS API requires passing `apikey` in the URL query string
 * (visible in DevTools/network logs). For production deployments, proxy requests through
 * your own backend and omit client-side API keys.
 */
export class TwelveDataFeed {
  #symbol: string;
  #timeframe: Timeframe;
  #apiKey: string;
  #callbacks: TwelveDataCallbacks;
  #ws: WebSocket | null = null;
  #reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  #abortCtrl: AbortController | null = null;
  #stopped = false;
  #runId = 0;
  #reconnectAttempts = 0;
  #lastDayVolume: number | null = null;
  #tickSeq = 0;

  constructor(
    symbol: string,
    timeframe: Timeframe,
    apiKey: string,
    callbacks: TwelveDataCallbacks
  ) {
    this.#symbol = symbol;
    this.#timeframe = timeframe;
    this.#apiKey = apiKey;
    this.#callbacks = callbacks;
  }

  async start(): Promise<void> {
    this.stop();
    const runId = ++this.#runId;
    this.#stopped = false;
    this.#callbacks.onConnectionChange('reconnecting');
    try {
      const bars = await this.#fetchHistory(300);
      if (this.#stopped || runId !== this.#runId) return;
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
    this.#lastDayVolume = null;
    this.#abortCtrl?.abort();
    this.#abortCtrl = null;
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

  async #fetchHistory(outputsize: number): Promise<Bar[]> {
    this.#abortCtrl?.abort();
    this.#abortCtrl = new AbortController();
    const interval = TD_INTERVAL[this.#timeframe] ?? '1min';
    const url = `https://api.twelvedata.com/time_series?symbol=${encodeURIComponent(this.#symbol)}&interval=${interval}&outputsize=${outputsize}&timezone=UTC&apikey=${encodeURIComponent(this.#apiKey)}`;
    const res = await fetch(url, { signal: this.#abortCtrl.signal });
    if (!res.ok) throw new Error(`Twelve Data REST error: ${res.status}`);
    const data = (await res.json()) as {
      status?: string;
      message?: string;
      values?: Array<{
        datetime: string;
        open: string;
        high: string;
        low: string;
        close: string;
        volume?: string;
      }>;
    };
    if (data.status === 'error' || !data.values) {
      throw new Error(data.message || 'Twelve Data returned empty values');
    }
    return data.values
      .map((v) => ({
        time: parseTwelveDataUtc(v.datetime),
        open: Number(v.open),
        high: Number(v.high),
        low: Number(v.low),
        close: Number(v.close),
        volume: Number(v.volume ?? 0),
      }))
      .reverse();
  }

  #connectWs(runId: number): void {
    if (this.#stopped || runId !== this.#runId) return;
    const ws = new WebSocket(
      `wss://ws.twelvedata.com/v1/quotes/price?apikey=${encodeURIComponent(this.#apiKey)}`
    );
    this.#ws = ws;

    ws.onopen = async () => {
      if (this.#stopped || runId !== this.#runId) return;
      const wasReconnect = this.#reconnectAttempts > 0;
      this.#reconnectAttempts = 0;
      ws.send(JSON.stringify({ action: 'subscribe', params: { symbols: this.#symbol } }));
      this.#callbacks.onConnectionChange('connected');
      if (wasReconnect) {
        try {
          const recent = await this.#fetchHistory(20);
          if (!this.#stopped && runId === this.#runId) this.#callbacks.onBackfill(recent);
        } catch {
          // Best-effort backfill
        }
      }
    };

    ws.onmessage = (ev) => {
      if (this.#stopped || runId !== this.#runId) return;
      try {
        const msg = JSON.parse(String(ev.data)) as {
          event?: string;
          price?: number;
          timestamp?: number;
          day_volume?: number;
        };
        if (msg.event !== 'price' || typeof msg.price !== 'number') return;
        const tsMs = msg.timestamp ? msg.timestamp * 1000 : Date.now();
        let deltaVol = 0;
        if (typeof msg.day_volume === 'number' && Number.isFinite(msg.day_volume)) {
          if (this.#lastDayVolume !== null && msg.day_volume >= this.#lastDayVolume) {
            deltaVol = msg.day_volume - this.#lastDayVolume;
          }
          this.#lastDayVolume = msg.day_volume;
        }
        this.#callbacks.onTick({
          time: tsMs,
          price: msg.price,
          volume: deltaVol,
          seq: `td-${++this.#tickSeq}`,
        });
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
      const delay = Math.min(12_000, 1000 * Math.pow(1.7, this.#reconnectAttempts++));
      this.#reconnectTimer = setTimeout(() => this.#connectWs(runId), delay);
    };
  }
}

/** Parses both intraday ('YYYY-MM-DD HH:mm:ss') and daily ('YYYY-MM-DD') Twelve Data UTC strings */
export function parseTwelveDataUtc(datetime: string): number {
  if (datetime.includes(' ')) {
    return Date.parse(datetime.replace(' ', 'T') + 'Z');
  }
  if (datetime.includes('T')) {
    return Date.parse(datetime.endsWith('Z') ? datetime : datetime + 'Z');
  }
  return Date.parse(datetime + 'T00:00:00Z');
}
