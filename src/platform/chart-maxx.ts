import { buildScene } from '../core/scene.ts';
import { ChartEngine } from '../core/state.ts';
import type { EngineListener } from '../core/state.ts';
import type {
  Bar,
  ChartConfig,
  ChartFeatures,
  ChartStyle,
  FeedTelemetry,
  IngestResult,
  LiveTick,
  RenderCommand,
  StateSnapshot,
  ThemeInput,
  TimeWarpMode,
  Timeframe,
  TimezoneMode,
} from '../core/types.ts';
import { Canvas2DRenderer } from '../render/canvas2d.ts';
import { getTheme } from '../render/theme.ts';
import { BrowserController } from './controller.ts';

/**
 * ChartMaxx
 *
 * Clean, self-contained, framework-agnostic public API.
 * Uses true on-demand requestAnimationFrame (0% idle CPU when no animation is active),
 * synchronous ResizeObserver painting (zero resize lag), and guaranteed full teardown on destroy().
 */
export class ChartMaxx {
  #container: HTMLElement;
  #canvas: HTMLCanvasElement;
  #engine: ChartEngine;
  #renderer: Canvas2DRenderer;
  #controller: BrowserController;
  #rafId: number | null = null;
  #lastFrameMs = 0;
  #destroyed = false;

  constructor(container: HTMLElement, config: ChartConfig = {}) {
    if (!container) {
      throw new Error('ChartMaxx: container element is required');
    }
    this.#container = container;
    this.#engine = new ChartEngine(config);

    const doc = container.ownerDocument ?? document;
    this.#canvas = doc.createElement('canvas');
    this.#canvas.style.display = 'block';
    this.#canvas.style.width = '100%';
    this.#canvas.style.height = '100%';
    this.#canvas.setAttribute('aria-label', `ChartMaxx chart for ${config.symbol ?? 'series'}`);
    this.#container.appendChild(this.#canvas);

    this.#renderer = new Canvas2DRenderer(this.#canvas);
    this.#controller = new BrowserController(
      this.#container,
      this.#canvas,
      this.#engine,
      () => this.#ensureLoop(),
      (w, h) => {
        if (!this.#destroyed) this.resize(w, h);
      }
    );

    const rect = this.#container.getBoundingClientRect();
    this.resize(rect.width || 800, rect.height || 460);
  }

  setSymbol(symbol: string): void {
    this.#assertAlive();
    this.#engine.setSymbol(symbol);
    this.#ensureLoop();
  }

  setHistory(bars: Bar[], baseTimeframe?: Timeframe): void {
    this.#assertAlive();
    this.#engine.setHistory(bars, baseTimeframe);
    this.#renderNow();
  }

  updateTick(tick: LiveTick): IngestResult {
    this.#assertAlive();
    const res = this.#engine.ingestTick(tick);
    this.#ensureLoop();
    return res;
  }

  mergeBackfill(bars: Bar[]): number {
    this.#assertAlive();
    const count = this.#engine.mergeBackfill(bars);
    if (count > 0) this.#ensureLoop();
    return count;
  }

  setConnectionState(state: FeedTelemetry['connectionState']): void {
    this.#assertAlive();
    this.#engine.store.setConnectionState(state);
    this.#engine.markDirty();
    this.#ensureLoop();
  }

  setTimeframe(tf: Timeframe): boolean {
    this.#assertAlive();
    const changed = this.#engine.setTimeframe(tf);
    if (changed) this.#renderNow();
    return changed;
  }

  setStyle(style: ChartStyle): void {
    this.#assertAlive();
    this.#engine.setStyle(style);
    this.#ensureLoop();
  }

  setTheme(theme: ThemeInput): void {
    this.#assertAlive();
    this.#engine.setTheme(theme);
    this.#ensureLoop();
  }

  setTimezone(tz: TimezoneMode): void {
    this.#assertAlive();
    this.#engine.setTimezone(tz);
    this.#ensureLoop();
  }

