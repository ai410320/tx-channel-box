import assert from "node:assert/strict";
import test from "node:test";
import { analyze, findPivots, atrSeries } from "../lib/analysis";
import { DEFAULT_PARAMS } from "../lib/defaults";
import type { Bar } from "../lib/types";

function bar(i: number, close: number, high = close + 2, low = close - 2): Bar {
  return {
    time: 1_700_000_000 + i * 300,
    tradeDate: "2026-12-01",
    session: "day",
    contract: "202612",
    open: close,
    high,
    low,
    close,
    volume: 10,
  };
}

test("pivot confirms only after an ATR reversal", () => {
  const bars: Bar[] = [];
  for (let i = 0; i < 20; i++) bars.push(bar(i, 100 + i));
  for (let i = 0; i < 8; i++) bars.push(bar(20 + i, 119 - i * 3));
  const pivots = findPivots(bars, "wick", DEFAULT_PARAMS, bars.length - 1);
  assert.ok(pivots.length >= 1);
  for (const p of pivots) {
    assert.ok(p.confirmIndex > p.index);
    assert.ok(p.confirmIndex < bars.length);
  }
  const first = pivots[0];
  const beforeConfirm = findPivots(bars, "wick", DEFAULT_PARAMS, first.confirmIndex - 1);
  assert.equal(beforeConfirm.some((p) => p.index === first.index && p.kind === first.kind), false);
});

test("ATR at each bar ignores later bars", () => {
  const bars = Array.from({ length: 30 }, (_, i) => bar(i, 100 + (i % 5)));
  const a = atrSeries(bars, 14);
  const b = atrSeries(bars.slice(0, 20), 14);
  assert.equal(a[19], b[19]);
});

test("F stats flatten, charge cost, and stay on the entry trade date", () => {
  const bars: Bar[] = [];
  let px = 20000;
  for (let day = 0; day < 10; day++) {
    const tradeDate = `2026-11-${String(day + 1).padStart(2, "0")}`;
    for (let i = 0; i < 36; i++) {
      const phase = i % 12;
      const step = phase < 6 ? 4 : phase < 9 ? -3 : 9;
      const open = px;
      px += step;
      bars.push({
        time: 1_700_000_000 + (day * 36 + i) * 300,
        tradeDate,
        session: "day",
        contract: "202612",
        open,
        high: Math.max(open, px) + 6,
        low: Math.min(open, px) - 6,
        close: px,
        volume: 10,
      });
    }
  }
  const original = analyze(bars, "wick", DEFAULT_PARAMS, "5m", false);
  const faded = analyze(bars, "wick", { ...DEFAULT_PARAMS, ruleSet: "F" }, "5m", false);
  assert.equal(original.stats.ruleSet, "original");
  assert.equal(DEFAULT_PARAMS.ruleSet, "original");
  assert.equal(faded.stats.ruleSet, "F");
  assert.ok(faded.stats.trades > 0);
  assert.ok(faded.stats.rules.some((rule) => rule.includes("F 勝率優先")));
  assert.ok(faded.stats.avgGross != null && faded.stats.avgNet != null);
  assert.equal(Number((faded.stats.avgGross - DEFAULT_PARAMS.costPoints).toFixed(6)), Number(faded.stats.avgNet.toFixed(6)));
  for (const trade of faded.stats.samples) {
    assert.equal(bars[trade.exitIndex].tradeDate, bars[trade.entryIndex].tradeDate);
    assert.ok(["收盤前平倉", "碰到 ATR 停損", "碰到中線停利", "碰到框中點停利", "資料結束平倉"].includes(trade.reason));
    const signal = bars[trade.entryIndex];
    if (trade.side === "long") assert.ok(signal.close > signal.open);
    else assert.ok(signal.close < signal.open);
  }
});

test("analysis returns channels or an explicit short-history message", () => {
  const bars: Bar[] = [];
  let px = 18000;
  for (let i = 0; i < 80; i++) {
    px += i < 40 ? 8 : -6;
    bars.push(bar(i, px, px + 12, px - 12));
  }
  const result = analyze(bars, "wick", DEFAULT_PARAMS, "5m", false);
  assert.ok(result.stats.rules.some((r) => r.includes("不是完整回測")));
  assert.ok(result.summary.length > 0);
  assert.ok(["趨勢向上", "趨勢向下", "盤整"].includes(result.state.label));
  assert.ok(result.state.reason.length > 0);
});
