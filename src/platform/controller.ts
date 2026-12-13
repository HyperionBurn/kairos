import type { ChartEngine } from '../core/state.ts';

type DragMode = 'none' | 'pan' | 'priceScale' | 'patternQuery';

/**
 * BrowserController
 *
 * Isolates all DOM events (pointer, wheel, touch pinch-zoom, ResizeObserver, keyboard)
 * away from ChartEngine. Tracks every attached listener in an explicit cleanup list
 * so destroy() guarantees zero leaked listeners, observers, or timers.
 */
export class BrowserController {
  #canvas: HTMLCanvasElement;
  #container: HTMLElement;
  #engine: ChartEngine;
  #onActivity: () => void;
  #onResize: (width: number, height: number) => void;
  #cleanups: Array<() => void> = [];

  #dragMode: DragMode = 'none';
  #activePointers = new Map<number, { x: number; y: number }>();
  #lastX = 0;
  #lastY = 0;
  #lastMoveTime = 0;
  #velocityX = 0;
  #pinchDist = 0;
  #longPressTimer: ReturnType<typeof setTimeout> | null = null;
  #touchStartX = 0;
  #touchStartY = 0;

  constructor(
    container: HTMLElement,
    canvas: HTMLCanvasElement,
    engine: ChartEngine,
    onActivity: () => void,
    onResize: (width: number, height: number) => void
  ) {
    this.#container = container;
    this.#canvas = canvas;
    this.#engine = engine;
    this.#onActivity = onActivity;
    this.#onResize = onResize;
    this.#bindEvents();
  }

  destroy(): void {
    this.#clearLongPress();
    for (let i = this.#cleanups.length - 1; i >= 0; i--) {
      this.#cleanups[i]();
    }
    this.#cleanups.length = 0;
    this.#activePointers.clear();
  }

  #clearLongPress(): void {
    if (this.#longPressTimer !== null) {
      clearTimeout(this.#longPressTimer);
      this.#longPressTimer = null;
    }
  }

