import { addDays, isTradingDay, nextTradingDay, previousTradingDay, taipeiParts, taipeiUnix } from "./time";
import type { Bar, MarketSession } from "./types";

/** Day session ends 13:45. Night session ends 05:00 the next morning. */
export function barSessionEndUnix(bar: Bar): number {
  if (bar.session === "day") return taipeiUnix(bar.tradeDate, "134500");
  const parts = taipeiParts(new Date(bar.time * 1000));
  const endYmd = parts.hour >= 15 ? addDays(parts.ymd, 1) : parts.ymd;
  return taipeiUnix(endYmd, "050000");
}

function lastDayClose(now: Date): { end: number; tradeDate: string } {
  const parts = taipeiParts(now);
  const hm = parts.hour * 100 + parts.minute;
  const tradeDate = isTradingDay(parts.ymd) && hm >= 1345 ? parts.ymd : previousTradingDay(parts.ymd);
  return { end: taipeiUnix(tradeDate, "134500"), tradeDate };
}

function lastNightClose(now: Date): { end: number; tradeDate: string } {
  const parts = taipeiParts(now);
  const hm = parts.hour * 100 + parts.minute;
  let morning = hm >= 500 ? parts.ymd : addDays(parts.ymd, -1);
  for (let i = 0; i < 10; i++) {
    const evening = addDays(morning, -1);
    if (isTradingDay(evening)) {
      return { end: taipeiUnix(morning, "050000"), tradeDate: nextTradingDay(evening) };
    }
    morning = addDays(morning, -1);
  }
  return { end: taipeiUnix(morning, "050000"), tradeDate: nextTradingDay(addDays(morning, -1)) };
}

/** Close time of the latest session that has already finished for this chart. */
export function lastCompletedSessionEnd(session: MarketSession, now = new Date()): number {
  const day = lastDayClose(now);
  if (session === "day") return day.end;
  const night = lastNightClose(now);
  return Math.max(day.end, night.end);
}

/** True when the newest bar ended before the latest completed session. */
export function barsBehindCompletedSession(bars: Bar[], session: MarketSession, now = new Date()): boolean {
  const last = bars.at(-1);
  if (!last) return true;
  return barSessionEndUnix(last) < lastCompletedSessionEnd(session, now);
}

export function behindSnapshotWarning(lastBarLabel: string, completedLabel: string): string {
  return `存檔最後一根是 ${lastBarLabel}，已落後最近一個已收完的時段（${completedLabel}），這筆判斷不是最新行情。`;
}

export function completedSessionLabel(session: MarketSession, now = new Date()): string {
  const end = lastCompletedSessionEnd(session, now);
  const parts = taipeiParts(new Date(end * 1000));
  return `${parts.ymd} ${String(parts.hour).padStart(2, "0")}:${String(parts.minute).padStart(2, "0")}`;
}
