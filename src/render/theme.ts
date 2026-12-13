import type { ChartTheme, ThemeInput } from '../core/types.ts';

/**
 * Obsidian (Dark) — Pure black & white monochrome chrome with refined
 * semantic green/red candlesticks for instant market legibility.
 */
export const DARK_THEME: ChartTheme = {
  mode: 'dark',
  bg: '#000000',
  surface: '#0a0a0a',
  futureShade: 'rgba(255, 255, 255, 0.02)',
  grid: 'rgba(255, 255, 255, 0.055)',
  axisText: '#8e8e98',
  axisBorder: 'rgba(255, 255, 255, 0.13)',
  crosshair: 'rgba(255, 255, 255, 0.38)',
  crosshairLabelBg: '#ffffff',
  crosshairLabelText: '#000000',
  liveTagText: '#ffffff',
  liveCountdownText: 'rgba(255, 255, 255, 0.85)',
  bullBody: '#16c784',
  bullWick: '#16c784',
  bearBody: '#ea3943',
  bearWick: '#ea3943',
  lineColor: '#ffffff',
  areaTop: 'rgba(255, 255, 255, 0.16)',
  areaBottom: 'rgba(255, 255, 255, 0.0)',
  volumeBull: 'rgba(22, 199, 132, 0.24)',
  volumeBear: 'rgba(234, 57, 67, 0.24)',
  emaColor: 'rgba(255, 255, 255, 0.5)',
  gapLine: 'rgba(255, 255, 255, 0.48)',
  gapBg: 'rgba(255, 255, 255, 0.05)',
  gapText: '#f4f4f5',
  quantumLow: 'rgba(255, 255, 255, 0.26)',
  quantumMid: 'rgba(255, 255, 255, 0.5)',
  quantumHigh: 'rgba(255, 255, 255, 0.86)',
  quantumMedian: '#ffffff',
  analogGhost: '#a1a1aa',
  queryBg: 'rgba(255, 255, 255, 0.07)',
  queryBorder: 'rgba(255, 255, 255, 0.48)',
  entropyOrder: '#16c784',
  entropyMid: '#71717a',
  entropyChaos: '#3f3f46',
  textPrimary: '#fafafa',
  textMuted: '#8e8e98',
};

/**
 * Alabaster (Light) — High-contrast pure white Swiss chrome with crisp green/red candles.
 */
export const LIGHT_THEME: ChartTheme = {
  mode: 'light',
  bg: '#ffffff',
  surface: '#f4f4f5',
  futureShade: 'rgba(9, 9, 11, 0.024)',
  grid: 'rgba(0, 0, 0, 0.065)',
  axisText: '#3f3f46',
  axisBorder: 'rgba(0, 0, 0, 0.16)',
  crosshair: 'rgba(0, 0, 0, 0.42)',
  crosshairLabelBg: '#09090b',
  crosshairLabelText: '#ffffff',
  liveTagText: '#ffffff',
  liveCountdownText: 'rgba(255, 255, 255, 0.88)',
  bullBody: '#0d9f6e',
  bullWick: '#0d9f6e',
  bearBody: '#dc2626',
  bearWick: '#dc2626',
  lineColor: '#09090b',
  areaTop: 'rgba(9, 9, 11, 0.14)',
  areaBottom: 'rgba(9, 9, 11, 0.0)',
  volumeBull: 'rgba(13, 159, 110, 0.28)',
  volumeBear: 'rgba(220, 38, 38, 0.28)',
  emaColor: 'rgba(9, 9, 11, 0.55)',
  gapLine: 'rgba(9, 9, 11, 0.52)',
  gapBg: 'rgba(9, 9, 11, 0.055)',
  gapText: '#09090b',
  quantumLow: 'rgba(9, 9, 11, 0.24)',
  quantumMid: 'rgba(9, 9, 11, 0.46)',
  quantumHigh: 'rgba(9, 9, 11, 0.78)',
  quantumMedian: '#09090b',
  analogGhost: '#52525b',
  queryBg: 'rgba(9, 9, 11, 0.07)',
  queryBorder: 'rgba(9, 9, 11, 0.5)',
  entropyOrder: '#0d9f6e',
  entropyMid: '#52525b',
  entropyChaos: '#a1a1aa',
  textPrimary: '#09090b',
  textMuted: '#52525b',
};

export function getTheme(input: ThemeInput = 'dark'): ChartTheme {
  if (typeof input === 'string') {
    return input === 'light' ? LIGHT_THEME : DARK_THEME;
  }
  const base = input.mode === 'light' ? LIGHT_THEME : DARK_THEME;
  return { ...base, ...input };
}
