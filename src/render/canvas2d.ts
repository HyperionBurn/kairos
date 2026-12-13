import type { FontToken, RenderCommand, ViewportSize } from '../core/types.ts';

const CSS_FONTS: Record<FontToken, string> = {
  mono11: '11px "IBM Plex Mono", ui-monospace, SFMono-Regular, Menlo, monospace',
  mono10: '10px "IBM Plex Mono", ui-monospace, SFMono-Regular, Menlo, monospace',
  sans11: '500 11px "IBM Plex Sans", -apple-system, BlinkMacSystemFont, sans-serif',
  sans10: '600 10px "IBM Plex Sans", -apple-system, BlinkMacSystemFont, sans-serif',
};

/**
 * Canvas2DRenderer
 *
 * Stateless HTML5 Canvas2D backend consuming platform-agnostic RenderCommand[].
 * To port ChartMaxx to Flutter, replace only this ~140-line file with a
 * Flutter CustomPainter switching on the exact same RenderCommand union.
 */
export class Canvas2DRenderer {
  #canvas: HTMLCanvasElement;
  #ctx: CanvasRenderingContext2D;
  #width = 0;
  #height = 0;
  #dpr = 1;

  constructor(canvas: HTMLCanvasElement) {
    this.#canvas = canvas;
    const ctx = canvas.getContext('2d', { alpha: false });
    if (!ctx) {
      throw new Error('ChartMaxx: failed to acquire 2D canvas context');
    }
    this.#ctx = ctx;
  }

