import assert from "node:assert/strict";
import test from "node:test";
import { sessionRangeFromChart, sessionRangeFromDaily } from "../lib/sessionRange";
import type { Bar } from "../lib/types";

function bar(tradeDate: string, session: Bar["session"], high: number, low: number): Bar {
  return { time: 1, tradeDate, session, contract: "TX", open: low, high, low, close: high, volume: 1 };
}

test("session range uses the latest day and the night of that trade date", () => {
  const range = sessionRangeFromDaily(
    [bar("2026-12-29", "day", 40000, 39000), bar("2026-12-30", "day", 39600, 38800)],
    [bar("2026-12-30", "night", 39800, 38600), bar("2026-12-31", "night", 40100, 39100)],
  );
  assert.deepEqual(range, {
    tradeDate: "2026-12-30",
    dayHigh: 39600,
    dayLow: 38800,
    nightHigh: 39800,
    nightLow: 38600,
    dayClose: 39600,
    nightClose: 39800,
  });
});

test("chart bars can split the latest full-session day and night", () => {
  const range = sessionRangeFromChart(
    [bar("2026-12-30", "night", 39800, 38600), bar("2026-12-30", "day", 39600, 38800)],
    null,
  );
  assert.equal(range?.dayHigh, 39600);
  assert.equal(range?.nightLow, 38600);
});
