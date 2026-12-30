import { analyze, channelBounds } from "./analysis";
import { DEFAULT_PARAMS } from "./defaults";
import { deductBlockNote, downRegimeReleaseClose, maDeductNeedClose } from "./maZones";
import { addDays, taipeiParts, taipeiUnix } from "./time";
import type { AnalysisResult, Bar, BoxZone, ChannelLine } from "./types";

export type ActionState =
  | "觀望"
  | "準備做多（接近支撐，等確認K棒）"
  | "可進場做多"
  | "持有續抱"
  | "到目標減碼"
  | "出場/停損"
  | "不做新多單";

export interface ActionPrices {
  last: number | null;
  support: number | null;
  resistance: number | null;
  stop: number | null;
  target1: number | null;
  target2: number | null;
}

export interface ActionChip {
  foreignFuturesChg: number | null;
  mtxRetailNet: number | null;
  chipConfirmed: boolean;
  date: string | null;
}

export interface ActionDeduct {
  ma20Bullish: boolean;
  ma60Bullish: boolean;
  ma20Deducts: number[];
  ma60Deducts: number[];
  ma60NeedClose: number | null;
  downReleaseClose: number | null;
  blockNote: string | null;
}

export interface ActionContext {
  settlementWeek: boolean;
  optionsBias: number | null;
  sizeNote: string;
  chip: ActionChip;
  deduct: ActionDeduct;
}

export interface ChipDecision {
  foreignFuturesChg: number | null;
  mtxRetailNet: number | null;
  chipConfirmed: boolean;
  date: string | null;
  available: boolean;
}

export interface MarketAction {
  state: ActionState;
  stateKey: string;
  hash: string;
  reason: string;
  size: "full" | "half" | "none";
  turning: "可能轉折" | "轉弱" | null;
  prices: ActionPrices;
  direction: { daily: string; hourly: string; regime: "up" | "down" | "box" | "break-down" };
  location: "near-support" | "mid" | "near-resistance";
  trigger: { confirmed: boolean; detail: string };
  context: ActionContext;
  stale: boolean;
  staleWarning: string | null;
  computedAt: string;
  asOf: string | null;
  session: "full" | "day";
  disclaimer: string;
  basedOnBarClose: string | null;
}

export interface HeldAction {
  state: ActionState;
  reason: string;
  stop: number | null;
}

interface Frame {
  bars: Bar[];
  analysis: AnalysisResult;
}

/** Half an ATR. A rail set entirely beyond this distance from the last price is not usable. */
const LEVEL_GUARD_ATR = 0.5;

function channelHolds(channel: ChannelLine, asOf: number, close: number, atr: number): boolean {
  const bounds = channelBounds(channel, asOf);
  const tol = DEFAULT_PARAMS.touchTolAtr * (atr || 1);
  return close >= bounds.lower - tol && close <= bounds.upper + tol;
}

function activeChannel(frame: Frame): ChannelLine | null {
  const analysis = frame.analysis;
  if (!analysis.channels.length) return null;
  const asOf = frame.bars.length - 1;
  const close = frame.bars[asOf]?.close;
  if (close == null) return analysis.channels.find((channel) => channel.direction === analysis.direction) ?? analysis.channels[0];
  // Only a channel that still holds the close can set the long reference. Prefer the nearest support.
  let best: ChannelLine | null = null;
  let bestSupport = -Infinity;
  for (const channel of analysis.channels) {
    if (!channelHolds(channel, asOf, close, analysis.atr)) continue;
    const support = channelBounds(channel, asOf).lower;
    if (support > bestSupport) {
      best = channel;
      bestSupport = support;
    }
  }
  if (best) return best;
  // A close that has just lost the lower rail still belongs to that channel for the break and stop rules.
  const atr = analysis.atr || 1;
  for (const channel of analysis.channels) {
    const support = channelBounds(channel, asOf).lower;
    if (close < support && support - close <= 3 * atr && support > bestSupport) {
      best = channel;
      bestSupport = support;
    }
  }
  return best;
}