  resize(viewport: ViewportSize): void {
    const { width, height, dpr } = viewport;
    if (width === this.#width && height === this.#height && dpr === this.#dpr) return;
    this.#width = width;
    this.#height = height;
    this.#dpr = dpr;

    this.#canvas.width = Math.round(width * dpr);
    this.#canvas.height = Math.round(height * dpr);
  }

  render(commands: readonly RenderCommand[]): void {
    const ctx = this.#ctx;
    ctx.save();
    ctx.setTransform(this.#dpr, 0, 0, this.#dpr, 0, 0);

    for (let i = 0; i < commands.length; i++) {
      const cmd = commands[i];
      switch (cmd.type) {
        case 'clear': {
          ctx.globalAlpha = 1;
          ctx.fillStyle = cmd.color;
          ctx.fillRect(0, 0, this.#width, this.#height);
          break;
        }
        case 'clip': {
          ctx.save();
          ctx.beginPath();
          ctx.rect(cmd.x, cmd.y, cmd.w, cmd.h);
          ctx.clip();
          break;
        }
        case 'unclip': {
          ctx.restore();
          break;
        }
        case 'rect': {
          ctx.globalAlpha = cmd.alpha ?? 1;
          if (cmd.radius && cmd.radius > 0) {
            drawRoundedRectPath(ctx, cmd.x, cmd.y, cmd.w, cmd.h, cmd.radius);
            if (cmd.fill) {
              ctx.fillStyle = cmd.fill;
              ctx.fill();
            }
            if (cmd.stroke) {
              ctx.strokeStyle = cmd.stroke;
              ctx.lineWidth = cmd.lineWidth ?? 1;
              ctx.stroke();
            }
          } else {
            if (cmd.fill) {
              ctx.fillStyle = cmd.fill;
              ctx.fillRect(cmd.x, cmd.y, cmd.w, cmd.h);
            }
            if (cmd.stroke) {
              ctx.strokeStyle = cmd.stroke;
              ctx.lineWidth = cmd.lineWidth ?? 1;
              ctx.strokeRect(cmd.x, cmd.y, cmd.w, cmd.h);
            }
          }
          break;
        }
        case 'line': {
          ctx.globalAlpha = cmd.alpha ?? 1;
          ctx.strokeStyle = cmd.stroke;
          ctx.lineWidth = cmd.lineWidth ?? 1;
          ctx.setLineDash(cmd.dash ?? []);
          ctx.beginPath();
          ctx.moveTo(cmd.x1, cmd.y1);
          ctx.lineTo(cmd.x2, cmd.y2);
          ctx.stroke();
          ctx.lineJoin = 'miter';
          ctx.lineCap = 'butt';
          if (cmd.dash) ctx.setLineDash([]);
          break;
        }
        case 'polyline': {
          if (cmd.points.length < 2) break;
          ctx.globalAlpha = cmd.alpha ?? 1;
          ctx.strokeStyle = cmd.stroke;
          ctx.lineWidth = cmd.lineWidth ?? 1.5;
          ctx.lineJoin = 'round';
          ctx.lineCap = 'round';
          ctx.setLineDash(cmd.dash ?? []);
          ctx.beginPath();
          ctx.moveTo(cmd.points[0].x, cmd.points[0].y);
          for (let j = 1; j < cmd.points.length; j++) {
            ctx.lineTo(cmd.points[j].x, cmd.points[j].y);
          }
          ctx.stroke();
          ctx.lineJoin = 'miter';
          ctx.lineCap = 'butt';
          if (cmd.dash) ctx.setLineDash([]);
          break;
        }
        case 'polygon': {
          if (cmd.points.length < 3) break;
          ctx.globalAlpha = cmd.alpha ?? 1;
          ctx.beginPath();
          ctx.moveTo(cmd.points[0].x, cmd.points[0].y);
          for (let j = 1; j < cmd.points.length; j++) {
            ctx.lineTo(cmd.points[j].x, cmd.points[j].y);
          }
          ctx.closePath();
          ctx.fillStyle = cmd.fill;
          ctx.fill();
          if (cmd.stroke) {
            ctx.strokeStyle = cmd.stroke;
            ctx.lineWidth = cmd.lineWidth ?? 1;
            ctx.stroke();
          }
          break;
        }
        case 'gradientArea': {
          if (cmd.points.length < 2) break;
          ctx.globalAlpha = 1;
          let minY = cmd.baselineY;
          for (let j = 0; j < cmd.points.length; j++) {
            if (cmd.points[j].y < minY) minY = cmd.points[j].y;
          }
          const grad = ctx.createLinearGradient(0, minY, 0, cmd.baselineY);
          grad.addColorStop(0, cmd.topColor);
          grad.addColorStop(1, cmd.bottomColor);

          ctx.beginPath();
          ctx.moveTo(cmd.points[0].x, cmd.baselineY);
          for (let j = 0; j < cmd.points.length; j++) {
            ctx.lineTo(cmd.points[j].x, cmd.points[j].y);
          }
          ctx.lineTo(cmd.points[cmd.points.length - 1].x, cmd.baselineY);
          ctx.closePath();
          ctx.fillStyle = grad;
          ctx.fill();

          if (cmd.stroke) {
            ctx.beginPath();
            ctx.moveTo(cmd.points[0].x, cmd.points[0].y);
            for (let j = 1; j < cmd.points.length; j++) {
              ctx.lineTo(cmd.points[j].x, cmd.points[j].y);
            }
            ctx.strokeStyle = cmd.stroke;
            ctx.lineWidth = cmd.lineWidth ?? 2;
            ctx.stroke();
          }
          break;
        }
        case 'circle': {
          ctx.globalAlpha = cmd.alpha ?? 1;
          ctx.beginPath();
          ctx.arc(cmd.cx, cmd.cy, cmd.r, 0, Math.PI * 2);
          if (cmd.fill) {
            ctx.fillStyle = cmd.fill;
            ctx.fill();
          }
          if (cmd.stroke) {
            ctx.strokeStyle = cmd.stroke;
            ctx.lineWidth = cmd.lineWidth ?? 1;
            ctx.stroke();
          }
          break;
        }
        case 'text': {
          ctx.globalAlpha = cmd.alpha ?? 1;
          ctx.font = CSS_FONTS[cmd.font];
          ctx.fillStyle = cmd.color;
          ctx.textAlign = cmd.align ?? 'left';
          ctx.textBaseline = cmd.baseline ?? 'alphabetic';
          ctx.fillText(cmd.text, cmd.x, cmd.y);
          break;
        }
      }
    }

    ctx.restore();
  }
}

function drawRoundedRectPath(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number
): void {
  const rad = Math.min(r, w * 0.5, h * 0.5);
  ctx.beginPath();
  ctx.moveTo(x + rad, y);
  ctx.lineTo(x + w - rad, y);
  ctx.quadraticCurveTo(x + w, y, x + w, y + rad);
  ctx.lineTo(x + w, y + h - rad);
  ctx.quadraticCurveTo(x + w, y + h, x + w - rad, y + h);
  ctx.lineTo(x + rad, y + h);
  ctx.quadraticCurveTo(x, y + h, x, y + h - rad);
  ctx.lineTo(x, y + rad);
  ctx.quadraticCurveTo(x, y, x + rad, y);
  ctx.closePath();
}
