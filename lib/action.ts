import { analyze, channelBounds } from "./analysis";
import { DEFAULT_PARAMS } from "./defaults";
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

export interface ActionContext {
  settlementWeek: boolean;
  optionsBias: number | null;
  sizeNote: string;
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
}

export interface HeldAction {
  state: ActionState;
  reason: string;
}

interface Frame {
  bars: Bar[];
  analysis: AnalysisResult;
}

function activeChannel(analysis: AnalysisResult): ChannelLine | null {
  if (!analysis.channels.length) return null;
  return analysis.channels.find((channel) => channel.direction === analysis.direction) ?? analysis.channels[0];
}

function activeBox(analysis: AnalysisResult, asOf: number): BoxZone | null {
  return [...analysis.boxes].reverse().find((box) => (box.kind === "range" || box.kind === "pullback") && box.i2 >= asOf - 12) ?? null;
}

function levels(frame: Frame): { support: number | null; resistance: number | null; mid: number | null; lower: number | null; upper: number | null } {
  const asOf = frame.bars.length - 1;
  const channel = activeChannel(frame.analysis);
  const box = activeBox(frame.analysis, asOf);
  if (channel) {
    const bounds = channelBounds(channel, asOf);
    return { support: bounds.lower, resistance: bounds.upper, mid: (bounds.lower + bounds.upper) / 2, lower: bounds.lower, upper: bounds.upper };
  }
  if (box) return { support: box.bottom, resistance: box.top, mid: (box.top + box.bottom) / 2, lower: box.bottom, upper: box.top };
  return { support: frame.analysis.situation.support, resistance: frame.analysis.situation.resistance, mid: null, lower: null, upper: null };
}

function brokeDown(frame: Frame): boolean {
  const asOf = frame.bars.length - 1;
  const close = frame.bars[asOf]?.close;
  if (close == null) return false;
  const atr = frame.analysis.atr || 1;
  const br = DEFAULT_PARAMS.breakM * atr;
  const channel = activeChannel(frame.analysis);
  if (channel && close < channelBounds(channel, asOf).lower - br) return true;
  const box = activeBox(frame.analysis, asOf);
  return Boolean(box && close < box.bottom - br);
}

function nearEdge(frame: Frame, edge: "support" | "resistance"): boolean {
  const asOf = frame.bars.length - 1;
  const bar = frame.bars[asOf];
  if (!bar) return false;
  const atr = frame.analysis.atr || 1;
  const lv = levels(frame);
  const price = edge === "support" ? lv.support : lv.resistance;
  if (price == null) return false;
  const tol = DEFAULT_PARAMS.touchTolAtr * atr;
  if (edge === "support") {
    const above = bar.close - price;
    return bar.low <= price + tol || (above >= -tol && above <= 0.5 * atr);
  }
  const below = price - bar.close;
  return bar.high >= price - tol || (below >= -tol && below <= 0.5 * atr);
}

function newlyConfirmedPivot(frame: Frame): boolean {
  const asOf = frame.bars.length - 1;
  return frame.analysis.swings.some((swing) => swing.confirmIndex === asOf && !swing.excluded);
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
  if (!bullish) return { confirmed: false, detail: "已靠近支撐，但最新 5 分還不是收紅確認。" };
  return { confirmed: false, detail: "5 分收紅，但收盤還沒站回支撐。" };
}

function round(n: number | null): number | null {
  return n == null || !Number.isFinite(n) ? null : Math.round(n);
}