/** A target below the last price is usable only while the closed bar is still inside the active channel or box. */
function targetStillUsable(frame: Frame, last: number, target: number): boolean {
  if (target >= last) return true;
  const asOf = frame.bars.length - 1;
  const close = frame.bars[asOf]?.close;
  if (close == null) return false;
  const channel = activeChannel(frame);
  if (channel) return channelHolds(channel, asOf, close, frame.analysis.atr);
  const box = containingBox(frame);
  if (!box) return false;
  const tol = DEFAULT_PARAMS.touchTolAtr * (frame.analysis.atr || 1);
  return close >= box.bottom - tol && close <= box.top + tol;
}

function levelsOffPrice(
  last: number | null,
  support: number | null,
  resistance: number | null,
  target: number | null,
  atr: number,
): boolean {
  if (last == null || support == null || resistance == null || target == null || !(atr > 0)) return false;
  const band = LEVEL_GUARD_ATR * atr;
  const allBelow = last - support > band && last - resistance > band && last - target > band;
  const allAbove = support - last > band && resistance - last > band && target - last > band;
  return allBelow || allAbove;
}

function activeBox(analysis: AnalysisResult, asOf: number): BoxZone | null {
  return [...analysis.boxes].reverse().find((box) => (box.kind === "range" || box.kind === "pullback") && box.i2 >= asOf - 12) ?? null;
}

function containingBox(frame: Frame): BoxZone | null {
  const asOf = frame.bars.length - 1;
  const close = frame.bars[asOf]?.close;
  if (close == null) return null;
  const tol = DEFAULT_PARAMS.touchTolAtr * (frame.analysis.atr || 1);
  const recent = frame.analysis.boxes.filter((box) => {
    if (box.kind !== "range" && box.kind !== "pullback" && box.kind !== "force" && box.kind !== "gap") return false;
    if (box.i2 < asOf - 12) return false;
    return close >= box.bottom - tol && close <= box.top + tol;
  });
  if (!recent.length) return null;
  return recent.reduce((best, box) => (box.bottom > best.bottom ? box : best));
}

function levels(frame: Frame): { support: number | null; resistance: number | null; mid: number | null; lower: number | null; upper: number | null } {
  const asOf = frame.bars.length - 1;
  const channel = activeChannel(frame);
  if (channel) {
    const bounds = channelBounds(channel, asOf);
    return { support: bounds.lower, resistance: bounds.upper, mid: (bounds.lower + bounds.upper) / 2, lower: bounds.lower, upper: bounds.upper };
  }
  const box = containingBox(frame) ?? activeBox(frame.analysis, asOf);
  if (box) return { support: box.bottom, resistance: box.top, mid: (box.top + box.bottom) / 2, lower: box.bottom, upper: box.top };
  return { support: null, resistance: null, mid: null, lower: null, upper: null };
}

function brokeDown(frame: Frame): boolean {
  const asOf = frame.bars.length - 1;
  const close = frame.bars[asOf]?.close;
  if (close == null) return false;
  const atr = frame.analysis.atr || 1;
  const br = DEFAULT_PARAMS.breakM * atr;
  const channel = activeChannel(frame)
    ?? frame.analysis.channels.find((item) => item.direction === frame.analysis.direction)
    ?? frame.analysis.channels[0]
    ?? null;
  if (channel && close < channelBounds(channel, asOf).lower - br) return true;
  const box = containingBox(frame) ?? activeBox(frame.analysis, asOf);
  return Boolean(box && close < box.bottom - br);
}

function nearEdge(
  frame: Frame,
  edge: "support" | "resistance",
  last: number | null,
  atr: number,
  fastBar: Bar | null,
): boolean {
  const bar = frame.bars.at(-1);
  if (!bar || last == null || !(atr > 0)) return false;
  const lv = levels(frame);
  const price = edge === "support" ? lv.support : lv.resistance;
  if (price == null) return false;
  const tol = DEFAULT_PARAMS.touchTolAtr * atr;
  const band = 0.5 * atr;
  if (edge === "support") {
    if (last > price + band) return false;
    const closeNear = bar.close >= price - tol && bar.close <= price + band;
    const fastNear = fastBar != null
      && fastBar.close <= price + band
      && (fastBar.low <= price + tol || Math.abs(fastBar.close - price) <= tol);
    return closeNear || fastNear;
  }
  if (last < price - band) return false;
  const closeNear = bar.close <= price + tol && bar.close >= price - band;
  const fastNear = fastBar != null
    && fastBar.close >= price - band
    && (fastBar.high >= price - tol || Math.abs(fastBar.close - price) <= tol);
  return closeNear || fastNear;
}