  /** Export current platform-agnostic DisplayList commands (useful for headless testing or custom painters) */
  toRenderCommands(nowMs?: number): RenderCommand[] {
    this.#assertAlive();
    const theme = getTheme(this.#engine.theme);
    return buildScene(this.#engine, theme, nowMs);
  }

  setFeatures(patch: Partial<ChartFeatures>): void {
    this.#assertAlive();
    this.#engine.setFeatures(patch);
    this.#ensureLoop();
  }

  setTimeWarp(mode: TimeWarpMode, strength?: number): void {
    this.#assertAlive();
    this.#engine.setTimeWarp(mode, strength);
    this.#ensureLoop();
  }

  clearPatternQuery(): void {
    this.#assertAlive();
    this.#engine.clearPatternQuery();
    this.#ensureLoop();
  }

  highlightAnalog(index: number | null): void {
    this.#assertAlive();
    this.#engine.highlightAnalog(index);
    this.#ensureLoop();
  }

  focusAnalog(index: number): void {
    this.#assertAlive();
    this.#engine.focusAnalog(index);
    this.#ensureLoop();
  }

  jumpToLive(): void {
    this.#assertAlive();
    this.#engine.jumpToLive();
    this.#ensureLoop();
  }

  panBy(dxPixels: number, dyPixels = 0): void {
    this.#assertAlive();
    this.#engine.panBy(dxPixels, dyPixels);
    this.#ensureLoop();
  }

  zoomAt(anchorX: number, scaleFactor: number): void {
    this.#assertAlive();
    this.#engine.zoomAt(anchorX, scaleFactor);
    this.#ensureLoop();
  }

  setAutoScale(enabled: boolean): void {
    this.#assertAlive();
    this.#engine.setAutoScale(enabled);
    this.#ensureLoop();
  }

  resetView(): void {
    this.#assertAlive();
    this.#engine.resetView();
    this.#ensureLoop();
  }

  resize(width: number, height: number): void {
    this.#assertAlive();
    const view = this.#container.ownerDocument?.defaultView ?? (typeof window !== 'undefined' ? window : undefined);
    const dpr = view?.devicePixelRatio || 1;
    this.#engine.resize(width, height, dpr);
    this.#renderer.resize(this.#engine.viewport);
    this.#renderNow();
  }

  subscribe(listener: EngineListener): () => void {
    this.#assertAlive();
    return this.#engine.subscribe(listener);
  }

  getSnapshot(): StateSnapshot {
    this.#assertAlive();
    return this.#engine.getSnapshot();
  }

  destroy(): void {
    if (this.#destroyed) return;
    this.#destroyed = true;
    if (this.#rafId !== null) {
      if (typeof cancelAnimationFrame === 'function') {
        cancelAnimationFrame(this.#rafId);
      }
      this.#rafId = null;
    }
    this.#controller.destroy();
    this.#engine.destroy();
    // Release backing GPU bitmap immediately
    this.#canvas.width = 0;
    this.#canvas.height = 0;
    if (this.#canvas.parentNode === this.#container) {
      this.#container.removeChild(this.#canvas);
    }
  }

  get isDestroyed(): boolean {
    return this.#destroyed;
  }

  /** On-demand RAF scheduler: wakes when dirty/animating and stops completely when idle (0% CPU) */
  #ensureLoop(): void {
    if (this.#destroyed || this.#rafId !== null) return;
    if (typeof requestAnimationFrame !== 'function') {
      this.#renderNow();
      return;
    }
    this.#lastFrameMs = performance.now();
    const frame = (now: number) => {
      this.#rafId = null;
      if (this.#destroyed) return;
      const dt = now - this.#lastFrameMs;
      this.#lastFrameMs = now;

      const needsPaint = this.#engine.tickAnimation(dt);
      if (needsPaint) {
        this.#renderNow();
      }
      if (this.#engine.hasActiveAnimation() || this.#engine.isDirty) {
        this.#rafId = requestAnimationFrame(frame);
      }
    };
    this.#rafId = requestAnimationFrame(frame);
  }

  #renderNow(): void {
    this.#renderer.resize(this.#engine.viewport);
    const t0 = performance.now();
    const theme = getTheme(this.#engine.theme);
    const scene = buildScene(this.#engine, theme);
    this.#renderer.render(scene);
    const paintMs = performance.now() - t0;
    const { start, end } = this.#engine.timeScale.getVisibleRange();
    const visibleBars = end >= start ? end - start + 1 : 0;
    this.#engine.setRenderStats(paintMs, visibleBars, scene.length);
    this.#engine.markClean();
  }

  #assertAlive(): void {
    if (this.#destroyed) {
      throw new Error('ChartMaxx: instance has been destroyed');
    }
  }
}
