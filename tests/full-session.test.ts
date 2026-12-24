import assert from "node:assert/strict";
import test from "node:test";
import { fullDailyBars, mergeChronological } from "../lib/bars";
import type { Bar } from "../lib/types";

function bar(partial: Partial<Bar> & Pick<Bar, "time" | "tradeDate" | "session" | "open" | "close">): Bar {
  return {
    contract: "202701",
    high: Math.max(partial.open, partial.close),
    low: Math.min(partial.open, partial.close),
    volume: 1,
    ...partial,
  };
}

test("full daily bar uses the night open and the day close", () => {
  const night = bar({ time: 100, tradeDate: "2026-12-24", session: "night", open: 10, high: 18, low: 9, close: 12, volume: 3 });
  const day = bar({ time: 200, tradeDate: "2026-12-24", session: "day", open: 13, high: 16, low: 11, close: 15, volume: 4 });
  const merged = fullDailyBars([day], [night]);
  assert.equal(merged.missingNight.length, 0);
  assert.equal(merged.bars[0].open, 10);
  assert.equal(merged.bars[0].high, 18);
  assert.equal(merged.bars[0].low, 9);
  assert.equal(merged.bars[0].close, 15);
  assert.equal(merged.bars[0].volume, 7);
});

test("full daily bar falls back to the day session when night data is missing", () => {
  const day = bar({ time: 200, tradeDate: "2026-12-24", session: "day", open: 13, high: 16, low: 11, close: 15, volume: 4 });
  const merged = fullDailyBars([day], []);
  assert.deepEqual(merged.missingNight, ["2026-12-24"]);
  assert.equal(merged.bars[0].open, 13);
  assert.equal(merged.bars[0].close, 15);
  assert.equal(merged.bars[0].volume, 4);
});

test("full intraday bars stay in time order", () => {
  const night = bar({ time: 100, tradeDate: "2026-12-28", session: "night", open: 1, close: 2 });
  const day = bar({ time: 50, tradeDate: "2026-12-24", session: "day", open: 3, close: 4 });
  const merged = mergeChronological([day], [night]);
  assert.deepEqual(merged.map((item) => item.time), [50, 100]);
});
