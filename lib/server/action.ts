import { analyzeFrame, completedBars, decideAction, type MarketAction } from "../action";
import { chipFromHistory } from "../chipFilter";
import { isFallbackNotice } from "../fallback";
import { barsBehindCompletedSession, behindSnapshotWarning, completedSessionLabel } from "../sessionFreshness";
import { isTradingHours, taipeiParts } from "../time";
import { loadMarket } from "./market";
import { loadPositioning } from "./positioning";
import { loadSnapshot } from "./snapshot";
import type { Bar, MarketSession } from "../types";

const actionCache = new Map<string, { at: number; action: MarketAction }>();
const frameCache = new Map<string, { daily: ReturnType<typeof analyzeFrame>; hourly: ReturnType<typeof analyzeFrame> }>();
const actionInflight = new Map<string, Promise<MarketAction>>();

function pause(): Promise<void> {
  return new Promise((resolve) => setImmediate(resolve));
}

/** Live 5-minute bars are current when the newest bucket started within 20 minutes. */
function barsAreCurrent(last: Bar | undefined, nowSec: number): boolean {
  if (!last) return false;
  if (!isTradingHours(new Date(nowSec * 1000))) return true;
  const age = nowSec - last.time;
  return age >= 0 && age <= 20 * 60;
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
  const [fast, hourly, daily] = await Promise.all([
    loadMarket(session, "5m"),
    loadMarket(session, "60m"),
    loadMarket(session, "1d"),
  ]);
  const nowSec = Math.floor(Date.now() / 1000);
  const dailyBars = completedBars(daily.bars, "1d", nowSec);
  const hourlyBars = completedBars(hourly.bars, "60m", nowSec);
  const fastBars = completedBars(fast.bars, "5m", nowSec);
  const liveBar = fast.bars.at(-1) ?? hourly.bars.at(-1) ?? null;
  const liveLast = liveBar?.close ?? null;
  const liveLow = liveBar && fastBars.at(-1)?.time !== liveBar.time ? liveBar.low : null;
  const cacheKey = `${session}|${fastBars.at(-1)?.time ?? 0}|${hourlyBars.at(-1)?.time ?? 0}|${dailyBars.at(-1)?.time ?? 0}|${liveLast ?? ""}|${liveLow ?? ""}|${fast.warnings[0] ?? ""}`;
  let settlementWeek = false;
  let optionsBias: number | null = null;
  let positioningWarning: string | null = null;
  // Chip date follows the bars actually served. Snapshot bars keep their own latest trade date.
  const snapshotDate = loadSnapshot()?.savedThrough;
  const tradeDate = fast.bars.at(-1)?.tradeDate
    ?? hourly.bars.at(-1)?.tradeDate
    ?? daily.bars.at(-1)?.tradeDate
    ?? snapshotDate
    ?? taipeiParts().ymd;
  let chip = chipFromHistory([], tradeDate);
  try {
    const positioning = await loadPositioning(0);
    settlementWeek = positioning.signals.some((signal) => signal.id === "settlement" && signal.light === "amber");
    optionsBias = positioning.latest.bias;
    chip = chipFromHistory(positioning.history, tradeDate);
    if (positioning.stale) positioningWarning = positioning.warnings[0] ?? `籌碼資料是 ${positioning.asOf} 的存檔。`;
  } catch {
    positioningWarning = "籌碼資料讀不到，部位建議沒有套用結算週與選擇權偏多。";
  }
  const cacheChip = `${chip.date ?? ""}|${chip.foreignFuturesChg ?? ""}|${chip.mtxRetailNet ?? ""}|${chip.available ? 1 : 0}`;
  const cachedWithChip = actionCache.get(`${cacheKey}|${cacheChip}`);
  if (cachedWithChip && Date.now() - cachedWithChip.at < 20000) return cachedWithChip.action;
  const servedBars = fast.bars.length ? fast.bars : hourly.bars;
  const behind = barsBehindCompletedSession(servedBars, session, new Date(nowSec * 1000));
  const lastLabel = fast.bars.at(-1)?.tradeDate ?? hourly.bars.at(-1)?.tradeDate ?? snapshotDate ?? "";
  const behindWarning = behind
    ? behindSnapshotWarning(lastLabel, completedSessionLabel(session, new Date(nowSec * 1000)))
    : null;
  const priceWarning = behindWarning
    ?? [...fast.warnings, ...hourly.warnings, ...daily.warnings].find((item) => isFallbackNotice(item))
    ?? null;
  const warning = [priceWarning, positioningWarning].filter(Boolean).join(" ") || null;
  const priceStale = behind || !barsAreCurrent(fast.bars.at(-1) ?? hourly.bars.at(-1), nowSec);
  const frameKey = `${session}|${dailyBars.at(-1)?.time ?? 0}|${hourlyBars.at(-1)?.time ?? 0}|${fastBars.at(-1)?.time ?? 0}`;
  const cachedFrames = frameCache.get(frameKey);
  await pause();
  const dailyFrame = cachedFrames?.daily ?? analyzeFrame(dailyBars, "1d", false, showGaps);
  await pause();
  const hourlyFrame = cachedFrames?.hourly ?? analyzeFrame(hourlyBars, "60m", false, showGaps);
  if (!cachedFrames) frameCache.set(frameKey, { daily: dailyFrame, hourly: hourlyFrame });
  await pause();
  const action = decideAction({
    daily: dailyFrame,
    hourly: hourlyFrame,
    fast: { bars: fastBars, analysis: hourlyFrame.analysis },
    settlementWeek,
    optionsBias,
    staleWarning: warning,
    stale: priceStale || Boolean(positioningWarning),
    session: session === "day" ? "day" : "full",
    now: nowSec,
    liveLast,
    liveLow,
    chip,
  });
  actionCache.set(`${cacheKey}|${cacheChip}`, { at: Date.now(), action });
  return action;
}
