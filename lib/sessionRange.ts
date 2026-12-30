import type { Bar, NightSummary, SessionRange } from "./types";

/** Latest day-session and night-session high/low, using daily bars so every timeframe shares the same levels. */
export function sessionRangeFromDaily(dayDaily: Bar[], nightDaily: Bar[]): SessionRange | null {
  const day = latestByDate(dayDaily);
  const nightDate = day?.tradeDate ?? latestByDate(nightDaily)?.tradeDate;
  if (!nightDate && !day) return null;
  const tradeDate = day?.tradeDate ?? nightDate ?? "";
  const night = nightDaily.find((bar) => bar.tradeDate === tradeDate) ?? null;
  if (!day && !night) return null;
  return {
    tradeDate,
    dayHigh: day?.high ?? null,
    dayLow: day?.low ?? null,
    nightHigh: night?.high ?? null,
    nightLow: night?.low ?? null,
    dayClose: day?.close ?? null,
    nightClose: night?.close ?? null,
  };
}

/** Fallback when an older payload has no session range. Daily full bars are already merged, so night comes from the day-chart reference. */
export function sessionRangeFromChart(bars: Bar[], night: NightSummary | null): SessionRange | null {
  const last = bars.at(-1);
  if (!last && !night) return null;
  const tradeDate = last?.tradeDate ?? night?.tradeDate ?? "";
  const sameDay = bars.filter((bar) => bar.tradeDate === tradeDate);
  const dayBars = sameDay.filter((bar) => bar.session === "day");
  const nightBars = sameDay.filter((bar) => bar.session === "night");
  const daySource = dayBars.length ? dayBars : nightBars.length ? [] : sameDay;
  const nightClose = nightBars.length ? nightBars.at(-1)?.close ?? null : night?.close ?? null;
  return {
    tradeDate,
    dayHigh: daySource.length ? Math.max(...daySource.map((bar) => bar.high)) : null,
    dayLow: daySource.length ? Math.min(...daySource.map((bar) => bar.low)) : null,
    nightHigh: nightBars.length ? Math.max(...nightBars.map((bar) => bar.high)) : night?.high ?? null,
    nightLow: nightBars.length ? Math.min(...nightBars.map((bar) => bar.low)) : night?.low ?? null,
    dayClose: daySource.length ? daySource.at(-1)?.close ?? null : null,
    nightClose,
  };
}

/** Previous trade date's last close, used as the 前收 line. */
export function previousClose(bars: Bar[]): number | null {
  const lastDate = bars.at(-1)?.tradeDate;
  if (!lastDate) return null;
  for (let i = bars.length - 1; i >= 0; i--) {
    if (bars[i].tradeDate < lastDate) return bars[i].close;
  }
  return null;
}

function latestByDate(bars: Bar[]): Bar | null {
  let latest: Bar | null = null;
  for (const bar of bars) {
    if (!latest || bar.tradeDate > latest.tradeDate || (bar.tradeDate === latest.tradeDate && bar.time >= latest.time)) latest = bar;
  }
  return latest;
}
