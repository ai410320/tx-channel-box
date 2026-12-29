import assert from "node:assert/strict";
import test from "node:test";
import { minutesFromChartHistory, sessionMinutes, withRecentTradeDates } from "../lib/liveMinutes";
import { isTradingDay, taipeiUnix } from "../lib/time";

test("chart history keeps today's day-session minutes and drops the snapshot cutoff", () => {
  const open = taipeiUnix("2026-12-29", "084500");
  const later = taipeiUnix("2026-12-29", "101500");
  const night = taipeiUnix("2026-12-29", "045500");
  const bars = minutesFromChartHistory(
    {
      t: [later, night, open],
      o: [38774, 38620, 38720],
      h: [38817, 38640, 38725],
      l: [38758, 38610, 38629],
      c: [38801, 38627, 38635],
      v: [128, 40, 638],
    },
    "202701",
  );
  const day = sessionMinutes(bars, "day", "2026-12-29");
  assert.equal(day.length, 2);
  assert.equal(day[0].time, open);
  assert.equal(day[0].close, 38635);
  assert.equal(day[1].time, later);
  assert.equal(day[1].close, 38801);
  const nightBars = sessionMinutes(bars, "night", "2026-12-29");
  assert.equal(nightBars.length, 1);
  assert.equal(nightBars[0].calendarDate, "2026-12-29");
  assert.equal(nightBars[0].close, 38627);
});

test("a Friday night minute belongs to the next trade date", () => {
  const bars = minutesFromChartHistory(
    {
      t: [taipeiUnix("2026-12-18", "150000"), taipeiUnix("2026-12-19", "010000")],
      o: [38000, 38010],
      h: [38020, 38030],
      l: [37990, 38000],
      c: [38010, 38020],
      v: [10, 11],
    },
    "202701",
  );
  assert.equal(bars.length, 2);
  assert.equal(bars[0].tradeDate, "2026-12-21");
  assert.equal(bars[1].tradeDate, "2026-12-21");
  assert.equal(bars[1].calendarDate, "2026-12-19");
});

test("dates after the snapshot stay on the tick list", () => {
  const dates = withRecentTradeDates(["2026-12-23", "2026-12-24"], "2026-12-24", "2026-12-29", isTradingDay);
  assert.deepEqual(dates, ["2026-12-23", "2026-12-24", "2026-12-28", "2026-12-29"]);
});
