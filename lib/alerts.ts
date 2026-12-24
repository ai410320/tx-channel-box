import { channelBounds } from "./analysis";
import type { AnalysisResult, Bar, ChannelLine, Timeframe } from "./types";

export type ContractKind = "large" | "small" | "micro";

export interface HeldLong {
  entry: number;
  kind: ContractKind;
  lots: number;
  sawProfit: boolean;
}

export interface AlertItem {
  id: string;
  level: "warn" | "stop" | "info";
  text: string;
}

export const CONTRACT_POINT: Record<ContractKind, number> = {
  large: 200,
  small: 50,
  micro: 10,
};

export const CONTRACT_LABEL: Record<ContractKind, string> = {
  large: "大台",
  small: "小台",
  micro: "微台",
};

const TF_LABEL: Record<Timeframe, string> = { "5m": "5分", "60m": "60分", "1d": "日K" };

function downChannel(analysis: AnalysisResult): ChannelLine | null {
  const preferred = analysis.channels.find((channel) => channel.direction === "down");
  if (preferred) return preferred;
  if (analysis.state.label === "趨勢向下") return analysis.channels[0] ?? null;
  return null;
}

function nearZone(timeframe: Timeframe, atr: number, width: number): number {
  if (timeframe === "60m") return Math.max(width * 0.2, 1);
  return Math.max(atr * 0.35, 1);
}

function near(price: number, level: number, zone: number): boolean {
  return Math.abs(price - level) <= zone;
}

export function unrealizedNtd(held: HeldLong, price: number): number {
  return (price - held.entry) * CONTRACT_POINT[held.kind] * held.lots;
}

export function markProfit(held: HeldLong, bars: Bar[], analysis: AnalysisResult, timeframe: Timeframe): HeldLong {
  if (held.sawProfit || timeframe === "5m") return held;
  const channel = downChannel(analysis);
  if (!channel || !bars.length) return held;
  const last = bars.length - 1;
  const { lower, upper } = channelBounds(channel, last);
  const mid = (lower + upper) / 2;
  const zone = nearZone(timeframe, analysis.atr, upper - lower);
  const reached = bars.some((bar) => bar.high >= mid && bar.high > held.entry);
  if (reached || bars[last].close >= mid + zone) return { ...held, sawProfit: true };
  return held;
}

export function buildAlerts(
  books: Partial<Record<Timeframe, { bars: Bar[] }>>,
  analyses: Partial<Record<Timeframe, AnalysisResult>>,
  held: HeldLong | null,
): AlertItem[] {
  const alerts: AlertItem[] = [];
  for (const timeframe of ["60m", "1d"] as Timeframe[]) {
    const analysis = analyses[timeframe];
    const bars = books[timeframe]?.bars;
    if (!analysis || !bars?.length) continue;
    const label = TF_LABEL[timeframe];
    if (analysis.state.label === "趨勢向下") {
      alerts.push({
        id: `${timeframe}-down`,
        level: "warn",
        text: `注意：目前在下降軌道（${label}）`,
      });
    }
    const channel = downChannel(analysis);
    if (!channel || channel.direction !== "down") continue;
    const last = bars.length - 1;
    const bar = bars[last];
    const { lower, upper } = channelBounds(channel, last);
    const mid = (lower + upper) / 2;
    const zone = nearZone(timeframe, analysis.atr || 1, upper - lower);
    const nearLower = near(bar.close, lower, zone) || near(bar.low, lower, zone);
    if (nearLower && bar.close >= lower - zone) {
      alerts.push({
        id: `${timeframe}-lower`,
        level: "info",
        text: `${label}接近下軌，可留意做多（目標中線 ${mid.toFixed(0)}）`,
      });
    }
    if (!held) continue;
    if (near(bar.close, mid, zone) || near(bar.high, mid, zone)) {
      alerts.push({
        id: `${timeframe}-mid`,
        level: "info",
        text: `${label}停利：接近下降軌道中線`,
      });
    }
    if (near(bar.close, upper, zone) || near(bar.high, upper, zone)) {
      alerts.push({
        id: `${timeframe}-upper`,
        level: "info",
        text: `${label}停利：接近壓力`,
      });
    }
    if (held.sawProfit && bar.close < mid) {
      alerts.push({
        id: `${timeframe}-giveback`,
        level: "warn",
        text: `${label}獲利回吐警示`,
      });
    }
    const stop = lower - 0.5 * (analysis.atr || 1);
    if (bar.close < stop) {
      alerts.push({
        id: `${timeframe}-stop`,
        level: "stop",
        text: `${label}停損：收盤 ${bar.close.toFixed(0)} 已低於停損 ${stop.toFixed(0)}`,
      });
    }
  }
  return alerts;
}
