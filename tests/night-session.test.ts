import assert from "node:assert/strict";
import test from "node:test";
import { nextTradingDay, nightBarCalendarDate, nightEveningDate, nightTradeDate, previousTradingDay } from "../lib/time";

test("night session trade date is the next open TAIFEX day", () => {
  assert.equal(nextTradingDay("2026-12-18"), "2026-12-21");
  assert.equal(nextTradingDay("2026-12-24"), "2026-12-28");
  assert.equal(nightTradeDate({ ymd: "2026-12-24", hour: 15, minute: 7, second: 0, weekday: 4 }), "2026-12-28");
  assert.equal(nightEveningDate({ ymd: "2026-12-25", hour: 2, minute: 0, second: 0, weekday: 5 }), "2026-12-24");
  assert.equal(nightBarCalendarDate("2026-12-24", "1500"), "2026-12-24");
  assert.equal(nightBarCalendarDate("2026-12-18", "0100"), "2026-12-19");
  assert.equal(previousTradingDay("2026-12-21"), "2026-12-18");
  assert.equal(previousTradingDay("2026-12-28"), "2026-12-24");
  assert.equal(previousTradingDay("2024-02-15"), "2024-02-05");
});
