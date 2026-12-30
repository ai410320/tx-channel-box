import assert from "node:assert/strict";
import test from "node:test";
import { closedDailyBars, deductBlockNote, deductZone, downRegimeReleaseClose, maDeductNeedClose, maLegend, movingAverage, nextDeduct } from "../lib/maZones";
import { taipeiUnix } from "../lib/time";
import type { Bar } from "../lib/types";

function daily(close: number, tradeDate: string): Bar {
  return {
    time: taipeiUnix(tradeDate, "084500"),
    tradeDate,
    session: "day",
    contract: "202701",
    open: close,
    high: close + 10,
    low: close - 10,
    close,
    volume: 1,
  };
}

function series(count: number): Bar[] {
  return Array.from({ length: count }, (_, index) => daily(1000 + index, `2026-01-${String((index % 28) + 1).padStart(2, "0")}`));
}

test("MA60 deduct zone is the next 20 closed daily bars and highlights the next five", () => {
  const bars = series(80);
  const zone = deductZone(bars, 60);
  assert.ok(zone);
  const t = bars.length - 1;
  assert.equal(zone.from, t - 59);
  assert.equal(zone.to, t - 40);
  assert.equal(zone.nextFrom, t - 59);
  assert.equal(zone.nextTo, t - 55);
  assert.equal(zone.low, bars[t - 59].close);
  assert.equal(zone.high, bars[t - 40].close);
  assert.match(zone.label, /60日扣抵區（未來20天）/);
  assert.match(zone.label, /均線將持續上彎/);
});

test("MA20 deduct zone is the next 10 closed daily bars", () => {
  const bars = series(40);
  const zone = deductZone(bars, 20);
  assert.ok(zone);
  const t = bars.length - 1;
  assert.equal(zone.from, t - 19);
  assert.equal(zone.to, t - 10);
  assert.equal(zone.nextTo, t - 15);
  assert.match(zone.label, /20日扣抵區（未來10天）/);
  assert.match(zone.label, /多數低於現價/);
});

test("deduct zones ignore an unfinished daily bar", () => {
  const bars = [daily(39000, "2026-12-29"), daily(39100, "2026-12-30")];
  const beforeClose = Math.floor(Date.parse("2026-12-30T10:00:00+08:00") / 1000);
  const afterClose = Math.floor(Date.parse("2026-12-30T13:45:00+08:00") / 1000);
  assert.deepEqual(closedDailyBars(bars, beforeClose).map((bar) => bar.tradeDate), ["2026-12-29"]);
  assert.deepEqual(closedDailyBars(bars, afterClose).map((bar) => bar.tradeDate), ["2026-12-29", "2026-12-30"]);
});

test("MA60 turns up only after the close clears the fourth of the next five deducts", () => {
  const bars = series(60).map((bar, index) => ({ ...bar, close: index < 5 ? 40000 + index * 100 : 39000 }));
  // Next five deducts are the first five closes: 40000, 40100, 40200, 40300, 40400.
  assert.equal(maDeductNeedClose(bars, 60), 40300);
  assert.equal(downRegimeReleaseClose(41000, 200, 0.5), 41100);
  assert.equal(
    deductBlockNote(40300, 41100),
    "60日扣抵需站上約 40,300 才翻多；或日K收盤站上下降軌道上緣+0.5ATR（約 41,100）解除下降軌道",
  );
});

test("tomorrow deducts the bar N sessions back and the legend shows both averages", () => {
  const bars = series(60);
  const ma20 = nextDeduct(bars, 20);
  const ma60 = nextDeduct(bars, 60);
  assert.equal(ma20?.index, 40);
  assert.equal(ma20?.close, 1040);
  assert.equal(ma20?.ma, 1049.5);
  assert.equal(ma60?.index, 0);
  assert.equal(ma60?.close, 1000);
  assert.equal(ma60?.ma, 1029.5);
  assert.equal(maLegend(bars), "MA20 1,050｜明日扣抵 1,040；MA60 1,030｜明日扣抵 1,000");
});

test("moving average starts once the window is full", () => {
  const bars = series(5);
  assert.deepEqual(movingAverage(bars, 3), [null, null, 1001, 1002, 1003]);
});
