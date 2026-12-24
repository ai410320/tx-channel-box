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

export function monthCode(yyyymm: string): string {
  // MIS symbols use A=Jan … L=Dec, for example TXFA7 = 2027/01.
  const codes = "ABCDEFGHIJKL";
  const month = Number(yyyymm.slice(4, 6));
  const yearDigit = yyyymm.slice(3, 4);
  return `TXF${codes[month - 1]}${yearDigit}`;
}
