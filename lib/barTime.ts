import { addDays, taipeiParts, taipeiUnix } from "./time";
import type { Bar, Timeframe } from "./types";

/** Chart and labels use the bar close. `bar.time` stays the bar open for action and backtests. */
export function barCloseUnix(bar: Bar, timeframe: Timeframe): number {
  if (timeframe === "1d") return taipeiUnix(bar.tradeDate, "134500");
  const span = timeframe === "5m" ? 5 * 60 : 60 * 60;
  return Math.min(bar.time + span, sessionCloseUnix(bar));
}

/** Time plotted on the chart. Daily bars sit on the trade date so full and day line up. */
export function chartTimeUnix(bar: Bar, timeframe: Timeframe): number {
  return timeframe === "1d" ? barCloseUnix(bar, timeframe) : bar.time;
}

export function formatBarLabel(bar: Bar, timeframe: Timeframe): string {
  if (timeframe === "1d") return `${bar.tradeDate} 13:45 收盤`;
  return `收盤 ${taipeiClock(barCloseUnix(bar, timeframe))}（開盤 ${taipeiClock(bar.time)}）`;
}

function taipeiClock(unixSec: number): string {
  const parts = taipeiParts(new Date(unixSec * 1000));
  return `${parts.ymd.slice(5).replace("-", "/")} ${String(parts.hour).padStart(2, "0")}:${String(parts.minute).padStart(2, "0")}`;
}

export function formatBarCrosshair(bar: Bar, timeframe: Timeframe, ohlc: { open: number; high: number; low: number; close: number }): string {
  return `${formatBarLabel(bar, timeframe)}　開 ${ohlc.open}　高 ${ohlc.high}　低 ${ohlc.low}　收 ${ohlc.close}`;
}

/** Axis tick in Taipei time. `seriesTime` is the chart timestamp, which is the open for 5m and 60m. */
export function formatAxisTick(seriesTime: number, tickMarkType: number, timeframe: Timeframe, bar: Bar | undefined): string {
  const stamp = bar ? (timeframe === "1d" ? barCloseUnix(bar, "1d") : barCloseUnix(bar, timeframe)) : seriesTime;
  const parts = taipeiParts(new Date(stamp * 1000));
  if (tickMarkType === 0) return parts.ymd.slice(0, 4);
  if (tickMarkType === 1) return `${parts.ymd.slice(0, 7)}`;
  if (tickMarkType === 2 || timeframe === "1d") return parts.ymd;
  return `${String(parts.hour).padStart(2, "0")}:${String(parts.minute).padStart(2, "0")}`;
}

/**
 * A print exactly at the session close belongs to the last bar.
 * Day close is 13:45; night close is 05:00.
 */
export function foldSessionCloseBars(bars: Bar[], timeframe: Timeframe): Bar[] {
  if (timeframe === "1d" || bars.length < 2) return bars;
  const out: Bar[] = [];
  for (const bar of bars) {
    const prev = out.at(-1);
    if (prev && isClosePrint(bar) && prev.tradeDate === bar.tradeDate && prev.session === bar.session) {
      out[out.length - 1] = {
        ...prev,
        high: Math.max(prev.high, bar.high),
        low: Math.min(prev.low, bar.low),
        close: bar.close,
        volume: prev.volume + bar.volume,
      };
      continue;
    }
    out.push(bar);
  }
  return out;
}

function sessionCloseUnix(bar: Bar): number {
  if (bar.session === "day") return taipeiUnix(bar.tradeDate, "134500");
  const parts = taipeiParts(new Date(bar.time * 1000));
  const endYmd = parts.hour >= 15 ? addDays(parts.ymd, 1) : parts.ymd;
  return taipeiUnix(endYmd, "050000");
}

function isClosePrint(bar: Bar): boolean {
  const parts = taipeiParts(new Date(bar.time * 1000));
  const hm = parts.hour * 100 + parts.minute;
  if (bar.session === "day") return hm === 1345;
  return hm === 500;
}
