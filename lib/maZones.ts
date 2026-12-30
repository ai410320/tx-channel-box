import { taipeiUnix } from "./time";
import type { Bar } from "./types";

export interface DeductZone {
  length: 20 | 60;
  /** Inclusive indexes on the closed daily bars. */
  from: number;
  to: number;
  nextFrom: number;
  nextTo: number;
  low: number;
  high: number;
  close: number;
  label: string;
}

export function formatPoints(value: number): string {
  return Math.round(value).toLocaleString("en-US");
}

/** Closed daily bars only. A daily bar is unfinished until 13:45 Taipei. */
export function closedDailyBars(bars: Bar[], nowSec: number): Bar[] {
  return bars.filter((bar) => taipeiUnix(bar.tradeDate, "134500") <= nowSec);
}

export function movingAverage(bars: Bar[], length: number): Array<number | null> {
  const out: Array<number | null> = [];
  let sum = 0;
  for (let i = 0; i < bars.length; i++) {
    sum += bars[i].close;
    if (i >= length) sum -= bars[i - length].close;
    out.push(i >= length - 1 ? sum / length : null);
  }
  return out;
}

/**
 * Bars that leave the average over the coming window.
 * MA60 looks 20 sessions ahead: [t-59 .. t-40]. MA20 looks 10 sessions ahead: [t-19 .. t-10].
 * The next five bars, which the action rule uses, are the left edge of that window.
 */
export function deductZone(bars: Bar[], length: 20 | 60): DeductZone | null {
  const t = bars.length - 1;
  const horizon = length === 60 ? 20 : 10;
  const from = t - length + 1;
  const to = t - length + horizon;
  if (from < 0 || to > t || to < from) return null;
  const slice = bars.slice(from, to + 1);
  const closes = slice.map((bar) => bar.close);
  const low = Math.min(...closes);
  const high = Math.max(...closes);
  const close = bars[t].close;
  const nextFrom = from;
  const nextTo = from + 4;
  return {
    length,
    from,
    to,
    nextFrom,
    nextTo,
    low,
    high,
    close,
    label: zoneLabel(length, low, high, close, closes),
  };
}

function zoneLabel(length: 20 | 60, low: number, high: number, close: number, closes: number[]): string {
  const range = `${formatPoints(low)}–${formatPoints(high)}`;
  if (length === 60) {
    const drift = close < low ? "均線將持續下彎" : close > high ? "均線將持續上彎" : "均線方向要看扣抵值";
    return `60日扣抵區（未來20天） ${range}｜現價 ${formatPoints(close)} → ${drift}`;
  }
  const above = closes.filter((value) => value > close).length;
  const below = closes.filter((value) => value < close).length;
  const side = above > below ? "多數高於現價" : below > above ? "多數低於現價" : "高低於現價的根數相同";
  return `20日扣抵區（未來10天） ${range}｜${side} ${formatPoints(close)}`;
}

/** Close must rise above this so at least four of the next five deducts sit below it. */
export function maDeductNeedClose(bars: Bar[], length: number): number | null {
  const t = bars.length - 1;
  if (t < 0 || bars.length < length) return null;
  const deducts: number[] = [];
  for (let step = 1; step <= 5; step++) {
    const index = t - length + step;
    if (index < 0 || index > t) return null;
    deducts.push(bars[index].close);
  }
  const sorted = [...deducts].sort((a, b) => a - b);
  return sorted[3];
}

export interface NextDeduct {
  length: 20 | 60;
  index: number;
  close: number;
  ma: number;
}

/** Tomorrow the average drops close[t-N+1]: MA20 uses t-19, MA60 uses t-59. */
export function nextDeduct(bars: Bar[], length: 20 | 60): NextDeduct | null {
  if (bars.length < length) return null;
  const ma = movingAverage(bars, length).at(-1);
  const index = bars.length - length;
  if (ma == null || index < 0) return null;
  return { length, index, close: bars[index].close, ma };
}

/** MA60 after 20 flat closes at the current close, dropping the next 20 deduct closes. */
export function projectedMa60(bars: Bar[]): number | null {
  const zone = deductZone(bars, 60);
  const ma = movingAverage(bars, 60).at(-1);
  if (!zone || ma == null) return null;
  const sum = bars.slice(zone.from, zone.to + 1).reduce((total, bar) => total + bar.close, 0);
  return ma + (20 * zone.close - sum) / 60;
}

export function maLegend(bars: Bar[]): string | null {
  const ma20 = nextDeduct(bars, 20);
  const ma60 = nextDeduct(bars, 60);
  if (!ma20 || !ma60) return null;
  return `MA20 ${formatPoints(ma20.ma)}｜明日扣抵 ${formatPoints(ma20.close)}；MA60 ${formatPoints(ma60.ma)}｜明日扣抵 ${formatPoints(ma60.close)}`;
}

export function downRegimeReleaseClose(upperRail: number, atr: number, breakM: number): number {
  return upperRail + breakM * atr;
}

export function deductBlockNote(needClose: number | null, releaseClose: number | null): string | null {
  if (needClose == null) return null;
  const head = `60日扣抵需站上約 ${formatPoints(needClose)} 才翻多`;
  if (releaseClose == null) return `${head}。`;
  return `${head}；或日K收盤站上下降軌道上緣+0.5ATR（約 ${formatPoints(releaseClose)}）解除下降軌道`;
}
