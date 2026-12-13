import { formatPrice } from './scale.ts';
import type { ChartEngine } from './state.ts';
import { TIMEFRAME_MS } from './types.ts';
import type { ChartTheme, FontToken, RenderCommand } from './types.ts';

const FONT_MONO_11: FontToken = 'mono11';
const FONT_MONO_10: FontToken = 'mono10';
const FONT_SANS_11: FontToken = 'sans11';
const FONT_SANS_10: FontToken = 'sans10';
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'] as const;

/**
 * SceneBuilder
 *
 * Pure compiler: (ChartEngine, ChartTheme, nowMs?) -> RenderCommand[]
 * Only processes the visible bar slice O(visibleBars), never touching off-screen bars.
 * Completely independent of HTML5 Canvas2D or DOM — ready for Flutter CustomPainter.
 */
export function buildScene(
  engine: ChartEngine,
  theme: ChartTheme,
  nowMs: number = Date.now()
): RenderCommand[] {
  const cmds: RenderCommand[] = [];
  const L = engine.layout;
  const features = engine.features;
  const bars = engine.store.getAllBarsReadonly();
  const n = bars.length;

  cmds.push({ type: 'clear', color: theme.bg });

  if (n === 0) {
    cmds.push({
      type: 'text',
      x: L.plotLeft + L.plotWidth * 0.5,
      y: L.plotTop + L.plotHeight * 0.5,
      text: 'Waiting for market data…',
      color: theme.textMuted,
      font: FONT_SANS_11,
      align: 'center',
      baseline: 'middle',
    });
    return cmds;
  }

  const priceTicks = engine.priceScale.getTicks(Math.max(4, Math.floor(L.plotHeight / 62)));
  for (let i = 0; i < priceTicks.length; i++) {
    const y = Math.round(engine.priceScale.priceToY(priceTicks[i])) + 0.5;
    if (y < L.plotTop || y > L.plotBottom) continue;
    cmds.push({
      type: 'line',
      x1: L.plotLeft,
      y1: y,
      x2: L.plotRight,
      y2: y,
      stroke: theme.grid,
      lineWidth: 1,
    });
  }

  const { start, end, visibleFutureSteps } = engine.timeScale.getVisibleRange();

  const isUtc = engine.timezone === 'utc';
  // Vertical time grid lines with day-boundary awareness
  const timeTicks: Array<{ x: number; label: string; isDayBoundary: boolean }> = [];
  let lastTickX = -999;
  let lastDayKey = -1;
  for (let i = start; i <= end; i++) {
    const x = engine.timeScale.indexToX(i);
    if (x < L.plotLeft + 24 || x > L.plotRight - 24) continue;
    if (x - lastTickX >= 105) {
      const d = new Date(bars[i].time);
      const dayKey = isUtc
        ? d.getUTCFullYear() * 10000 + d.getUTCMonth() * 100 + d.getUTCDate()
        : d.getFullYear() * 10000 + d.getMonth() * 100 + d.getDate();
      const isDayBoundary = lastDayKey !== -1 && dayKey !== lastDayKey;
      lastDayKey = dayKey;
      timeTicks.push({
        x,
        label: isDayBoundary
          ? formatDayLabel(bars[i].time, isUtc)
          : formatTimeLabel(bars[i].time, engine.store.timeframe, isUtc),
        isDayBoundary,
      });
      lastTickX = x;
      const gx = Math.round(x) + 0.5;
      cmds.push({
        type: 'line',
        x1: gx,
        y1: L.plotTop,
        x2: gx,
        y2: L.plotBottom,
        stroke: theme.grid,
        lineWidth: 1,
      });
    }
  }

  // ---- Clipped Plot Region ----
  cmds.push({ type: 'clip', x: L.plotLeft, y: L.plotTop, w: L.plotWidth, h: L.plotHeight });

  // 1. Future Whitespace Divider ("NOW" boundary)
  const lastBounds = engine.timeScale.barPixelBounds(n - 1);
  const nowX = lastBounds.right + 2;
  if (nowX < L.plotRight && nowX > L.plotLeft) {
    cmds.push({
      type: 'rect',
      x: nowX,
      y: L.plotTop,
      w: L.plotRight - nowX,
      h: L.plotHeight,
      fill: theme.futureShade,
    });
    cmds.push({
      type: 'line',
      x1: Math.round(nowX) + 0.5,
      y1: L.plotTop,
      x2: Math.round(nowX) + 0.5,
      y2: L.plotBottom,
      stroke: theme.axisBorder,
      lineWidth: 1,
      dash: [2, 4],
    });
  }

  // 2. Gap Seam Markers (binary-searched O(log G + visibleGaps), culling overlapping pills)
  if (features.showGapSeams) {
    const gaps = engine.store.gaps;
    let lo = 0;
    let hi = gaps.length;
    while (lo < hi) {
      const mid = (lo + hi) >>> 1;
      if (gaps[mid].afterIndex < start) lo = mid + 1;
      else hi = mid;
    }
    let lastGapPillX = -999;
    for (let g = lo; g < gaps.length; g++) {
      const gap = gaps[g];
      if (gap.afterIndex > end) break;
      const bPrev = engine.timeScale.barPixelBounds(gap.afterIndex - 1);
      const bNext = engine.timeScale.barPixelBounds(gap.afterIndex);
      const gx = Math.round((bPrev.right + bNext.left) * 0.5) + 0.5;
      cmds.push({ type: 'rect', x: gx - 4, y: L.plotTop, w: 8, h: L.plotHeight, fill: theme.gapBg });
      cmds.push({
        type: 'line',
        x1: gx,
        y1: L.plotTop,
        x2: gx,
        y2: L.plotBottom,
        stroke: theme.gapLine,
        lineWidth: 1,
        dash: [2, 3],
      });
      if (gx - lastGapPillX >= 72) {
        lastGapPillX = gx;
        const label = `⋮ ${formatDurationShort(gap.durationMs)} gap`;
        const pillX = Math.max(L.plotLeft + 4, Math.min(L.plotRight - 68, gx - 32));
        cmds.push({
          type: 'rect',
          x: pillX,
          y: L.plotTop + 54,
          w: 64,
          h: 16,
          fill: theme.surface,
          stroke: theme.gapLine,
          lineWidth: 1,
          radius: 4,
        });
        cmds.push({
          type: 'text',
          x: pillX + 32,
          y: L.plotTop + 62,
          text: label,
          color: theme.gapText,
          font: FONT_MONO_10,
          align: 'center',
          baseline: 'middle',
        });
      }
    }
  }

  // 3. Historical Analog Highlight Brackets
  const quantum = engine.quantum;
  if (quantum && (features.showQuantumField || features.showAnalogPaths)) {
    for (let m = 0; m < quantum.matches.length; m++) {
      const match = quantum.matches[m];
      if (match.endIndex < start || match.startIndex > end) continue;
      const x1 = engine.timeScale.barPixelBounds(match.startIndex).left;
      const x2 = engine.timeScale.barPixelBounds(match.endIndex).right;
      const isFocused = engine.highlightedAnalogIndex === m;
      cmds.push({
        type: 'rect',
        x: x1,
        y: L.plotTop,
        w: Math.max(2, x2 - x1),
        h: L.plotHeight,
        fill: theme.quantumMid,
        alpha: isFocused ? 0.14 : 0.045,
      });
      cmds.push({
        type: 'line',
        x1,
        y1: L.plotTop + 2,
        x2,
        y2: L.plotTop + 2,
        stroke: theme.quantumMedian,
        lineWidth: isFocused ? 2.5 : 1.5,
        alpha: isFocused ? 0.95 : 0.55,
      });
      const analogLabelY = L.plotWidth < 480 ? L.plotTop + 56 : L.plotTop + 34;
      cmds.push({
        type: 'text',
        x: x1 + 3,
        y: analogLabelY,
        text: `#${m + 1} ${Math.round(match.similarity * 100)}%`,
        color: theme.quantumMedian,
        font: FONT_MONO_10,
        align: 'left',
        baseline: 'middle',
        alpha: isFocused ? 1 : 0.72,
      });
    }
  }

  // 4. Custom Shift+Drag Pattern Query Highlight
  const pq = engine.patternQuery;
  if (pq) {
    const qStart = Math.min(pq.startIndex, pq.endIndex);
    const qEnd = Math.max(pq.startIndex, pq.endIndex);
    const x1 = engine.timeScale.barPixelBounds(qStart).left;
    const x2 = engine.timeScale.barPixelBounds(qEnd).right;
    cmds.push({
      type: 'rect',
      x: x1,
      y: L.plotTop,
      w: Math.max(4, x2 - x1),
      h: L.plotHeight,
      fill: theme.queryBg,
      stroke: theme.queryBorder,
      lineWidth: 1,
    });
    const deltaPct =
      bars[qStart] && bars[qEnd]
        ? ((bars[qEnd].close - bars[qStart].open) / Math.max(1e-9, bars[qStart].open)) * 100
        : 0;
    const sign = deltaPct >= 0 ? '+' : '';
    const queryLabelY = L.plotWidth < 480 ? L.plotTop + 56 : L.plotTop + 36;
    cmds.push({
      type: 'text',
      x: x1 + 6,
      y: queryLabelY,
      text: `QUERY ${qEnd - qStart + 1}b · ${sign}${deltaPct.toFixed(2)}% (Esc)`,
      color: theme.quantumMedian,
      font: FONT_MONO_10,
      align: 'left',
      baseline: 'middle',
    });
  }

  // 5. Volume Histogram (bottom 18% of plot)
  if (features.showVolume) {
    let maxVol = 0;
    for (let i = start; i <= end; i++) {
      if (bars[i].volume > maxVol) maxVol = bars[i].volume;
    }
    if (maxVol > 0) {
      const volMaxH = L.plotHeight * 0.18;
      for (let i = start; i <= end; i++) {
        const b = bars[i];
        const bounds = engine.timeScale.barPixelBounds(i);
        const h = Math.max(1, (b.volume / maxVol) * volMaxH);
        const pad = Math.min(2, bounds.width * 0.14);
        cmds.push({
          type: 'rect',
          x: bounds.left + pad,
          y: L.plotBottom - h,
          w: Math.max(1, bounds.width - pad * 2),
          h,
          fill: b.close >= b.open ? theme.volumeBull : theme.volumeBear,
        });
      }
    }
  }

  // 6. Main Price Series (with smooth Signal-to-Noise attenuation under Elastic Time-Warp)
  const warpStrength = features.timeWarpStrength;
  if (engine.style === 'candles' || engine.style === 'hollow') {
    for (let i = start; i <= end; i++) {
      const b = bars[i];
      const bounds = engine.timeScale.barPixelBounds(i);
      const isBull = b.close >= b.open;
      const yOpen = engine.priceScale.priceToY(b.open);
      const yClose = engine.priceScale.priceToY(b.close);
      const yHigh = engine.priceScale.priceToY(b.high);
      const yLow = engine.priceScale.priceToY(b.low);

      // Signal-to-noise visual hierarchy: compressed low-information chop subtly dims,
      // while high-negentropy / high-volume structural candles stay 100% razor-bright.
      const weight = engine.timeScale.getBarWeight(i);
      const normSignal = Math.max(0.32, Math.min(1, (weight - 0.3) / 0.75));
      const barAlpha = warpStrength > 0.05 ? 1 - warpStrength * (1 - normSignal) : 1;

      const cx = Math.round(bounds.center) + 0.5;
      cmds.push({
        type: 'line',
        x1: cx,
        y1: yHigh,
        x2: cx,
        y2: yLow,
        stroke: isBull ? theme.bullWick : theme.bearWick,
        lineWidth: 1,
        alpha: barAlpha,
      });

      const bodyPad = bounds.width > 5 ? Math.max(1, bounds.width * 0.16) : 0.4;
      const bodyW = Math.max(1.2, bounds.width - bodyPad * 2);
      const bodyTop = Math.min(yOpen, yClose);
      const bodyH = Math.max(1.2, Math.abs(yClose - yOpen));
      const bodyColor = isBull ? theme.bullBody : theme.bearBody;

      if (engine.style === 'hollow' && isBull) {
        cmds.push({
          type: 'rect',
          x: bounds.center - bodyW * 0.5,
          y: bodyTop,
          w: bodyW,
          h: bodyH,
          fill: theme.bg,
          stroke: bodyColor,
          lineWidth: 1.2,
          alpha: barAlpha,
        });
      } else {
        cmds.push({
          type: 'rect',
          x: bounds.center - bodyW * 0.5,
          y: bodyTop,
          w: bodyW,
          h: bodyH,
          fill: bodyColor,
          alpha: barAlpha,
        });
      }
    }
  } else {
    const pts: Array<{ x: number; y: number }> = [];
    for (let i = start; i <= end; i++) {
      pts.push({ x: engine.timeScale.indexToX(i), y: engine.priceScale.priceToY(bars[i].close) });
    }
    if (pts.length === 1) {
      cmds.push({
        type: 'circle',
        cx: pts[0].x,
        cy: pts[0].y,
        r: 3.5,
        fill: theme.lineColor,
      });
    } else if (engine.style === 'area') {
      cmds.push({
        type: 'gradientArea',
        points: pts,
        baselineY: L.plotBottom,
        topColor: theme.areaTop,
        bottomColor: theme.areaBottom,
        stroke: theme.lineColor,
        lineWidth: 2,
      });
    } else {
      cmds.push({ type: 'polyline', points: pts, stroke: theme.lineColor, lineWidth: 2 });
    }
  }

  // 7. EMA(20)
  if (features.showEma) {
    const ema = engine.metrics.ema20;
    const pts: Array<{ x: number; y: number }> = [];
    for (let i = start; i <= end; i++) {
      pts.push({ x: engine.timeScale.indexToX(i), y: engine.priceScale.priceToY(ema[i]) });
    }
    cmds.push({ type: 'polyline', points: pts, stroke: theme.emaColor, lineWidth: 1.5, alpha: 0.9 });
  }

  // 8. QUANTUM PROBABILITY FIELD & LIVE PATTERN ECHO (Smooth Multi-Sigma Contours)
  if (quantum && visibleFutureSteps > 0) {
    const anchorX = engine.timeScale.indexToX(n - 1);
    const anchorY = engine.priceScale.priceToY(quantum.anchorPrice);

    if (features.showQuantumField) {
      // 8a. Outer 10%–90% probability envelope (smooth continuous polygon)
      const outerPoly: Array<{ x: number; y: number }> = [{ x: anchorX, y: anchorY }];
      const outerUpperLine: Array<{ x: number; y: number }> = [{ x: anchorX, y: anchorY }];
      const outerLowerLine: Array<{ x: number; y: number }> = [{ x: anchorX, y: anchorY }];
      for (let s = 0; s < quantum.outerUpper.length; s++) {
        const pt = {
          x: engine.timeScale.indexToX(n + s),
          y: engine.priceScale.priceToY(quantum.outerUpper[s]),
        };
        outerPoly.push(pt);
        outerUpperLine.push(pt);
      }
      for (let s = quantum.outerLower.length - 1; s >= 0; s--) {
        outerPoly.push({
          x: engine.timeScale.indexToX(n + s),
          y: engine.priceScale.priceToY(quantum.outerLower[s]),
        });
      }
      for (let s = 0; s < quantum.outerLower.length; s++) {
        outerLowerLine.push({
          x: engine.timeScale.indexToX(n + s),
          y: engine.priceScale.priceToY(quantum.outerLower[s]),
        });
      }
      cmds.push({ type: 'polygon', points: outerPoly, fill: theme.quantumLow, alpha: 0.24 });
      cmds.push({
        type: 'polyline',
        points: outerUpperLine,
        stroke: theme.quantumMid,
        lineWidth: 1,
        alpha: 0.28,
      });
      cmds.push({
        type: 'polyline',
        points: outerLowerLine,
        stroke: theme.quantumMid,
        lineWidth: 1,
        alpha: 0.28,
      });

      // 8b. Inner 25%–75% (IQR) high-probability core envelope
      const innerPoly: Array<{ x: number; y: number }> = [{ x: anchorX, y: anchorY }];
      const innerUpperLine: Array<{ x: number; y: number }> = [{ x: anchorX, y: anchorY }];
      const innerLowerLine: Array<{ x: number; y: number }> = [{ x: anchorX, y: anchorY }];
      for (let s = 0; s < quantum.upperBand.length; s++) {
        const pt = {
          x: engine.timeScale.indexToX(n + s),
          y: engine.priceScale.priceToY(quantum.upperBand[s]),
        };
        innerPoly.push(pt);
        innerUpperLine.push(pt);
      }
      for (let s = quantum.lowerBand.length - 1; s >= 0; s--) {
        innerPoly.push({
          x: engine.timeScale.indexToX(n + s),
          y: engine.priceScale.priceToY(quantum.lowerBand[s]),
        });
      }
      for (let s = 0; s < quantum.lowerBand.length; s++) {
        innerLowerLine.push({
          x: engine.timeScale.indexToX(n + s),
          y: engine.priceScale.priceToY(quantum.lowerBand[s]),
        });
      }
      cmds.push({ type: 'polygon', points: innerPoly, fill: theme.quantumMid, alpha: 0.26 });
      cmds.push({
        type: 'polyline',
        points: innerUpperLine,
        stroke: theme.quantumHigh,
        lineWidth: 1,
        alpha: 0.42,
      });
      cmds.push({
        type: 'polyline',
        points: innerLowerLine,
        stroke: theme.quantumHigh,
        lineWidth: 1,
        alpha: 0.42,
      });

      // 8c. High-density probability core highlights (from densityGrid where Ψ > 0.72)
      const colW = engine.timeScale.pixelsPerUnit;
      for (let i = 0; i < quantum.densityGrid.length; i++) {
        const cell = quantum.densityGrid[i];
        if (cell.density < 0.72 || cell.step > visibleFutureSteps + 1) continue;
        const cx = engine.timeScale.indexToX(n - 1 + cell.step);
        const yTop = engine.priceScale.priceToY(cell.priceHigh);
        const yBot = engine.priceScale.priceToY(cell.priceLow);
        cmds.push({
          type: 'rect',
          x: cx - colW * 0.5,
          y: yTop,
          w: colW,
          h: Math.max(1.5, yBot - yTop),
          fill: theme.quantumHigh,
          alpha: (cell.density - 0.65) * 0.45,
        });
      }

      // 8d. Median consensus trajectory ridge
      const medPts: Array<{ x: number; y: number }> = [{ x: anchorX, y: anchorY }];
      for (let s = 0; s < quantum.medianPath.length; s++) {
        medPts.push({
          x: engine.timeScale.indexToX(n + s),
          y: engine.priceScale.priceToY(quantum.medianPath[s]),
        });
      }
      cmds.push({
        type: 'polyline',
        points: medPts,
        stroke: theme.quantumMedian,
        lineWidth: 1.75,
        dash: [4, 3],
        alpha: 0.92,
      });
    }

    if (features.showAnalogPaths) {
      for (let m = 0; m < quantum.matches.length; m++) {
        const match = quantum.matches[m];
        const pts: Array<{ x: number; y: number }> = [{ x: anchorX, y: anchorY }];
        for (let s = 0; s < match.projectedPrices.length; s++) {
          pts.push({
            x: engine.timeScale.indexToX(n + s),
            y: engine.priceScale.priceToY(match.projectedPrices[s]),
          });
        }
        const isFocused = engine.highlightedAnalogIndex === m;
        cmds.push({
          type: 'polyline',
          points: pts,
          stroke: isFocused ? theme.quantumHigh : theme.analogGhost,
          lineWidth: isFocused ? 2.2 : 1.15,
          alpha: isFocused ? 0.95 : 0.25 + match.similarity * 0.35,
        });
      }
    }
  }

  // 9. Live Price Line + Animated Pulse
  const lastBar = bars[n - 1];
  const lastY = engine.priceScale.priceToY(lastBar.close);
  const liveColor = lastBar.close >= lastBar.open ? theme.bullBody : theme.bearBody;
  cmds.push({
    type: 'line',
    x1: L.plotLeft,
    y1: Math.round(lastY) + 0.5,
    x2: L.plotRight,
    y2: Math.round(lastY) + 0.5,
    stroke: liveColor,
    lineWidth: 1,
    dash: [3, 3],
    alpha: 0.72,
  });

  const tipX = engine.timeScale.indexToX(n - 1);
  if (tipX >= L.plotLeft && tipX <= L.plotRight) {
    const energy = engine.pulseEnergy;
    if (energy > 0.01) {
      const progress = 1 - energy;
      cmds.push({
        type: 'circle',
        cx: tipX,
        cy: lastY,
        r: 3 + progress * 9,
        fill: liveColor,
        alpha: 0.42 * energy,
      });
    }
    cmds.push({ type: 'circle', cx: tipX, cy: lastY, r: 3, fill: liveColor, alpha: 0.95 });
  }

  // 10. Crosshair
  const ch = engine.crosshair;
  if (ch.active) {
    const cx = Math.round(ch.x) + 0.5;
    const cy = Math.round(ch.y) + 0.5;
    cmds.push({
      type: 'line',
      x1: cx,
      y1: L.plotTop,
      x2: cx,
      y2: L.plotBottom,
      stroke: theme.crosshair,
      lineWidth: 1,
      dash: [4, 4],
    });
    cmds.push({
      type: 'line',
      x1: L.plotLeft,
      y1: cy,
      x2: L.plotRight,
      y2: cy,
      stroke: theme.crosshair,
      lineWidth: 1,
      dash: [4, 4],
    });
  }

  cmds.push({ type: 'unclip' });

  // ---- Entropy Regime Ribbon ----
  if (features.showEntropyRibbon && L.entropyRibbonHeight > 0) {
    const ry = L.plotBottom;
    const rh = L.entropyRibbonHeight;
    cmds.push({ type: 'rect', x: L.plotLeft, y: ry, w: L.plotWidth, h: rh, fill: theme.surface });
    cmds.push({
      type: 'line',
      x1: L.plotLeft,
      y1: ry + 0.5,
      x2: L.plotRight,
      y2: ry + 0.5,
      stroke: theme.axisBorder,
      lineWidth: 1,
    });

    const ent = engine.metrics.entropy;
    for (let i = start; i <= end; i++) {
      const bounds = engine.timeScale.barPixelBounds(i);
      const hVal = ent[i] ?? 0.5;
      const color =
        hVal < 0.48
          ? theme.entropyOrder
          : hVal < 0.72
            ? theme.entropyMid
            : theme.entropyChaos;
      const barH = Math.max(2, (1 - hVal) * (rh - 4));
      cmds.push({
        type: 'rect',
        x: bounds.left,
        y: ry + rh - barH - 2,
        w: Math.max(1, bounds.width + 0.4),
        h: barH,
        fill: color,
        alpha: 0.75,
      });
    }

    cmds.push({
      type: 'rect',
      x: L.plotLeft + 4,
      y: ry + 2,
      w: 88,
      h: rh - 4,
      fill: theme.bg,
      radius: 2,
      alpha: 0.92,
    });
    cmds.push({
      type: 'text',
      x: L.plotLeft + 8,
      y: ry + rh * 0.5,
      text: `ENTROPY H=${(ent[n - 1] ?? 0.5).toFixed(2)}`,
      color: theme.textMuted,
      font: FONT_MONO_10,
      align: 'left',
      baseline: 'middle',
    });
  }

  // ---- Right Price Axis ----
  cmds.push({ type: 'rect', x: L.plotRight, y: 0, w: L.priceAxisWidth, h: L.height, fill: theme.bg });
  cmds.push({
    type: 'line',
    x1: Math.round(L.plotRight) + 0.5,
    y1: 0,
    x2: Math.round(L.plotRight) + 0.5,
    y2: L.height,
    stroke: theme.axisBorder,
    lineWidth: 1,
  });

  const stepMsLive = TIMEFRAME_MS[engine.store.timeframe];
  const remainingLiveMs = lastBar.time + stepMsLive - nowMs;
  const showCountdownLive = remainingLiveMs > 0 && remainingLiveMs <= stepMsLive;
  const liveTagH = showCountdownLive ? 30 : 20;
  const liveTagTop = Math.max(L.plotTop, Math.min(L.plotBottom - liveTagH, lastY - 10));
  const liveTagVisible = lastY >= L.plotTop && lastY <= L.plotBottom;

  for (let i = 0; i < priceTicks.length; i++) {
    const y = engine.priceScale.priceToY(priceTicks[i]);
    if (y < L.plotTop + 6 || y > L.plotBottom - 6) continue;
    // Skip axis tick text that would collide with the live price+countdown pill
    if (liveTagVisible && y >= liveTagTop - 6 && y <= liveTagTop + liveTagH + 6) continue;
    cmds.push({
      type: 'text',
      x: L.plotRight + 8,
      y,
      text: formatPrice(priceTicks[i]),
      color: theme.axisText,
      font: FONT_MONO_11,
      align: 'left',
      baseline: 'middle',
    });
  }

  if (liveTagVisible) {
    cmds.push({
      type: 'rect',
      x: L.plotRight + 2,
      y: liveTagTop,
      w: L.priceAxisWidth - 4,
      h: liveTagH,
      fill: liveColor,
      radius: 2,
    });
    cmds.push({
      type: 'text',
      x: L.plotRight + 8,
      y: liveTagTop + 10,
      text: formatPrice(lastBar.close),
      color: theme.liveTagText,
      font: FONT_MONO_11,
      align: 'left',
      baseline: 'middle',
    });
    if (showCountdownLive) {
      cmds.push({
        type: 'text',
        x: L.plotRight + 8,
        y: liveTagTop + 23,
        text: formatCountdown(remainingLiveMs),
        color: theme.liveCountdownText,
        font: FONT_MONO_10,
        align: 'left',
        baseline: 'middle',
      });
    }
  }

  if (ch.active) {
    const chTop = Math.max(L.plotTop, Math.min(L.plotBottom - 20, ch.y - 10));
    cmds.push({
      type: 'rect',
      x: L.plotRight + 2,
      y: chTop,
      w: L.priceAxisWidth - 4,
      h: 20,
      fill: theme.crosshairLabelBg,
      radius: 3,
    });
    cmds.push({
      type: 'text',
      x: L.plotRight + 8,
      y: chTop + 10,
      text: formatPrice(ch.price),
      color: theme.crosshairLabelText,
      font: FONT_MONO_11,
      align: 'left',
      baseline: 'middle',
    });
  }

  // ---- Bottom Time Axis ----
  const timeY = L.plotBottom + L.entropyRibbonHeight;
  cmds.push({ type: 'rect', x: L.plotLeft, y: timeY, w: L.plotWidth, h: L.timeAxisHeight, fill: theme.bg });
  cmds.push({
    type: 'line',
    x1: L.plotLeft,
    y1: timeY + 0.5,
    x2: L.plotRight,
    y2: timeY + 0.5,
    stroke: theme.axisBorder,
    lineWidth: 1,
  });

  for (let i = 0; i < timeTicks.length; i++) {
    cmds.push({
      type: 'text',
      x: timeTicks[i].x,
      y: timeY + L.timeAxisHeight * 0.52,
      text: timeTicks[i].label,
      color: timeTicks[i].isDayBoundary ? theme.textPrimary : theme.axisText,
      font: timeTicks[i].isDayBoundary ? FONT_SANS_10 : FONT_MONO_10,
      align: 'center',
      baseline: 'middle',
    });
  }

  if (ch.active) {
    let timeText = '';
    if (ch.inFuture) {
      const futureMs = lastBar.time + ch.futureStep * TIMEFRAME_MS[engine.store.timeframe];
      timeText = `+${ch.futureStep} · ${formatTimeLabel(futureMs, engine.store.timeframe, isUtc)}`;
    } else if (ch.time !== null) {
      timeText = formatTimeLabel(ch.time, engine.store.timeframe, isUtc);
    }
    if (timeText) {
      const bw = Math.max(66, timeText.length * 6.5 + 14);
      const bx = Math.max(2, Math.min(L.plotRight - bw - 2, ch.x - bw * 0.5));
      cmds.push({
        type: 'rect',
        x: bx,
        y: timeY + 4,
        w: bw,
        h: 20,
        fill: theme.crosshairLabelBg,
        radius: 3,
      });
      cmds.push({
        type: 'text',
        x: bx + bw * 0.5,
        y: timeY + 14,
        text: timeText,
        color: theme.crosshairLabelText,
        font: FONT_MONO_10,
        align: 'center',
        baseline: 'middle',
      });
    }
  }

  if (features.timeWarpStrength > 0.04) {
    const labelMode = features.timeWarpMode === 'clock' ? 'WARP' : `${features.timeWarpMode.toUpperCase()} WARP`;
    const warpLabel = `${labelMode} ${Math.round(features.timeWarpStrength * 100)}%`;
    const bw = 122;
    const badgeY = L.plotWidth < 480 ? L.plotTop + 72 : L.plotTop + 8;
    const badgeAlpha = Math.min(0.92, features.timeWarpStrength * 2);
    cmds.push({
      type: 'rect',
      x: L.plotRight - bw - 10,
      y: badgeY,
      w: bw,
      h: 20,
      fill: theme.surface,
      stroke: theme.quantumMedian,
      lineWidth: 1,
      radius: 4,
      alpha: badgeAlpha,
    });
    cmds.push({
      type: 'text',
      x: L.plotRight - bw * 0.5 - 10,
      y: badgeY + 10,
      text: warpLabel,
      color: theme.quantumMedian,
      font: FONT_SANS_10,
      align: 'center',
      baseline: 'middle',
      alpha: badgeAlpha,
    });
  }

  return cmds;
}

