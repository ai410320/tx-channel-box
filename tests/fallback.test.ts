import assert from "node:assert/strict";
import { readFileSync } from "fs";
import { join } from "path";
import test from "node:test";
import { gunzipSync } from "zlib";
import { fallbackNotice } from "../lib/fallback";
import { fullDailyBars } from "../lib/bars";
import type { BarSnapshot } from "../lib/server/snapshot";

test("fallback notice names the saved date and the last bar", () => {
  assert.equal(
    fallbackNotice("2026-12-24", "2026-12-24 13:45"),
    "期交所歷史行情下載失敗，歷史 K 棒先用 2026-12-24 前的存檔。最後一根 2026-12-24 13:45。",
  );
});

test("repo snapshot covers day and full daily bars through the latest saved session", () => {
  const snap = JSON.parse(gunzipSync(readFileSync(join(process.cwd(), "data", "tx-bars-snapshot.json.gz"))).toString("utf8")) as BarSnapshot;
  const dates = [...new Set(snap.dailyRows.map((row) => row.date))].sort();
  assert.ok(snap.savedThrough >= "2026-12-30");
  assert.equal(dates[0], "2024-01-02");
  assert.ok(dates.includes("2026-12-28"));
  assert.ok(dates.includes("2026-12-29"));
  assert.ok(snap.dailyRows.some((row) => row.session === "day"));
  assert.ok(snap.dailyRows.some((row) => row.session === "night"));
  const dayDates = Object.keys(snap.days).sort();
  assert.ok(dayDates.length <= 20);
  assert.equal(dayDates.at(-1), "2026-12-30");
  assert.ok(snap.days["2026-12-28"].day5.length > 0);
  assert.ok(snap.days["2026-12-28"].night5.length > 0);
  assert.ok(snap.days["2026-12-29"].day5.length > 0);
  assert.ok(snap.days["2026-12-29"].night5.length > 0);
  assert.ok(snap.days["2026-12-30"].night5.length > 0);
  assert.equal(snap.days["2026-12-29"].day5.at(-1)?.close, 39062);
  assert.equal(snap.days["2026-12-30"].night5.at(-1)?.close, 38709);

  const byDate: Record<string, string> = {};
  for (const date of dates) {
    const dayRows = snap.dailyRows.filter((row) => row.date === date && row.session === "day");
    dayRows.sort((a, b) => b.volume - a.volume);
    if (dayRows[0]) byDate[date] = dayRows[0].month;
  }
  const dayBars = dates.flatMap((date) => {
    const row = snap.dailyRows.find((item) => item.date === date && item.month === byDate[date] && item.session === "day");
    return row ? [{ time: 0, tradeDate: date, session: "day" as const, contract: row.month, open: row.open, high: row.high, low: row.low, close: row.close, volume: row.volume }] : [];
  });
  const nightBars = dates.flatMap((date) => {
    const row = snap.dailyRows.find((item) => item.date === date && item.month === byDate[date] && item.session === "night");
    return row ? [{ time: 1, tradeDate: date, session: "night" as const, contract: row.month, open: row.open, high: row.high, low: row.low, close: row.close, volume: row.volume }] : [];
  });
  const full = fullDailyBars(dayBars, nightBars);
  const lastFull = full.bars.find((bar) => bar.tradeDate === "2026-12-29");
  const lastDay = dayBars.find((bar) => bar.tradeDate === "2026-12-29");
  assert.equal(full.missingNight.length, 0);
  assert.equal(lastFull?.close, lastDay?.close);
  assert.equal(lastFull?.open, nightBars.find((bar) => bar.tradeDate === "2026-12-29")?.open);
});
