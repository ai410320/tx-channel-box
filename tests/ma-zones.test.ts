import assert from "node:assert/strict";
import test from "node:test";
import { closedDailyBars, deductBlockNote, deductZone, downRegimeReleaseClose, maDeductNeedClose, maLegend, movingAverage, nextDeduct, projectedMa60 } from "../lib/maZones";
import { dailyPrimaryRegime } from "../lib/dailyRegime";
import { dailyScenarioView, formatPointGap, pointsFromPrice } from "../lib/dailyScenario";
import type { AnalysisResult } from "../lib/types";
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

test("flat-price MA60 projection drops the next 20 deduct closes", () => {
  const bars = series(80);
  const zone = deductZone(bars, 60);
  const ma = movingAverage(bars, 60).at(-1);
  assert.ok(zone && ma != null);
  const sum = bars.slice(zone.from, zone.to + 1).reduce((total, bar) => total + bar.close, 0);
  assert.equal(projectedMa60(bars), ma + (20 * zone.close - sum) / 60);
});

test("daily scenarios use recent pivots and mark the close that sits between them", () => {
  const bars = Array.from({ length: 20 }, (_, index) => daily(39000, `2026-12-${String(index + 1).padStart(2, "0")}`));
  bars[10] = { ...bars[10], high: 40111, low: 38400, close: 38757 };
  bars[12] = { ...bars[12], high: 38471, low: 37272, close: 38306 };
  bars[19] = { ...bars[19], close: 39205, high: 39329, low: 38580 };
  const analysis = {
    atr: 1000,
    channels: [{ id: "d", direction: "down", score: 1, i1: 0, p1: 38815, i2: 19, p2: 38815, slope: 0, width: 4000, touches: 3, insideRatio: 0.8, note: "" }],
    swings: [
      { index: 10, confirmIndex: 12, kind: "high", price: 40111, wickPrice: 40111, bodyPrice: 38757, weight: 1, excluded: false, reason: "" },
      { index: 12, confirmIndex: 14, kind: "low", price: 37272, wickPrice: 37272, bodyPrice: 38306, weight: 1, excluded: false, reason: "" },
    ],
  } as AnalysisResult;
  const view = dailyScenarioView(bars, analysis);
  assert.equal(view?.swingHigh, 40111);
  assert.equal(view?.swingLow, 37272);
  assert.equal(view?.railRelease, 39315);
  assert.equal(dailyPrimaryRegime(bars, analysis).releaseClose, view?.railRelease);
  assert.equal(dailyPrimaryRegime(bars, analysis).state, "down");
  assert.equal(view?.current, "盤整");
  assert.equal(view?.rows.find((row) => row.key === "盤整")?.active, true);
  assert.deepEqual(view?.rows.find((row) => row.key === "偏多")?.levels.map((level) => level.name), ["軌道解除", "波段高"]);
  assert.equal(pointsFromPrice(40111, 39205), 906);
  assert.equal(formatPointGap(37272, 39205), "-1,933 點");
});

test("moving average starts once the window is full", () => {
  const bars = series(5);
  assert.deepEqual(movingAverage(bars, 3), [null, null, 1001, 1002, 1003]);
});
