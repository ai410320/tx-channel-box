import assert from "node:assert/strict";
import test from "node:test";
import { aggregate } from "../lib/bars";
import { barCloseUnix, chartTimeUnix, foldSessionCloseBars, formatBarLabel } from "../lib/barTime";
import { taipeiUnix } from "../lib/time";
import type { Bar, MinuteBar } from "../lib/types";

function minute(partial: Partial<MinuteBar> & Pick<MinuteBar, "time" | "tradeDate" | "session" | "calendarDate" | "close">): MinuteBar {
  return {
    contract: "202701",
    open: partial.close,
    high: partial.close,
    low: partial.close,
    volume: 1,
    ...partial,
  };
}

function bar(partial: Partial<Bar> & Pick<Bar, "time" | "tradeDate" | "session" | "close">): Bar {
  return {
    contract: "202701",
    open: partial.close,
    high: partial.close,
    low: partial.close,
    volume: 1,
    ...partial,
  };
}

test("daily chart time is the trade date close for full and day bars", () => {
  const full = bar({ time: taipeiUnix("2026-12-24", "150000"), tradeDate: "2026-12-28", session: "day", close: 37980 });
  const day = bar({ time: taipeiUnix("2026-12-28", "084500"), tradeDate: "2026-12-28", session: "day", close: 37980 });
  assert.equal(chartTimeUnix(full, "1d"), taipeiUnix("2026-12-28", "134500"));
  assert.equal(chartTimeUnix(day, "1d"), chartTimeUnix(full, "1d"));
  assert.equal(formatBarLabel(full, "1d"), "2026-12-28 13:45 收盤");
  assert.equal(formatBarLabel(day, "1d"), "2026-12-28 13:45 收盤");
  assert.equal(full.time, taipeiUnix("2026-12-24", "150000"));
  assert.equal(day.open, 37980);
});

test("day 60m and 5m close prints stay inside the last session bar", () => {
  const closePrint = minute({
    time: taipeiUnix("2026-12-24", "134500"),
    calendarDate: "2026-12-24",
    tradeDate: "2026-12-24",
    session: "day",
    open: 38306,
    high: 38306,
    low: 38306,
    close: 38306,
  });
  const hourly = aggregate([
    minute({ time: taipeiUnix("2026-12-24", "124500"), calendarDate: "2026-12-24", tradeDate: "2026-12-24", session: "day", open: 38195, high: 38321, low: 38113, close: 38301 }),
    closePrint,
  ], "60m", "day");
  const five = aggregate([
    minute({ time: taipeiUnix("2026-12-24", "134000"), calendarDate: "2026-12-24", tradeDate: "2026-12-24", session: "day", open: 38300, high: 38302, low: 38298, close: 38301 }),
    closePrint,
  ], "5m", "day");
  assert.equal(hourly.length, 1);
  assert.equal(hourly[0].time, taipeiUnix("2026-12-24", "124500"));
  assert.equal(hourly[0].close, 38306);
  assert.equal(barCloseUnix(hourly[0], "60m"), taipeiUnix("2026-12-24", "134500"));
  assert.equal(five.length, 1);
  assert.equal(five[0].time, taipeiUnix("2026-12-24", "134000"));
  assert.equal(five[0].close, 38306);
  assert.equal(barCloseUnix(five[0], "5m"), taipeiUnix("2026-12-24", "134500"));
});

test("saved bars stamped at the day close fold into the previous bar", () => {
  const folded = foldSessionCloseBars([
    bar({ time: taipeiUnix("2026-12-24", "124500"), tradeDate: "2026-12-24", session: "day", open: 38195, high: 38321, low: 38113, close: 38301, volume: 10 }),
    bar({ time: taipeiUnix("2026-12-24", "134500"), tradeDate: "2026-12-24", session: "day", open: 38306, high: 38306, low: 38306, close: 38306, volume: 2 }),
  ], "60m");
  assert.equal(folded.length, 1);
  assert.equal(folded[0].time, taipeiUnix("2026-12-24", "124500"));
  assert.equal(folded[0].open, 38195);
  assert.equal(folded[0].high, 38321);
  assert.equal(folded[0].close, 38306);
  assert.equal(folded[0].volume, 12);
});

test("night bars after midnight keep the Taipei calendar date and the next trade date", () => {
  const bars = aggregate([
    minute({
      time: taipeiUnix("2026-12-25", "020000"),
      calendarDate: "2026-12-25",
      tradeDate: "2026-12-28",
      session: "night",
      open: 38410,
      high: 38422,
      low: 38268,
      close: 38297,
    }),
  ], "60m", "night");
  assert.equal(bars.length, 1);
  assert.equal(bars[0].time, taipeiUnix("2026-12-25", "020000"));
  assert.equal(bars[0].tradeDate, "2026-12-28");
  assert.equal(barCloseUnix(bars[0], "60m"), taipeiUnix("2026-12-25", "030000"));
  assert.match(formatBarLabel(bars[0], "60m"), /收盤 12\/25 03:00/);
  assert.match(formatBarLabel(bars[0], "60m"), /開盤 12\/25 02:00/);
});

test("day 60m bars open on the session hours and close one hour later", () => {
  const opens = ["084500", "094500", "104500", "114500", "124500"];
  const closes = ["094500", "104500", "114500", "124500", "134500"];
  opens.forEach((stamp, index) => {
    const item = bar({ time: taipeiUnix("2026-12-28", stamp), tradeDate: "2026-12-28", session: "day", close: 38000 });
    assert.equal(barCloseUnix(item, "60m"), taipeiUnix("2026-12-28", closes[index]));
  });
});
