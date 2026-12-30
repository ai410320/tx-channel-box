import { channelBounds } from "./analysis";
import { DEFAULT_PARAMS } from "./defaults";
import type { AnalysisResult, Bar, ChannelLine } from "./types";

export type PrimaryDownState = "none" | "down" | "released" | "break-down";

export interface PrimaryDownRegime {
  channel: ChannelLine | null;
  upper: number | null;
  lower: number | null;
  releaseClose: number | null;
  breakClose: number | null;
  state: PrimaryDownState;
}

/** Chart channels are score-ordered. The primary down rail is the first down channel in that list. */
export function primaryDownChannel(channels: ChannelLine[]): ChannelLine | null {
  return channels.find((channel) => channel.direction === "down") ?? null;
}

/**
 * Daily regime from the chart's primary down rail.
 * Close above the upper rail + breakM×ATR releases the down regime.
 * Close below the lower rail − breakM×ATR is a break-down.
 */
export function dailyPrimaryRegime(
  bars: Bar[],
  analysis: AnalysisResult,
  breakM = DEFAULT_PARAMS.breakM,
): PrimaryDownRegime {
  const channel = primaryDownChannel(analysis.channels);
  const close = bars.at(-1)?.close;
  const t = bars.length - 1;
  if (!channel || close == null || t < 0) {
    return { channel: null, upper: null, lower: null, releaseClose: null, breakClose: null, state: "none" };
  }
  const bounds = channelBounds(channel, t);
  const band = breakM * (analysis.atr || 0);
  const releaseClose = bounds.upper + band;
  const breakClose = bounds.lower - band;
  let state: PrimaryDownState = "down";
  if (close < breakClose) state = "break-down";
  else if (close > releaseClose) state = "released";
  return { channel, upper: bounds.upper, lower: bounds.lower, releaseClose, breakClose, state };
}

/** Action analysis keeps extra channels for 60m-style references. Regime uses the chart's default channel set. */
export function chartRegimeAnalysis(analysis: AnalysisResult, channelCount = DEFAULT_PARAMS.channelCount): AnalysisResult {
  if (analysis.channels.length <= channelCount) return analysis;
  return { ...analysis, channels: analysis.channels.slice(0, channelCount) };
}
