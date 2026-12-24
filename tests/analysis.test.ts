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
