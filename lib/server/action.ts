import { analyzeFrame, decideAction, type MarketAction } from "../action";
import { isFallbackNotice } from "../fallback";
import { loadMarket } from "./market";
import { loadPositioning } from "./positioning";
import type { MarketSession } from "../types";

export async function loadAction(session: MarketSession): Promise<MarketAction> {
  const showGaps = session !== "full";
  const [fast, hourly, daily] = await Promise.all([
    loadMarket(session, "5m"),
    loadMarket(session, "60m"),
    loadMarket(session, "1d"),
  ]);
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
  return decideAction({
    daily: analyzeFrame(daily.bars, "1d", daily.live, showGaps),
    hourly: analyzeFrame(hourly.bars, "60m", hourly.live, showGaps),
    fast: analyzeFrame(fast.bars, "5m", fast.live, showGaps),
    settlementWeek,
    optionsBias,
    staleWarning: warning,
    session: session === "day" ? "day" : "full",
  });
}
