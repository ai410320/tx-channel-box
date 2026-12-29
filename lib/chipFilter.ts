export interface ChipDay {
  date: string;
  foreignTx?: number | null;
  retailMtxNet?: number | null;
  retailMtxLong?: number | null;
  retailMtxShort?: number | null;
}

export interface ChipSnapshot {
  foreignFuturesChg: number | null;
  mtxRetailNet: number | null;
  chipConfirmed: boolean;
  date: string | null;
  available: boolean;
}

function retailNet(day: ChipDay): number | null {
  if (day.retailMtxNet != null && Number.isFinite(day.retailMtxNet)) return day.retailMtxNet;
  if (day.retailMtxLong != null && day.retailMtxShort != null) return day.retailMtxLong - day.retailMtxShort;
  return null;
}

/**
 * Use the latest published trading day strictly before the bar's trade date.
 * Night bars belong to the next trade date, and that day's TAIFEX row is not out yet,
 * so fall back to the newest row already published. Never use the trade date itself.
 */
export function chipFromHistory(days: ChipDay[], tradeDate: string): ChipSnapshot {
  const ordered = [...days].filter((day) => day.date < tradeDate).sort((a, b) => a.date.localeCompare(b.date));
  const day = ordered.at(-1) ?? null;
  if (!day) {
    return { foreignFuturesChg: null, mtxRetailNet: null, chipConfirmed: false, date: null, available: false };
  }
  const date = day.date;
  const prior = ordered.length >= 2 ? ordered.at(-2) ?? null : null;
  const foreignNow = day.foreignTx;
  const foreignPrev = prior?.foreignTx;
  const foreignFuturesChg = foreignNow != null && foreignPrev != null ? foreignNow - foreignPrev : null;
  const mtxRetailNet = retailNet(day);
  const foreignOk = foreignFuturesChg != null && foreignFuturesChg > 0;
  const retailOk = mtxRetailNet != null && mtxRetailNet < 0;
  if (foreignOk || retailOk) {
    return { foreignFuturesChg, mtxRetailNet, chipConfirmed: true, date, available: true };
  }
  // One missing leg can still be the confirming leg, so an incomplete row does not block.
  if (foreignFuturesChg == null || mtxRetailNet == null) {
    return { foreignFuturesChg, mtxRetailNet, chipConfirmed: false, date, available: false };
  }
  return { foreignFuturesChg, mtxRetailNet, chipConfirmed: false, date, available: true };
}