function newlyConfirmedPivot(frame: Frame): boolean {
  const asOf = frame.bars.length - 1;
  return frame.analysis.swings.some((swing) => swing.confirmIndex === asOf && !swing.excluded);
}

/** Session close in Taipei. Day ends 13:45; night ends 05:00 the next morning. */
export function sessionEndUnix(bar: Bar): number {
  if (bar.session === "day") return taipeiUnix(bar.tradeDate, "134500");
  const parts = taipeiParts(new Date(bar.time * 1000));
  const endYmd = parts.hour >= 15 ? addDays(parts.ymd, 1) : parts.ymd;
  return taipeiUnix(endYmd, "050000");
}

/** A bar is complete only when its end time is at or before now. Day 60m bars end 09:45, 10:45, …, 13:45. */
export function barEndUnix(bar: Bar, timeframe: "5m" | "60m" | "1d"): number {
  if (timeframe === "1d") return sessionEndUnix(bar);
  const span = timeframe === "5m" ? 5 * 60 : 60 * 60;
  return Math.min(bar.time + span, sessionEndUnix(bar));
}

export function completedBars(bars: Bar[], timeframe: "5m" | "60m" | "1d", nowSec: number): Bar[] {
  return bars.filter((bar) => barEndUnix(bar, timeframe) <= nowSec);
}

function closedFrame(frame: Frame, timeframe: "5m" | "60m" | "1d", nowSec: number): Frame {
  const bars = completedBars(frame.bars, timeframe, nowSec);
  if (bars.length === frame.bars.length) return frame;
  return { bars, analysis: frame.analysis };
}

function bullishConfirm(bars: Bar[], support: number | null, atr: number): { confirmed: boolean; detail: string } {
  const last = bars.at(-1);
  if (!last) return { confirmed: false, detail: "沒有 5 分 K。" };
  const recent = bars.slice(-6);
  const touched = support == null ? false : recent.some((bar) => bar.low <= support + 0.5 * atr);
  const bullish = last.close > last.open;
  if (touched && bullish && (support == null || last.close >= support)) {
    return { confirmed: true, detail: `5 分收紅 ${last.close.toFixed(0)}，且靠近支撐後收回。` };
  }
  if (!touched) return { confirmed: false, detail: "5 分尚未靠近支撐區。" };
  if (!bullish) return { confirmed: false, detail: "已靠近支撐，但最近一根已收完的 5 分還不是收紅確認。" };
  return { confirmed: false, detail: "5 分收紅，但收盤還沒站回支撐。" };
}

function round(n: number | null): number | null {
  return n == null || !Number.isFinite(n) ? null : Math.round(n);
}

/** Next five closes that drop out of the N-day average, starting at dailyBars[t-N+1]. */
export function maDeducts(bars: Bar[], length: number): number[] {
  const t = bars.length - 1;
  if (t < 0 || bars.length < length) return [];
  const out: number[] = [];
  for (let step = 1; step <= 5; step++) {
    const index = t - length + step;
    if (index < 0 || index > t) return [];
    out.push(bars[index].close);
  }
  return out;
}

export function maDeductBullish(bars: Bar[], length: number): boolean {
  const deducts = maDeducts(bars, length);
  const close = bars.at(-1)?.close;
  if (deducts.length !== 5 || close == null) return false;
  return deducts.filter((value) => value < close).length >= 4;
}

function chipBlocks(chip: ChipDecision | undefined): "block" | "missing" | "pass" {
  if (!chip || !chip.available) return "missing";
  return chip.chipConfirmed ? "pass" : "block";
}