export function decideAction(input: {
  daily: Frame;
  hourly: Frame;
  fast: Frame;
  settlementWeek: boolean;
  optionsBias: number | null;
  staleWarning: string | null;
  computedAt?: string;
  session?: "full" | "day";
}): MarketAction {
  const dailyBreak = brokeDown(input.daily);
  const hourlyBreak = brokeDown(input.hourly);
  const dailyChannel = activeChannel(input.daily.analysis);
  const hourlyChannel = activeChannel(input.hourly.analysis);
  let regime: MarketAction["direction"]["regime"] = "box";
  if (dailyBreak) regime = "break-down";
  else if (dailyChannel?.direction === "down" || (!dailyChannel && hourlyChannel?.direction === "down")) regime = "down";
  else if (dailyChannel?.direction === "up" || input.daily.analysis.direction === "up") regime = "up";
  else if (activeBox(input.daily.analysis, input.daily.bars.length - 1)) regime = "box";
  else if (hourlyChannel?.direction === "up") regime = "up";

  const hourlyLevels = levels(input.hourly);
  const dailyLevels = levels(input.daily);
  const support = hourlyLevels.support ?? dailyLevels.support;
  const resistance = hourlyLevels.resistance ?? dailyLevels.resistance;
  const mid = hourlyLevels.mid ?? dailyLevels.mid;
  const atr = input.hourly.analysis.atr || input.daily.analysis.atr || 1;
  const last = input.fast.bars.at(-1)?.close ?? input.hourly.bars.at(-1)?.close ?? null;
  const stop = support == null ? null : support - DEFAULT_PARAMS.breakM * atr;
  const target1 = regime === "down" ? mid : mid;
  const target2 = regime === "down" ? mid : resistance;

  const nearSupport = nearEdge(input.hourly, "support");
  const nearResistance = nearEdge(input.hourly, "resistance");
  const dailyEdge = nearEdge(input.daily, "support") || nearEdge(input.daily, "resistance");
  const location: MarketAction["location"] = nearSupport ? "near-support" : nearResistance ? "near-resistance" : "mid";
  const trigger = bullishConfirm(input.fast.bars, support, atr);
  const pivotTurn = newlyConfirmedPivot(input.hourly) || newlyConfirmedPivot(input.daily);
  const edgeTurn = (nearSupport || nearResistance || dailyEdge) && trigger.confirmed;
  const turning: MarketAction["turning"] = dailyBreak || hourlyBreak ? "轉弱" : edgeTurn || pivotTurn ? "可能轉折" : null;

  const biasNegative = input.optionsBias != null && input.optionsBias < 0;
  const reduce = regime === "down" || input.settlementWeek || biasNegative;
  let size: MarketAction["size"] = reduce ? "half" : "full";
  const sizeBits: string[] = [];
  if (regime === "down") sizeBits.push("下降軌道，只看到中線並減半");
  if (input.settlementWeek) sizeBits.push("月結算後一週，減碼");
  if (biasNegative) sizeBits.push("外資選擇權偏多為負，減碼");
  const sizeNote = sizeBits.join("；") || "方向與籌碼沒有要求減碼。";

  let state: ActionState = "觀望";
  let reason = "價格不在支撐附近，也還沒有確認K棒。";
  if (regime === "break-down") {
    state = "不做新多單";
    size = "none";
    reason = "日K收盤跌破下軌或框底，先不做新的多單。";
  } else if (turning === "轉弱") {
    state = "不做新多單";
    size = "none";
    reason = "60 分收盤跌破軌道或框底，先不做新的多單。";
  } else if (last != null && stop != null && last <= stop) {
    state = "出場/停損";
    size = "none";
    reason = `價格 ${last.toFixed(0)} 已到停損參考 ${stop.toFixed(0)}。`;
  } else if (last != null && target1 != null && last >= target1 && !nearSupport) {
    state = "到目標減碼";
    reason = regime === "down" ? `下降軌道裡多單先看到中線 ${target1.toFixed(0)}。` : `價格已到第一目標中線 ${target1.toFixed(0)}。`;
  } else if (nearSupport && trigger.confirmed) {
    state = "可進場做多";
    reason = `${trigger.detail}${size === "half" ? " 這次建議半倉。" : " 這次建議全倉。"}`;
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

  const asOfBar = input.fast.bars.at(-1) ?? input.hourly.bars.at(-1);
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
      daily: input.daily.analysis.state.label,
      hourly: input.hourly.analysis.state.label,
      regime,
    },
    location,
    trigger,
    context: { settlementWeek: input.settlementWeek, optionsBias: input.optionsBias, sizeNote },
    stale: Boolean(input.staleWarning),
    staleWarning: input.staleWarning,
    computedAt: input.computedAt ?? new Date().toISOString(),
    asOf: asOfBar ? asOfBar.tradeDate : null,
    session: input.session ?? "full",
    disclaimer: "不是投資建議。",
  };
}

export function tailorHeldAction(action: MarketAction, last: number | null, held: boolean): HeldAction {
  if (!held) return { state: action.state, reason: action.reason };
  if (action.turning === "轉弱" || (last != null && action.prices.stop != null && last <= action.prices.stop)) {
    return { state: "出場/停損", reason: "持有中的多單已碰到停損或轉弱條件。" };
  }
  if (last != null && action.prices.target1 != null && last >= action.prices.target1) {
    return { state: "到目標減碼", reason: `持有中的多單已到第一目標 ${action.prices.target1}。` };
  }
  return { state: "持有續抱", reason: "持有中的多單還沒到停損或第一目標。" };
}

export function analyzeFrame(bars: Bar[], timeframe: "5m" | "60m" | "1d", live: boolean, showGaps: boolean): Frame {
  return { bars, analysis: analyze(bars, "wick", DEFAULT_PARAMS, timeframe, live, showGaps, false) };
}
