import { addDays, nextTradingDay, sessionOfMinute, taipeiParts, taipeiUnix } from "./time";
import type { MinuteBar, SessionKind } from "./types";

export interface ChartHistory {
  t?: unknown;
  o?: unknown;
  h?: unknown;
  l?: unknown;
  c?: unknown;
  v?: unknown;
}

function numbers(value: unknown): number[] {
  return Array.isArray(value) ? value.map((item) => Number(item)) : [];
}

function clockOf(unixSec: number): { ymd: string; hhmm: string } {
  const parts = taipeiParts(new Date(unixSec * 1000));
  return {
    ymd: parts.ymd,
    hhmm: `${String(parts.hour).padStart(2, "0")}${String(parts.minute).padStart(2, "0")}`,
  };
}

/** Chart rows use the minute open. Night bars after midnight belong to the next trade date. */
export function minutesFromChartHistory(history: ChartHistory, contract: string): MinuteBar[] {
  const t = numbers(history.t);
  const o = numbers(history.o);
  const h = numbers(history.h);
  const l = numbers(history.l);
  const c = numbers(history.c);
  const v = numbers(history.v);
  const out: MinuteBar[] = [];
  for (let i = 0; i < t.length; i++) {
    const time = t[i];
    const open = o[i];
    const high = h[i];
    const low = l[i];
    const close = c[i];
    if (![time, open, high, low, close].every((n) => Number.isFinite(n) && n > 0)) continue;
    const { ymd, hhmm } = clockOf(time);
    const session = sessionOfMinute(`${hhmm}00`);
    if (!session) continue;
    const tradeDate = session === "day" ? ymd : nextTradingDay(Number(hhmm) >= 1500 ? ymd : addDays(ymd, -1));
    out.push({
      time: taipeiUnix(ymd, `${hhmm}00`),
      calendarDate: ymd,
      tradeDate,
      session,
      contract,
      open,
      high,
      low,
      close,
      volume: Number.isFinite(v[i]) && v[i] > 0 ? v[i] : 0,
    });
  }
  out.sort((a, b) => a.time - b.time);
  return out;
}

export function sessionMinutes(bars: MinuteBar[], session: SessionKind, tradeDate: string): MinuteBar[] {
  return bars.filter((bar) => bar.session === session && bar.tradeDate === tradeDate);
}

/** Snapshot listings stop at the saved day. Keep later trade dates so a failed listing cannot end the day session there. */
export function withRecentTradeDates(listed: string[], savedThrough: string, today: string, isOpen: (ymd: string) => boolean): string[] {
  const dates = new Set(listed);
  if (!savedThrough || !today || savedThrough >= today) return [...dates].sort();
  let cursor = addDays(savedThrough, 1);
  while (cursor <= today) {
    if (isOpen(cursor)) dates.add(cursor);
    cursor = addDays(cursor, 1);
  }
  return [...dates].sort();
}
