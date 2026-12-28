import type { Bar, MinuteBar, SessionKind, Timeframe } from "./types";
import { taipeiUnix } from "./time";

export function bodyHigh(bar: Bar): number {
  return Math.max(bar.open, bar.close);
}

export function bodyLow(bar: Bar): number {
  return Math.min(bar.open, bar.close);
}

export function aggregate(minutes: MinuteBar[], timeframe: Timeframe, session: SessionKind): Bar[] {
  const filtered = minutes
    .filter((b) => b.session === session)
    .sort((a, b) => a.time - b.time);
  if (timeframe === "1d") return aggregateDaily(filtered, session);
  const size = timeframe === "5m" ? 5 : 60;
  const groups = new Map<string, MinuteBar[]>();
  for (const bar of filtered) {
    const key = bucketKey(bar, size, session);
    const list = groups.get(key);
    if (list) list.push(bar);
    else groups.set(key, [bar]);
  }
  const out: Bar[] = [];
  for (const list of groups.values()) {
    list.sort((a, b) => a.time - b.time);
    const first = list[0];
    const last = list[list.length - 1];
    out.push({
      time: bucketStart(first, size, session),
      tradeDate: first.tradeDate,
      session,
      contract: first.contract,
      open: first.open,
      high: Math.max(...list.map((b) => b.high)),
      low: Math.min(...list.map((b) => b.low)),
      close: last.close,
      volume: list.reduce((s, b) => s + b.volume, 0),
    });
  }
  out.sort((a, b) => a.time - b.time);
  return out;
}

function aggregateDaily(minutes: MinuteBar[], session: SessionKind): Bar[] {
  const groups = new Map<string, MinuteBar[]>();
  for (const bar of minutes) {
    const list = groups.get(bar.tradeDate);
    if (list) list.push(bar);
    else groups.set(bar.tradeDate, [bar]);
  }
  const out: Bar[] = [];
  for (const [tradeDate, list] of groups) {
    list.sort((a, b) => a.time - b.time);
    const first = list[0];
    const last = list[list.length - 1];
    const stamp = session === "day" ? "084500" : "150000";
    // Night daily bar is stamped at the session open on the previous calendar evening when possible.
    const ymd = session === "day" ? tradeDate : first.calendarDate;
    out.push({
      time: taipeiUnix(ymd, stamp),
      tradeDate,
      session,
      contract: first.contract,
      open: first.open,
      high: Math.max(...list.map((b) => b.high)),
      low: Math.min(...list.map((b) => b.low)),
      close: last.close,
      volume: list.reduce((s, b) => s + b.volume, 0),
    });
  }
  out.sort((a, b) => a.time - b.time);
  return out;
}

export function mergeChronological(dayBars: Bar[], nightBars: Bar[]): Bar[] {
  return [...nightBars, ...dayBars].sort((a, b) => a.time - b.time || a.tradeDate.localeCompare(b.tradeDate));
}

/** Full-session daily bar: night open, range across both sessions, day close. */
export function fullDailyBars(dayBars: Bar[], nightBars: Bar[]): { bars: Bar[]; missingNight: string[] } {
  const nightByDate = new Map(nightBars.map((bar) => [bar.tradeDate, bar]));
  const dayDates = new Set(dayBars.map((bar) => bar.tradeDate));
  const missingNight: string[] = [];
  const bars: Bar[] = [];
  for (const day of dayBars) {
    const night = nightByDate.get(day.tradeDate);
    if (!night) {
      missingNight.push(day.tradeDate);
      bars.push(day);
      continue;
    }
    bars.push({
      time: night.time,
      tradeDate: day.tradeDate,
      session: "day",
      contract: day.contract || night.contract,
      open: night.open,
      high: Math.max(night.high, day.high),
      low: Math.min(night.low, day.low),
      close: day.close,
      volume: night.volume + day.volume,
    });
  }
  for (const night of nightBars) {
    if (dayDates.has(night.tradeDate)) continue;
    bars.push({ ...night, session: "day" });
  }
  bars.sort((a, b) => a.time - b.time || a.tradeDate.localeCompare(b.tradeDate));
  return { bars, missingNight };
}

function bucketKey(bar: MinuteBar, size: number, session: SessionKind): string {
  return `${bar.tradeDate}|${bucketStart(bar, size, session)}`;
}

const BUCKET_CLOCK = new Intl.DateTimeFormat("en-GB", {
  timeZone: "Asia/Taipei",
  hour: "2-digit",
  minute: "2-digit",
  hourCycle: "h23",
});

function bucketStart(bar: MinuteBar, size: number, session: SessionKind): number {
  const parts = BUCKET_CLOCK.formatToParts(new Date(bar.time * 1000));
  const hour = Number(parts.find((p) => p.type === "hour")?.value);
  const minute = Number(parts.find((p) => p.type === "minute")?.value);
  const mins = hour * 60 + minute;
  let startMins: number;
  if (session === "day") {
    const origin = 8 * 60 + 45;
    // 13:45 is the day close. That print belongs to the last bucket, which opens at 12:45 or 13:40.
    const bucketMins = mins >= 13 * 60 + 45 ? 13 * 60 + 44 : mins;
    const offset = Math.max(0, bucketMins - origin);
    startMins = origin + Math.floor(offset / size) * size;
  } else if (mins >= 15 * 60) {
    const origin = 15 * 60;
    startMins = origin + Math.floor((mins - origin) / size) * size;
  } else {
    // After midnight, night buckets continue from 15:00 the previous evening.
    // 05:00 is the night close and belongs to the last bucket, which opens at 04:00 or 04:55.
    const bucketClock = mins >= 5 * 60 ? 4 * 60 + 59 : mins;
    const fromOpen = bucketClock + (24 * 60 - 15 * 60);
    const bucketFromOpen = Math.floor(fromOpen / size) * size;
    startMins = (15 * 60 + bucketFromOpen) % (24 * 60);
  }
  const startHour = Math.floor(startMins / 60);
  const startMinute = startMins % 60;
  const hhmmss = `${String(startHour).padStart(2, "0")}${String(startMinute).padStart(2, "0")}00`;
  // After-midnight night buckets belong to the calendar date of the bar.
  const ymd =
    session === "night" && mins < 15 * 60
      ? bar.calendarDate
      : bar.calendarDate;
  return taipeiUnix(ymd, hhmmss);
}
