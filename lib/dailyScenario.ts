import { channelBounds } from "./analysis";
import { DEFAULT_PARAMS } from "./defaults";
import { formatPoints } from "./maZones";
import type { AnalysisResult, Bar } from "./types";

export type ScenarioKey = "偏多" | "盤整" | "偏空";

export interface ScenarioLevel {
  name: string;
  price: number;
}

export interface DailyScenario {
  key: ScenarioKey;
  active: boolean;
  text: string;
  levels: ScenarioLevel[];
}

export interface DailyScenarioView {
  close: number;
  railRelease: number | null;
  swingHigh: number | null;
  swingLow: number | null;
  current: ScenarioKey | null;
  rows: DailyScenario[];
}

const WINDOW = 15;

/** Recent swing high/low from confirmed daily pivots in the last 15 closed bars. */
export function recentDailySwings(bars: Bar[], analysis: AnalysisResult): { high: number | null; low: number | null } {
  const t = bars.length - 1;
  if (t < 0) return { high: null, low: null };
  const from = Math.max(0, t - (WINDOW - 1));
  const pivots = analysis.swings.filter((swing) => !swing.excluded && swing.confirmIndex <= t && swing.index >= from && swing.index <= t);
  const highPivot = [...pivots].reverse().find((swing) => swing.kind === "high");
  const high = highPivot?.wickPrice ?? highPivot?.price ?? null;
  const lowPivot = [...pivots].reverse().find((swing) => swing.kind === "low" && (highPivot == null || swing.index >= highPivot.index));
  if (lowPivot) return { high, low: lowPivot.wickPrice ?? lowPivot.price };
  // The pullback low after the latest swing high may not have reversed by k×ATR yet.
  const start = highPivot?.index ?? from;
  let low = Infinity;
  for (let i = start; i <= t; i++) low = Math.min(low, bars[i].low);
  return { high, low: Number.isFinite(low) ? low : null };
}

export function downRailRelease(bars: Bar[], analysis: AnalysisResult, breakM = DEFAULT_PARAMS.breakM): number | null {
  const t = bars.length - 1;
  const channel = analysis.channels.find((item) => item.direction === "down") ?? null;
  if (!channel || t < 0) return null;
  return channelBounds(channel, t).upper + breakM * (analysis.atr || 0);
}

/** Signed points from the latest price to a trigger. Positive means the level is still above price. */
export function pointsFromPrice(level: number, price: number): number {
  return Math.round(level - price);
}

export function formatPointGap(level: number, price: number): string {
  const gap = pointsFromPrice(level, price);
  const sign = gap > 0 ? "+" : "";
  return `${sign}${gap.toLocaleString("en-US")} 點`;
}

export function dailyScenarioView(bars: Bar[], analysis: AnalysisResult | null, breakM = DEFAULT_PARAMS.breakM): DailyScenarioView | null {
  const close = bars.at(-1)?.close;
  if (close == null || !analysis) return null;
  const railRelease = downRailRelease(bars, analysis, breakM);
  const swings = recentDailySwings(bars, analysis);
  let current: ScenarioKey | null = null;
  if (swings.low != null && close < swings.low) current = "偏空";
  else if (railRelease != null && swings.high != null && close > railRelease && close > swings.high) current = "偏多";
  else if (swings.low != null && swings.high != null && close >= swings.low && close <= swings.high) current = "盤整";
  const railText = railRelease == null ? "下降軌道上緣暫不可用" : `下降軌道上緣+0.5ATR（約 ${formatPoints(railRelease)}）`;
  const highText = swings.high == null ? "近期波段高暫不可用" : `近期波段高（約 ${formatPoints(swings.high)}）`;
  const lowText = swings.low == null ? "近期波段低暫不可用" : `近期波段低（約 ${formatPoints(swings.low)}）`;
  const bullLevels: ScenarioLevel[] = [];
  if (railRelease != null) bullLevels.push({ name: "軌道解除", price: railRelease });
  if (swings.high != null) bullLevels.push({ name: "波段高", price: swings.high });
  const rangeLevels: ScenarioLevel[] = [];
  if (swings.low != null) rangeLevels.push({ name: "波段低", price: swings.low });
  if (swings.high != null) rangeLevels.push({ name: "波段高", price: swings.high });
  const bearLevels: ScenarioLevel[] = swings.low == null ? [] : [{ name: "波段低", price: swings.low }];
  return {
    close,
    railRelease,
    swingHigh: swings.high,
    swingLow: swings.low,
    current,
    rows: [
      { key: "偏多", active: current === "偏多", text: `日K收盤站上${railText}，再站上${highText}`, levels: bullLevels },
      { key: "盤整", active: current === "盤整", text: `收盤在${lowText}與${highText}之間`, levels: rangeLevels },
      { key: "偏空", active: current === "偏空", text: `日K收盤跌破${lowText}`, levels: bearLevels },
    ],
  };
}