export function decideAction(input: {
  daily: Frame;
  hourly: Frame;
  fast: Frame;
  settlementWeek: boolean;
  optionsBias: number | null;
  staleWarning: string | null;
  stale?: boolean;
  computedAt?: string;
  session?: "full" | "day";
  now?: number;
  liveLast?: number | null;
  liveLow?: number | null;
  chip?: ChipDecision;
}): MarketAction {
  const nowSec = input.now ?? Math.floor((input.computedAt ? Date.parse(input.computedAt) : Date.now()) / 1000);
  const daily = closedFrame(input.daily, "1d", nowSec);
  const hourly = closedFrame(input.hourly, "60m", nowSec);
  const fast = closedFrame(input.fast, "5m", nowSec);
  const dailyBreak = brokeDown(daily);
  const hourlyBreak = brokeDown(hourly);
  const dailyChannel = activeChannel(daily);
  const hourlyChannel = activeChannel(hourly);
  let regime: MarketAction["direction"]["regime"] = "box";
  if (dailyBreak) regime = "break-down";
  else if (dailyChannel?.direction === "down" || (!dailyChannel && hourlyChannel?.direction === "down")) regime = "down";
  else if (dailyChannel?.direction === "up" || daily.analysis.direction === "up") regime = "up";
  else if (activeBox(daily.analysis, daily.bars.length - 1)) regime = "box";
  else if (hourlyChannel?.direction === "up") regime = "up";

  const hourlyLevels = levels(hourly);
  const support = hourlyLevels.support;
  const resistance = hourlyLevels.resistance;
  const mid = hourlyLevels.mid;
  const atr = hourly.analysis.atr || daily.analysis.atr || 1;
  const closedFast = fast.bars.at(-1)?.close ?? null;
  const last = input.liveLast ?? input.fast.bars.at(-1)?.close ?? hourly.bars.at(-1)?.close ?? null;
  const stop = support == null ? null : support - DEFAULT_PARAMS.breakM * atr;
  const hardStop = stop == null ? null : stop - atr;
  const target1 = regime === "down" ? mid : mid;
  const target2 = regime === "down" ? mid : resistance;

  const closedFastBar = fast.bars.at(-1) ?? null;
  const nearSupport = nearEdge(hourly, "support", last, atr, closedFastBar);
  const nearResistance = nearEdge(hourly, "resistance", last, atr, closedFastBar);
  const dailyAtr = daily.analysis.atr || atr;
  const dailyEdge = nearEdge(daily, "support", last, dailyAtr, null) || nearEdge(daily, "resistance", last, dailyAtr, null);
  const location: MarketAction["location"] = nearSupport ? "near-support" : nearResistance ? "near-resistance" : "mid";
  const trigger = bullishConfirm(fast.bars, support, atr);
  const pivotTurn = newlyConfirmedPivot(hourly) || newlyConfirmedPivot(daily);
  const edgeTurn = (nearSupport || nearResistance || dailyEdge) && trigger.confirmed;
  const turning: MarketAction["turning"] = dailyBreak || hourlyBreak ? "轉弱" : edgeTurn || pivotTurn ? "可能轉折" : null;
  const hardStopHit = hardStop != null && ((last != null && last <= hardStop) || (input.liveLow != null && input.liveLow <= hardStop));
  const closedStopHit = closedFast != null && stop != null && closedFast <= stop;

  const biasNegative = input.optionsBias != null && input.optionsBias < 0;
  const ma20Deducts = maDeducts(daily.bars, 20);
  const ma60Deducts = maDeducts(daily.bars, 60);
  const ma20Bullish = maDeductBullish(daily.bars, 20);
  const ma60Bullish = maDeductBullish(daily.bars, 60);
  const ma60NeedClose = maDeductNeedClose(daily.bars, 60);
  const downChannel = dailyChannel?.direction === "down"
    ? dailyChannel
    : daily.analysis.channels.find((channel) => channel.direction === "down") ?? null;
  const downReleaseClose = downChannel
    ? downRegimeReleaseClose(channelBounds(downChannel, daily.bars.length - 1).upper, dailyAtr, DEFAULT_PARAMS.breakM)
    : null;
  const downFull = ma20Bullish && input.optionsBias != null && input.optionsBias >= 0 && !input.settlementWeek;
  const reduce = regime === "down" ? !downFull : input.settlementWeek || biasNegative;
  let size: MarketAction["size"] = reduce ? "half" : "full";
  const sizeBits: string[] = [];
  if (regime === "down" && downFull) sizeBits.push("下降軌道，20 日扣抵翻多且選擇權偏多不為負，恢復全倉");
  else if (regime === "down") sizeBits.push("下降軌道，只看到中線並減半");
  if (input.settlementWeek) sizeBits.push("月結算後一週，減碼");
  if (biasNegative) sizeBits.push("外資選擇權偏多為負，減碼");
  const sizeNote = sizeBits.join("；") || "方向與籌碼沒有要求減碼。";
  const chip = input.chip;
  const chipGate = chipBlocks(chip);

  let state: ActionState = "觀望";
  let reason = "價格不在支撐附近，也還沒有確認K棒。";
  if (regime === "break-down") {
    state = "不做新多單";
    size = "none";
    reason = "已收完的日K收盤跌破下軌或框底，先不做新的多單。";
  } else if (turning === "轉弱") {
    state = "不做新多單";
    size = "none";
    reason = "已收完的 60 分 K 收盤跌破軌道或框底，先不做新的多單。這根之後若盤中回到軌道內也不改口，要等下一根已收完的 60 分 K 收回軌道或框內。";
  } else if (hardStopHit) {
    state = "出場/停損";
    size = "none";
    reason = `盤中硬停損：這根還沒收完的 K 棒已超過停損參考 ${stop!.toFixed(0)} 達 1 倍 ATR。這根收完前不因價格彈回就改口。`;
  } else if (closedStopHit) {
    state = "出場/停損";
    size = "none";
    reason = `已收完的 5 分收盤 ${closedFast!.toFixed(0)} 已到停損參考 ${stop!.toFixed(0)}。`;
  } else if (last != null && target1 != null && last >= target1 && !nearSupport && targetStillUsable(hourly, last, target1)) {
    state = "到目標減碼";
    reason = regime === "down"
      ? `下降軌道裡多單先看到中線 ${target1.toFixed(0)}。`
      : `已達第一目標中線，建議先平倉 50%，剩餘 50% 停損上移至進場價（保本），續看上軌 ${target2 == null ? "" : target2.toFixed(0)}`;
  } else if (regime === "down" && !ma60Bullish) {
    state = "不做新多單";
    size = "none";
    reason = "日K下降軌道且 60 日均線扣抵值未翻多，不做新多單";
  } else if (nearSupport && trigger.confirmed && chipGate === "block") {
    state = "觀望";
    size = "none";
    reason = "價格靠近支撐並收紅，但昨日外資期貨未增且小台散戶未偏空，籌碼未配合先觀望";
  } else if (nearSupport && trigger.confirmed) {
    state = "可進場做多";
    reason = `${trigger.detail}${size === "half" ? " 這次建議半倉。" : " 這次建議全倉。"}${chipGate === "missing" ? " 籌碼資料缺。" : ""}`;
  } else if (nearSupport) {
    state = "準備做多（接近支撐，等確認K棒）";
    reason = trigger.detail;
  } else if (regime === "up" || regime === "box") {
    state = "持有續抱";
    reason = "方向仍允許做多，價格在支撐與第一目標之間。";
  } else {
    state = "觀望";
    reason = regime === "down"
      ? "日K是下降軌道，價格還沒回到 60 分支撐，先觀望；若做多也只看到中線並用半倉。"
      : "價格不在支撐附近，也還沒有確認K棒。";
  }

  const railsUnusable = support == null || resistance == null || target1 == null
    || levelsOffPrice(last, support, resistance, target1, atr)
    || (last != null && resistance != null && last > resistance + LEVEL_GUARD_ATR * atr);
  const breakBlock = regime === "break-down" || turning === "轉弱";
  if (railsUnusable && state !== "出場/停損" && !breakBlock) {
    state = "觀望";
    size = "none";
    reason = "軌道位置不可用，先不給進出場判斷。";
  }

  const asOfBar = input.fast.bars.at(-1) ?? input.hourly.bars.at(-1) ?? fast.bars.at(-1) ?? hourly.bars.at(-1);
  const closedEnds = [
    fast.bars.at(-1) ? barEndUnix(fast.bars.at(-1)!, "5m") : null,
    hourly.bars.at(-1) ? barEndUnix(hourly.bars.at(-1)!, "60m") : null,
  ].filter((value): value is number => value != null);
  const basedOnBarClose = closedEnds.length ? new Date(Math.max(...closedEnds) * 1000).toISOString() : null;
  const prices: ActionPrices = {
    last: round(last),
    support: round(support),
    resistance: round(resistance),
    stop: round(stop),
    target1: round(target1),
    target2: round(target2),
  };
  const stateKey = [state, size, turning ?? "", prices.support, prices.stop, prices.target1, prices.target2].join("|");
  let hashNum = 2166136261;
  for (let i = 0; i < stateKey.length; i++) hashNum = Math.imul(hashNum ^ stateKey.charCodeAt(i), 16777619);
  return {
    state,
    stateKey,
    hash: (hashNum >>> 0).toString(16),
    reason,
    size,
    turning,
    prices,
    direction: {
      daily: daily.analysis.state.label,
      hourly: hourly.analysis.state.label,
      regime,
    },
    location,
    trigger,
    context: {
      settlementWeek: input.settlementWeek,
      optionsBias: input.optionsBias,
      sizeNote,
      chip: {
        foreignFuturesChg: chip?.foreignFuturesChg ?? null,
        mtxRetailNet: chip?.mtxRetailNet ?? null,
        chipConfirmed: Boolean(chip?.available && chip.chipConfirmed),
        date: chip?.date ?? null,
      },
      deduct: {
        ma20Bullish,
        ma60Bullish,
        ma20Deducts,
        ma60Deducts,
        ma60NeedClose: round(ma60NeedClose),
        downReleaseClose: round(downReleaseClose),
        blockNote: regime === "down" && !ma60Bullish ? deductBlockNote(ma60NeedClose, downReleaseClose) : null,
      },
    },
    stale: input.stale ?? Boolean(input.staleWarning),
    staleWarning: input.staleWarning,
    computedAt: input.computedAt ?? new Date().toISOString(),
    asOf: asOfBar ? asOfBar.tradeDate : null,
    session: input.session ?? "full",
    disclaimer: "不是投資建議。",
    basedOnBarClose,
  };
}

