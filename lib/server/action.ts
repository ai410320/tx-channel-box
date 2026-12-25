import { analyzeFrame, decideAction, type MarketAction } from "../action";
import { isFallbackNotice } from "../fallback";
import { loadMarket } from "./market";
import { loadPositioning } from "./positioning";
import type { MarketSession } from "../types";

const actionCache = new Map<string, { at: number; action: MarketAction }>();

function pause(): Promise<void> {
  return new Promise((resolve) => setImmediate(resolve));
}

export async function loadAction(session: MarketSession): Promise<MarketAction> {
  const showGaps = session !== "full";
  const [fast, hourly, daily] = await Promise.all([
    loadMarket(session, "5m"),
    loadMarket(session, "60m"),
    loadMarket(session, "1d"),
  ]);
  const cacheKey = `${session}|${fast.bars.at(-1)?.time ?? 0}|${hourly.bars.at(-1)?.time ?? 0}|${daily.bars.at(-1)?.time ?? 0}|${fast.warnings[0] ?? ""}`;
  const cached = actionCache.get(cacheKey);
  if (cached && Date.now() - cached.at < 20000) return cached.action;
  let settlementWeek = false;
  let optionsBias: number | null = null;
  let positioningWarning: string | null = null;
  try {
    const positioning = await loadPositioning();
    settlementWeek = positioning.signals.some((signal) => signal.id === "settlement" && signal.light === "amber");
    optionsBias = positioning.latest.bias;
    if (positioning.stale) positioningWarning = positioning.warnings[0] ?? `籌碼資料是 ${positioning.asOf} 的存檔。`;
  } catch {
    positioningWarning = "籌碼資料讀不到，部位建議沒有套用結算週與選擇權偏多。";
  }
  const priceWarning = [...fast.warnings, ...hourly.warnings, ...daily.warnings].find((item) => isFallbackNotice(item)) ?? null;
  const warning = [priceWarning, positioningWarning].filter(Boolean).join(" ") || null;
  await pause();
  const dailyFrame = analyzeFrame(daily.bars, "1d", daily.live, showGaps);
  await pause();
  const hourlyFrame = analyzeFrame(hourly.bars, "60m", hourly.live, showGaps);
  await pause();
  const action = decideAction({
    daily: dailyFrame,
    hourly: hourlyFrame,
    fast: { bars: fast.bars, analysis: hourlyFrame.analysis },
    settlementWeek,
    optionsBias,
    staleWarning: warning,
    session: session === "day" ? "day" : "full",
  });
  actionCache.set(cacheKey, { at: Date.now(), action });
  return action;
}
