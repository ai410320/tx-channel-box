import { readFileSync } from "fs";
import { join } from "path";
import { gunzipSync } from "zlib";
import type { Bar, SessionKind } from "../types";

export interface SnapshotDailyRow {
  date: string;
  month: string;
  session: SessionKind;
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
}

export interface SnapshotDayBars {
  month: string;
  day5: Bar[];
  day60: Bar[];
  night5: Bar[];
  night60: Bar[];
}

export interface BarSnapshot {
  savedThrough: string;
  dailyFrom: string;
  dailyRows: SnapshotDailyRow[];
  days: Record<string, SnapshotDayBars>;
}

let cached: BarSnapshot | null | undefined;

export function loadSnapshot(): BarSnapshot | null {
  if (cached !== undefined) return cached;
  try {
    const raw = gunzipSync(readFileSync(join(process.cwd(), "data", "tx-bars-snapshot.json.gz")));
    const parsed = JSON.parse(raw.toString("utf8")) as BarSnapshot;
    if (!parsed?.savedThrough || !Array.isArray(parsed.dailyRows) || parsed.dailyRows.length < 100 || !parsed.days) {
      cached = null;
      return null;
    }
    cached = parsed;
    return cached;
  } catch {
    cached = null;
    return null;
  }
}