function formatTimeLabel(timeMs: number, tf: string, isUtc = true): string {
  const d = new Date(timeMs);
  const hh = String(isUtc ? d.getUTCHours() : d.getHours()).padStart(2, '0');
  const mm = String(isUtc ? d.getUTCMinutes() : d.getMinutes()).padStart(2, '0');
  if (tf === '1d' || tf === '4h') {
    const mon = MONTHS[isUtc ? d.getUTCMonth() : d.getMonth()] ?? 'Jan';
    const day = String(isUtc ? d.getUTCDate() : d.getDate()).padStart(2, '0');
    return `${mon} ${day}`;
  }
  return `${hh}:${mm}`;
}

function formatDayLabel(timeMs: number, isUtc = true): string {
  const d = new Date(timeMs);
  const mon = MONTHS[isUtc ? d.getUTCMonth() : d.getMonth()] ?? 'Jan';
  const day = String(isUtc ? d.getUTCDate() : d.getDate()).padStart(2, '0');
  return `${mon} ${day}`;
}

function formatCountdown(ms: number): string {
  const totalSec = Math.max(0, Math.ceil(ms / 1000));
  const hrs = Math.floor(totalSec / 3600);
  const mins = Math.floor((totalSec % 3600) / 60);
  const secs = totalSec % 60;
  if (hrs > 0) {
    return `${String(hrs).padStart(2, '0')}:${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
  }
  return `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
}

function formatDurationShort(ms: number): string {
  const mins = Math.round(ms / 60_000);
  if (mins < 60) return `${mins}m`;
  const hrs = Math.round(mins / 60);
  if (hrs < 24) return `${hrs}h`;
  return `${Math.round(hrs / 24)}d`;
}
