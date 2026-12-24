const TAIPEI = "Asia/Taipei";

export function taipeiParts(date = new Date()): {
  ymd: string;
  hour: number;
  minute: number;
  second: number;
  weekday: number;
} {
  const fmt = new Intl.DateTimeFormat("en-CA", {
    timeZone: TAIPEI,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hourCycle: "h23",
    weekday: "short",
  });
  const parts = Object.fromEntries(fmt.formatToParts(date).map((p) => [p.type, p.value]));
  const weekdayMap: Record<string, number> = { Sun: 0, Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6 };
  return {
    ymd: `${parts.year}-${parts.month}-${parts.day}`,
    hour: Number(parts.hour),
    minute: Number(parts.minute),
    second: Number(parts.second),
    weekday: weekdayMap[parts.weekday] ?? 0,
  };
}

/** Convert a Taipei calendar date + HHMMSS into unix seconds. */
export function taipeiUnix(ymd: string, hhmmss: string): number {
  const hh = hhmmss.slice(0, 2);
  const mm = hhmmss.slice(2, 4);
  const ss = hhmmss.slice(4, 6) || "00";
  return Math.floor(Date.parse(`${ymd}T${hh}:${mm}:${ss}+08:00`) / 1000);
}

export function addDays(ymd: string, days: number): string {
  const t = Date.parse(`${ymd}T00:00:00+08:00`) + days * 86400000;
  return taipeiParts(new Date(t)).ymd;
}

export function formatTaipei(unixSec: number, withDate = true): string {
  const d = new Date(unixSec * 1000);
  const fmt = new Intl.DateTimeFormat("zh-TW", {
    timeZone: TAIPEI,
    month: withDate ? "2-digit" : undefined,
    day: withDate ? "2-digit" : undefined,
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  });
  return fmt.format(d);
}

export function sessionOfMinute(hhmmss: string): "day" | "night" | null {
  const n = Number(hhmmss.slice(0, 4));
  if (n >= 845 && n <= 1345) return "day";
  if (n >= 1500 || n < 500) return "night";
  return null;
}

export function isSessionOpen(session: "day" | "night", date = new Date()): boolean {
  const p = taipeiParts(date);
  const hm = p.hour * 100 + p.minute;
  if (session === "day") return p.weekday >= 1 && p.weekday <= 5 && hm >= 845 && hm <= 1345;
  // Friday night runs into Saturday 05:00. Sunday has no night session.
  if (hm >= 1500) return p.weekday >= 1 && p.weekday <= 5;
  if (hm < 500) return p.weekday >= 2 && p.weekday <= 6;
  return false;
}

export function isTradingHours(date = new Date()): boolean {
  return isSessionOpen("day", date) || isSessionOpen("night", date);
}

export function weekdayOf(ymd: string): number {
  return taipeiParts(new Date(`${ymd}T12:00:00+08:00`)).weekday;
}

/** TAIFEX closed dates that are otherwise weekdays. Night sessions belong to the next open trade date. */
const TAIFEX_HOLIDAYS = new Set([
  "2024-01-01",
  "2024-02-06",
  "2024-02-07",
  "2024-02-08",
  "2024-02-09",
  "2024-02-12",
  "2024-02-13",
  "2024-02-14",
  "2024-02-28",
  "2024-04-04",
  "2024-04-05",
  "2024-05-01",
  "2024-06-10",
  "2024-07-24",
  "2024-07-25",
  "2024-09-17",
  "2024-10-02",
  "2024-10-03",
  "2024-10-10",
  "2024-10-31",
  "2025-01-01",
  "2025-01-23",
  "2025-01-24",
  "2025-01-27",
  "2025-01-28",
  "2025-01-29",
  "2025-01-30",
  "2025-01-31",
  "2025-02-28",
  "2025-04-03",
  "2025-04-04",
  "2025-05-01",
  "2025-05-30",
  "2025-09-29",
  "2025-10-06",
  "2025-10-10",
  "2025-10-24",
  "2025-12-25",
  "2026-01-01",
  "2026-02-12",
  "2026-02-13",
  "2026-02-16",
  "2026-02-17",
  "2026-02-18",
  "2026-02-19",
  "2026-02-20",
  "2026-02-27",
  "2026-04-03",
  "2026-04-06",
  "2026-05-01",
  "2026-06-19",
  "2026-07-10",
  "2026-09-25",
  "2026-09-28",
  "2026-10-09",
  "2026-10-23",
  "2026-10-26",
  "2026-12-25",
  "2027-01-01",
]);

export function isTradingDay(ymd: string): boolean {
  const weekday = weekdayOf(ymd);
  return weekday >= 1 && weekday <= 5 && !TAIFEX_HOLIDAYS.has(ymd);
}

/** Previous TAIFEX trade date before ymd. The night session for ymd opened on that evening. */
export function previousTradingDay(ymd: string): string {
  let cursor = addDays(ymd, -1);
  for (let i = 0; i < 14; i++) {
    if (isTradingDay(cursor)) return cursor;
    cursor = addDays(cursor, -1);
  }
  return cursor;
}

/** Next TAIFEX trade date after ymd. Friday night, and the night before a holiday, belong to the following open day. */
export function nextTradingDay(ymd: string): string {
  let cursor = addDays(ymd, 1);
  for (let i = 0; i < 14; i++) {
    if (isTradingDay(cursor)) return cursor;
    cursor = addDays(cursor, 1);
  }
  return cursor;
}

/**
 * Calendar evening when the latest night session opened.
 * Night sessions open 15:00–05:00 on weekday evenings, including Friday into Saturday.
 */
export function nightEveningDate(now = taipeiParts()): string {
  if (now.hour >= 15 && isTradingDay(now.ymd)) return now.ymd;
  let cursor = addDays(now.ymd, -1);
  for (let i = 0; i < 4; i++) {
    if (isTradingDay(cursor)) return cursor;
    cursor = addDays(cursor, -1);
  }
  return cursor;
}

export function nightTradeDate(now = taipeiParts()): string {
  return nextTradingDay(nightEveningDate(now));
}

export function nightBarCalendarDate(evening: string, clockHHMM: string): string {
  return Number(clockHHMM) >= 1500 ? evening : addDays(evening, 1);
}

export function monthCode(yyyymm: string): string {
  // MIS symbols use A=Jan … L=Dec, for example TXFA7 = 2027/01.
  const codes = "ABCDEFGHIJKL";
  const month = Number(yyyymm.slice(4, 6));
  const yearDigit = yyyymm.slice(3, 4);
  return `TXF${codes[month - 1]}${yearDigit}`;
}
