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

function bucketKey(bar: MinuteBar, size: number, session: SessionKind): string {
  return `${bar.tradeDate}|${bucketStart(bar, size, session)}`;
}

function bucketStart(bar: MinuteBar, size: number, session: SessionKind): number {
  const parts = new Intl.DateTimeFormat("en-GB", {
    timeZone: "Asia/Taipei",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  }).formatToParts(new Date(bar.time * 1000));
  const hour = Number(parts.find((p) => p.type === "hour")?.value);
  const minute = Number(parts.find((p) => p.type === "minute")?.value);
  const mins = hour * 60 + minute;
  let startMins: number;
  if (session === "day") {
    const origin = 8 * 60 + 45;
    const offset = Math.max(0, mins - origin);
    startMins = origin + Math.floor(offset / size) * size;
  } else if (mins >= 15 * 60) {
    const origin = 15 * 60;
    startMins = origin + Math.floor((mins - origin) / size) * size;
  } else {
    // After midnight, night buckets continue from 15:00 the previous evening.
    const fromOpen = mins + (24 * 60 - 15 * 60);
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
