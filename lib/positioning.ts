import { isTradingDay, nextTradingDay } from "./time";

export type Light = "green" | "grey" | "red" | "amber";

export interface PositioningDay {
  date: string;
  foreignEq: number | null;
  callNetAmt: number | null;
  putNetAmt: number | null;
  bias: number | null;
  dealerEq?: number | null;
  retailMtxLong?: number | null;
  retailMtxShort?: number | null;
  retailMtxNet?: number | null;
  retailTmfLong?: number | null;
  retailTmfShort?: number | null;
  retailTmfRatio?: number | null;
  foreignTx?: number | null;
  foreignMtx?: number | null;
  foreignTmf?: number | null;
  trustTx?: number | null;
  trustMtx?: number | null;
  trustTmf?: number | null;
  dealerTx?: number | null;
  dealerMtx?: number | null;
  dealerTmf?: number | null;
  foreignCallAmt?: number | null;
  foreignPutAmt?: number | null;
  trustCallAmt?: number | null;
  trustPutAmt?: number | null;
  dealerCallAmt?: number | null;
  dealerPutAmt?: number | null;
  pcrOi?: number | null;
  pcrVol?: number | null;
  mtxOi?: number | null;
  tmfOi?: number | null;
  txOi?: number | null;
  night?: NightQuote[];
  strikes?: StrikeOi[];
  nightEvening?: string;
  nightForeignTx?: number | null;
  nightForeignMtx?: number | null;
  nightForeignTmf?: number | null;
  nightTrustEq?: number | null;
  nightDealerEq?: number | null;
  nightForeignCall?: number | null;
  nightForeignPut?: number | null;
  nightClose?: number | null;
  prevDayClose?: number | null;
  dayForeignEq?: number | null;
  dayClose?: number | null;
  foreignTxTrade?: number | null;
  foreignMtxTrade?: number | null;
  foreignTmfTrade?: number | null;
}

export interface NightQuote {
  contract: string;
  month: string;
  open: number | null;
  high: number | null;
  low: number | null;
  close: number | null;
  volume: number | null;
  change: number | null;
}

export interface StrikeOi {
  month: string;
  strike: number;
  callPut: string;
  oi: number;
  close: number | null;
}

export interface SignalLight {
  id: "options" | "futures" | "settlement";
  title: string;
  light: Light;
  value: string;
  detail: string;
  explain: string;
}

export function thirdWednesday(year: number, month: number): string {
  const first = new Date(Date.UTC(year, month - 1, 1));
  const weekday = first.getUTCDay();
  const offset = (3 - weekday + 7) % 7;
  const day = 1 + offset + 14;
  return `${year}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
}

/** TX last trading day is the third Wednesday, postponed to the next trading day when that Wednesday is closed. */
export function monthlySettlementDate(year: number, month: number): string {
  const scheduled = thirdWednesday(year, month);
  return isTradingDay(scheduled) ? scheduled : nextTradingDay(scheduled);
}

export function settlementOnOrBefore(ymd: string): string {
  const year = Number(ymd.slice(0, 4));
  const month = Number(ymd.slice(5, 7));
  const thisMonth = monthlySettlementDate(year, month);
  if (thisMonth <= ymd) return thisMonth;
  const prevMonth = month === 1 ? 12 : month - 1;
  const prevYear = month === 1 ? year - 1 : year;
  return monthlySettlementDate(prevYear, prevMonth);
}

export function tradingDaysAfter(settle: string, ymd: string): number {
  if (ymd <= settle) return 0;
  let cursor = settle;
  let days = 0;
  while (cursor < ymd) {
    cursor = nextTradingDay(cursor);
    days += 1;
    if (days > 40) break;
  }
  return days;
}

export function optionsBias(callNetAmt: number, putNetAmt: number): number {
  return callNetAmt - putNetAmt;
}

export function foreignEquivalent(tx: number, mtx: number, tmf: number): number {
  return tx + mtx / 4 + tmf / 20;
}

export function percentileBelow(history: number[], value: number): number | null {
  if (history.length < 100) return null;
  const window = history.slice(-250);
  return window.filter((item) => item < value).length / window.length;
}

export function optionsLight(bias: number | null, change5: number | null): Light {
  if (bias == null || change5 == null) return "grey";
  if (bias > 0 || change5 > 0) return "green";
  if (bias < 0 && change5 < 0) return "red";
  return "grey";
}

export function futuresLight(percentile: number | null): Light {
  if (percentile == null) return "grey";
  return percentile >= 0.5 ? "green" : "red";
}

export function settlementLight(daysAfter: number): Light {
  return daysAfter >= 1 && daysAfter <= 5 ? "amber" : "grey";
}

export function retailRatio(longOi: number | null | undefined, shortOi: number | null | undefined): number | null {
  if (longOi == null || shortOi == null || shortOi === 0) return null;
  return longOi / shortOi;
}
