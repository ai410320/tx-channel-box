import { analyzeFrame, completedBars, decideAction, type MarketAction } from "../action";
import { isFallbackNotice } from "../fallback";
import { loadMarket } from "./market";
import { loadPositioning } from "./positioning";
import type { MarketSession } from "../types";

const actionCache = new Map<string, { at: number; action: MarketAction }>();
const frameCache = new Map<string, { daily: ReturnType<typeof analyzeFrame>; hourly: ReturnType<typeof analyzeFrame> }>();
const actionInflight = new Map<string, Promise<MarketAction>>();

function pause(): Promise<void> {
  return new Promise((resolve) => setImmediate(resolve));
}

export async function loadAction(session: MarketSession): Promise<MarketAction> {
  const pending = actionInflight.get(session);
  if (pending) return pending;
  const work = computeAction(session).finally(() => {
    actionInflight.delete(session);
  });
  actionInflight.set(session, work);
  return work;
}

async function computeAction(session: MarketSession): Promise<MarketAction> {
  const showGaps = session !== "full";
  const started = Date.now();
  const [fast, hourly, daily] = await Promise.all([
    loadMarket(session, "5m"),
    loadMarket(session, "60m"),
    loadMarket(session, "1d"),
  ]);
  const marketsAt = Date.now();
  const nowSec = Math.floor(Date.now() / 1000);
  const dailyBars = completedBars(daily.bars, "1d", nowSec);
  const hourlyBars = completedBars(hourly.bars, "60m", nowSec);
  const fastBars = completedBars(fast.bars, "5m", nowSec);
  const liveBar = fast.bars.at(-1) ?? hourly.bars.at(-1) ?? null;
  const liveLast = liveBar?.close ?? null;
  const liveLow = liveBar && fastBars.at(-1)?.time !== liveBar.time ? liveBar.low : null;
  const cacheKey = `${session}|${fastBars.at(-1)?.time ?? 0}|${hourlyBars.at(-1)?.time ?? 0}|${dailyBars.at(-1)?.time ?? 0}|${liveLast ?? ""}|${liveLow ?? ""}|${fast.warnings[0] ?? ""}`;
  const cached = actionCache.get(cacheKey);
  if (cached && Date.now() - cached.at < 20000) {
    console.log(`action ${session} cache hit market ${marketsAt - started}ms`);
    return cached.action;
  }
  let settlementWeek = false;
  let optionsBias: number | null = null;
  let positioningWarning: string | null = null;
  try {
    const positioning = await loadPositioning(0);
    settlementWeek = positioning.signals.some((signal) => signal.id === "settlement" && signal.light === "amber");
    optionsBias = positioning.latest.bias;
    if (positioning.stale) positioningWarning = positioning.warnings[0] ?? `籌碼資料是 ${positioning.asOf} 的存檔。`;
  } catch {
    positioningWarning = "籌碼資料讀不到，部位建議沒有套用結算週與選擇權偏多。";
  }
  const positioningAt = Date.now();
  const priceWarning = [...fast.warnings, ...hourly.warnings, ...daily.warnings].find((item) => isFallbackNotice(item)) ?? null;
  const warning = [priceWarning, positioningWarning].filter(Boolean).join(" ") || null;
  const frameKey = `${session}|${dailyBars.at(-1)?.time ?? 0}|${hourlyBars.at(-1)?.time ?? 0}|${fastBars.at(-1)?.time ?? 0}`;
  const cachedFrames = frameCache.get(frameKey);
  await pause();
  const analyzedAt = Date.now();
  const dailyFrame = cachedFrames?.daily ?? analyzeFrame(dailyBars, "1d", false, showGaps);
  await pause();
  const hourlyFrame = cachedFrames?.hourly ?? analyzeFrame(hourlyBars, "60m", false, showGaps);
  if (!cachedFrames) frameCache.set(frameKey, { daily: dailyFrame, hourly: hourlyFrame });
  console.log(`action ${session} analyze ${Date.now() - analyzedAt}ms cached ${cachedFrames ? "yes" : "no"}`);
  await pause();
  const action = decideAction({
    daily: dailyFrame,
    hourly: hourlyFrame,
    fast: { bars: fastBars, analysis: hourlyFrame.analysis },
    settlementWeek,
    optionsBias,
    staleWarning: warning,
    session: session === "day" ? "day" : "full",
    now: nowSec,
    liveLast,
    liveLow,
  });
  actionCache.set(cacheKey, { at: Date.now(), action });
  console.log(
    `action ${session} bars ${fastBars.length}/${hourlyBars.length}/${dailyBars.length} market ${marketsAt - started}ms positioning ${positioningAt - marketsAt}ms total ${Date.now() - started}ms`,
  );
  return action;
}
