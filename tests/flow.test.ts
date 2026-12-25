import assert from "node:assert/strict";
import test from "node:test";
import { foreignNightEq, nightChange, sliceRange } from "../lib/flowCharts";

test("flow range keeps the latest trading days", () => {
  const rows = Array.from({ length: 25 }, (_, index) => ({ date: `2026-11-${String(index + 1).padStart(2, "0")}` }));
  assert.deepEqual(sliceRange(rows, 20).map((row) => row.date), rows.slice(-20).map((row) => row.date));
  assert.equal(sliceRange(rows, "all").length, 25);
});

test("night foreign equivalent and night change match the saved 2026-12-24 row", () => {
  const row = {
    date: "2026-12-24",
    nightForeignTx: 216,
    nightForeignMtx: -801,
    nightForeignTmf: 4115,
    nightTrustEq: 0,
    nightDealerEq: -150,
    nightClose: 38162,
    prevDayClose: 37391,
    dayForeignEq: -886,
  };
  assert.equal(foreignNightEq(row), 216 - 801 / 4 + 4115 / 20);
  assert.equal(nightChange(row), 771);
});
