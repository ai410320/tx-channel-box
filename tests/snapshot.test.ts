import assert from "node:assert/strict";
import { readFileSync } from "fs";
import { join } from "path";
import test from "node:test";
import { gunzipSync } from "zlib";
import { chipFromHistory } from "../lib/chipFilter";
import { barsBehindCompletedSession, lastCompletedSessionEnd } from "../lib/sessionFreshness";
import { validateSnapshot } from "../lib/snapshotValidate";
import { taipeiUnix } from "../lib/time";
import type { BarSnapshot } from "../lib/server/snapshot";
import type { Bar } from "../lib/types";

function loadSnap(): BarSnapshot {
  return JSON.parse(gunzipSync(readFileSync(join(process.cwd(), "data", "tx-bars-snapshot.json.gz"))).toString("utf8")) as BarSnapshot;
}

function bar(tradeDate: string, session: "day" | "night", stamp: string, calendar = tradeDate): Bar {
  return {
    time: taipeiUnix(calendar, stamp),
    tradeDate,
    session,
    contract: "202701",
    open: 38000,
    high: 38010,
    low: 37990,
    close: 38005,
    volume: 10,
  };
}

test("night close at 05:15 is the latest completed full session", () => {
  const now = new Date("2026-12-30T05:15:00+08:00");
  assert.equal(lastCompletedSessionEnd("full", now), taipeiUnix("2026-12-30", "050000"));
  assert.equal(lastCompletedSessionEnd("day", now), taipeiUnix("2026-12-29", "134500"));
});

test("a snapshot that stops before the last completed session is behind", () => {
  const now = new Date("2026-12-30T09:10:00+08:00");
  const oldNight = [bar("2026-12-24", "night", "045500", "2026-12-25")];
  const freshNight = [bar("2026-12-30", "night", "045500", "2026-12-30")];
  assert.equal(barsBehindCompletedSession(oldNight, "full", now), true);
  assert.equal(barsBehindCompletedSession(freshNight, "full", now), false);
  const oldDay = [bar("2026-12-24", "day", "134000")];
  const freshDay = [bar("2026-12-29", "day", "134000")];
  assert.equal(barsBehindCompletedSession(oldDay, "day", now), true);
  assert.equal(barsBehindCompletedSession(freshDay, "day", now), false);
});

test("chip lookup follows the snapshot trade date and ignores that same date", () => {
  const history = [
    { date: "2026-12-28", foreignTx: -98632, retailMtxNet: 5295 },
    { date: "2026-12-29", foreignTx: -101994, retailMtxNet: 7499 },
    { date: "2026-12-30", foreignTx: -100000, retailMtxNet: -10 },
  ];
  const chip = chipFromHistory(history, "2026-12-30");
  assert.equal(chip.date, "2026-12-29");
  assert.equal(chip.foreignFuturesChg, -101994 - -98632);
});

test("snapshot validation rejects a missing trading day and a duplicate bar", () => {
  const snap = loadSnap();
  const prior: BarSnapshot = {
    ...snap,
    savedThrough: "2026-12-24",
    days: Object.fromEntries(Object.entries(snap.days).filter(([date]) => date <= "2026-12-24")),
  };
  const gapped: BarSnapshot = {
    ...snap,
    days: Object.fromEntries(Object.entries(snap.days).filter(([date]) => date !== "2026-12-28")),
  };
  const gapIssues = validateSnapshot(gapped, prior, new Date("2026-12-30T09:10:00+08:00"));
  assert.ok(gapIssues.some((issue) => issue.message.includes("2026-12-28")));

  const date = Object.keys(snap.days).sort().at(-1)!;
  const dup = structuredClone(snap);
  const last = dup.days[date].night5.at(-1) ?? dup.days[date].day5.at(-1);
  assert.ok(last);
  if (dup.days[date].night5.length) dup.days[date].night5.push({ ...last });
  else dup.days[date].day5.push({ ...last });
  const dupIssues = validateSnapshot(dup, snap, new Date("2026-12-30T09:10:00+08:00"));
  assert.ok(dupIssues.some((issue) => issue.message.includes("重複")));
});