export function tailorHeldAction(action: MarketAction, last: number | null, held: boolean, entry?: number | null): HeldAction {
  const stop = action.prices.stop;
  if (!held) return { state: action.state, reason: action.reason, stop };
  if (action.turning === "轉弱" || (last != null && action.prices.stop != null && last <= action.prices.stop)) {
    return { state: "出場/停損", reason: "持有中的多單已碰到停損或轉弱條件。", stop };
  }
  if (action.reason.includes("軌道位置不可用")) {
    return { state: action.state, reason: action.reason, stop };
  }
  if (last != null && action.prices.target1 != null && last >= action.prices.target1) {
    if (action.direction.regime === "down") {
      return { state: "到目標減碼", reason: `持有中的多單已到第一目標 ${action.prices.target1}。下降軌道看到中線就先全部處理。`, stop };
    }
    const known = entry != null && Number.isFinite(entry);
    const reason = known
      ? `已達第一目標中線，建議先平倉 50%，剩餘 50% 停損上移至進場價（保本），續看上軌 ${action.prices.target2 ?? "上軌"}。保本停損 ${Math.round(entry)}。`
      : `已達第一目標中線，建議先平倉 50%，剩餘 50% 停損上移至進場價（保本），續看上軌 ${action.prices.target2 ?? "上軌"}。進場價未知，請先填進場價才能把停損改成保本。`;
    return { state: "到目標減碼", reason, stop: known ? Math.round(entry) : stop };
  }
  return { state: "持有續抱", reason: "持有中的多單還沒到停損或第一目標。", stop };
}

export function analyzeFrame(bars: Bar[], timeframe: "5m" | "60m" | "1d", live: boolean, showGaps: boolean): Frame {
  // Action needs more than the chart's top three channels. A lower-ranked rail can be the one that still holds price.
  return { bars, analysis: analyze(bars, "wick", { ...DEFAULT_PARAMS, channelCount: 12 }, timeframe, live, showGaps, false) };
}