  #on<K extends keyof HTMLElementEventMap>(
    target: HTMLElement | Window,
    type: K,
    handler: (ev: HTMLElementEventMap[K]) => void,
    options?: AddEventListenerOptions
  ): void {
    target.addEventListener(type, handler as EventListener, options);
    this.#cleanups.push(() => target.removeEventListener(type, handler as EventListener, options));
  }

  #localCoords(e: { clientX: number; clientY: number }): { x: number; y: number } {
    const rect = this.#canvas.getBoundingClientRect();
    return { x: e.clientX - rect.left, y: e.clientY - rect.top };
  }

  #bindEvents(): void {
    const canvas = this.#canvas;
    canvas.style.touchAction = 'none';
    canvas.style.cursor = 'crosshair';
    canvas.style.outline = 'none';
    canvas.tabIndex = 0;

    this.#on(canvas, 'pointerdown', (e: PointerEvent) => {
      if (e.button !== 0 && e.pointerType === 'mouse') return;
      canvas.focus?.({ preventScroll: true });
      try {
        canvas.setPointerCapture?.(e.pointerId);
      } catch {
        // Synthetic test-harness events may not support pointer capture
      }
      const pt = this.#localCoords(e);
      this.#activePointers.set(e.pointerId, pt);

      if (this.#activePointers.size === 2) {
        this.#clearLongPress();
        if (this.#dragMode === 'patternQuery') {
          this.#engine.endPatternQuery();
        }
        this.#dragMode = 'none';
        const pts = Array.from(this.#activePointers.values());
        this.#pinchDist = Math.hypot(pts[1].x - pts[0].x, pts[1].y - pts[0].y);
        return;
      }

      const L = this.#engine.layout;
      this.#lastX = pt.x;
      this.#lastY = pt.y;
      this.#lastMoveTime = performance.now();
      this.#velocityX = 0;
      this.#engine.setPanVelocity(0);

      if (pt.x >= L.plotRight) {
        this.#dragMode = 'priceScale';
        canvas.style.cursor = 'ns-resize';
        return;
      }

      if (e.shiftKey) {
        this.#dragMode = 'patternQuery';
        this.#engine.beginPatternQuery(pt.x);
        return;
      }

      // Direct click on a historical analog bracket (#1..#5) on the canvas focuses that episode
      const hitAnalog = this.#engine.hitTestAnalogBadge(pt.x, pt.y);
      if (hitAnalog !== null) {
        this.#engine.focusAnalog(hitAnalog);
        this.#onActivity();
        return;
      }

      this.#dragMode = 'pan';
      canvas.style.cursor = 'grabbing';

      // Touch long-press (450ms without movement) activates Pattern Query drag on mobile
      if (e.pointerType === 'touch') {
        this.#touchStartX = pt.x;
        this.#touchStartY = pt.y;
        this.#clearLongPress();
        this.#longPressTimer = setTimeout(() => {
          this.#longPressTimer = null;
          if (this.#activePointers.size === 1 && this.#dragMode === 'pan') {
            this.#dragMode = 'patternQuery';
            this.#engine.beginPatternQuery(this.#touchStartX);
            this.#onActivity();
          }
        }, 450);
      }
      this.#onActivity();
    });

    this.#on(canvas, 'pointermove', (e: PointerEvent) => {
      const pt = this.#localCoords(e);
      if (this.#activePointers.has(e.pointerId)) {
        this.#activePointers.set(e.pointerId, pt);
      }

      if (this.#activePointers.size === 2) {
        const pts = Array.from(this.#activePointers.values());
        const dist = Math.hypot(pts[1].x - pts[0].x, pts[1].y - pts[0].y);
        if (this.#pinchDist > 4 && dist > 4) {
          const midX = (pts[0].x + pts[1].x) * 0.5;
          this.#engine.zoomAt(midX, dist / this.#pinchDist);
          this.#onActivity();
        }
        this.#pinchDist = dist;
        return;
      }

      if (this.#dragMode === 'none') {
        this.#engine.setCrosshair(pt.x, pt.y);
        canvas.style.cursor = pt.x >= this.#engine.layout.plotRight ? 'ns-resize' : 'crosshair';
        this.#onActivity();
        return;
      }

      const now = performance.now();
      const dt = Math.max(1, now - this.#lastMoveTime);
      const dx = pt.x - this.#lastX;
      const dy = pt.y - this.#lastY;
      this.#lastX = pt.x;
      this.#lastY = pt.y;
      this.#lastMoveTime = now;

      if (this.#dragMode === 'pan') {
        if (this.#longPressTimer !== null && Math.hypot(pt.x - this.#touchStartX, pt.y - this.#touchStartY) > 8) {
          this.#clearLongPress();
        }
        this.#engine.panBy(dx, dy);
        this.#velocityX = this.#velocityX * 0.4 + (dx / dt) * 1000 * 0.6;
      } else if (this.#dragMode === 'priceScale') {
        this.#engine.scalePriceByDrag(dy);
      } else if (this.#dragMode === 'patternQuery') {
        this.#engine.updatePatternQuery(pt.x);
      }
      this.#engine.setCrosshair(pt.x, pt.y);
      this.#onActivity();
    });

    const endPointer = (e: PointerEvent) => {
      this.#clearLongPress();
      this.#activePointers.delete(e.pointerId);
      try {
        if (canvas.hasPointerCapture?.(e.pointerId)) {
          canvas.releasePointerCapture?.(e.pointerId);
        }
      } catch {
        // Ignore synthetic event errors
      }

      // Smoothly transition from 2-finger pinch back to 1-finger pan when 1 finger lifts
      if (this.#activePointers.size === 1) {
        const remaining = Array.from(this.#activePointers.values())[0];
        this.#lastX = remaining.x;
        this.#lastY = remaining.y;
        this.#lastMoveTime = performance.now();
        this.#pinchDist = 0;
        this.#dragMode = 'pan';
        return;
      }

      if (this.#dragMode === 'pan' && Math.abs(this.#velocityX) > 60) {
        this.#engine.setPanVelocity(this.#velocityX);
      } else if (this.#dragMode === 'patternQuery') {
        this.#engine.endPatternQuery();
      }

      if (e.pointerType === 'touch') {
        this.#engine.clearCrosshair();
      }

      this.#dragMode = 'none';
      this.#velocityX = 0;
      this.#pinchDist = 0;
      canvas.style.cursor = 'crosshair';
      this.#onActivity();
    };

    this.#on(canvas, 'pointerup', endPointer);
    this.#on(canvas, 'pointercancel', endPointer);
    this.#on(canvas, 'pointerleave', () => {
      if (this.#dragMode === 'none') {
        this.#engine.clearCrosshair();
        this.#onActivity();
      }
    });

    this.#on(
      canvas,
      'wheel',
      (e: WheelEvent) => {
        e.preventDefault();
        const pt = this.#localCoords(e);
        if (Math.abs(e.deltaX) > Math.abs(e.deltaY) && !e.ctrlKey) {
          this.#engine.panBy(-e.deltaX);
          this.#onActivity();
          return;
        }
        const zoomFactor = Math.exp(-e.deltaY * 0.0018);
        this.#engine.zoomAt(pt.x, zoomFactor);
        this.#engine.setCrosshair(pt.x, pt.y);
        this.#onActivity();
      },
      { passive: false }
    );

    this.#on(canvas, 'dblclick', () => {
      this.#engine.resetView();
      this.#onActivity();
    });

    // Scoped to focusable canvas (never hijacks global window keys or sibling charts)
    this.#on(canvas, 'keydown', (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        this.#engine.clearPatternQuery();
      } else if (e.key === 'ArrowLeft') {
        e.preventDefault();
        this.#engine.panBy(64);
      } else if (e.key === 'ArrowRight') {
        e.preventDefault();
        this.#engine.panBy(-64);
      } else if (e.key === '+' || e.key === '=') {
        e.preventDefault();
        this.#engine.zoomAt(this.#engine.layout.plotWidth * 0.5, 1.2);
      } else if (e.key === '-') {
        e.preventDefault();
        this.#engine.zoomAt(this.#engine.layout.plotWidth * 0.5, 1 / 1.2);
      } else if (e.key === ' ') {
        e.preventDefault();
        this.#engine.resetView();
      } else {
        return;
      }
      this.#onActivity();
    });

    if (typeof ResizeObserver !== 'undefined') {
      const ro = new ResizeObserver((entries) => {
        for (const entry of entries) {
          const { width, height } = entry.contentRect;
          if (width > 0 && height > 0) {
            this.#onResize(width, height);
          }
        }
      });
      ro.observe(this.#container);
      this.#cleanups.push(() => ro.disconnect());
    }
  }
}
