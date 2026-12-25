import { foreignEquivalent, retailRatio, type PositioningDay } from "./positioning";

export interface NightFlowRow {
  date: string;
  nightForeignTx: number;
  nightForeignMtx: number;
  nightForeignTmf: number;
  nightTrustEq: number;
  nightDealerEq: number;
  nightClose: number | null;
  prevDayClose: number | null;
  dayForeignEq: number;
}

export interface FlowPoint {
  time: string;
  value: number;
}

export type FlowRange = 20 | 60 | "all";

export function sliceRange<T extends { date: string }>(rows: T[], range: FlowRange): T[] {
  if (range === "all") return rows;
  return rows.slice(-range);
}

export function points<T extends { date: string }>(rows: T[], valueOf: (row: T) => number | null | undefined): FlowPoint[] {
  const out: FlowPoint[] = [];
  for (const row of rows) {
    const value = valueOf(row);
    if (value == null || !Number.isFinite(value)) continue;
    out.push({ time: row.date, value });
  }
  return out;
}

export function foreignNightEq(row: NightFlowRow): number {
  return foreignEquivalent(row.nightForeignTx, row.nightForeignMtx, row.nightForeignTmf);
}

export function mtxRetailRatio(day: PositioningDay): number | null {
  return retailRatio(day.retailMtxLong, day.retailMtxShort);
}

export function tmfRetailRatio(day: PositioningDay): number | null {
  if (day.retailTmfLong != null && day.retailTmfShort != null) return retailRatio(day.retailTmfLong, day.retailTmfShort);
  return null;
}

export function nightChange(row: NightFlowRow): number | null {
  if (row.nightClose == null || row.prevDayClose == null) return null;
  return row.nightClose - row.prevDayClose;
}
