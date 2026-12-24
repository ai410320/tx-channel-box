import type { AnalysisParams } from "./types";

export const DEFAULT_PARAMS: AnalysisParams = {
  reversalK: 1.5,
  atrLen: 14,
  breakM: 0.5,
  wickMult: 2,
  nightAnomalyAtr: 3,
  touchTolAtr: 0.15,
  overshootAtr: 0.35,
  rangeBars: 6,
  rangeAtr: 1.6,
  projectionTol: 0.2,
  channelCount: 3,
  parallelSteps: 2,
  falseBreakBars: 3,
  ruleSet: "original",
  stopAtrK: 1.5,
  costPoints: 2,
  swingTimeBars: 20,
};

export const PARAM_HELP: { key: keyof AnalysisParams; label: string; hint: string; step: number }[] = [
  { key: "reversalK", label: "轉折確認倍數 k", hint: "價格反向走出至少 k×ATR，轉折才成立。預設 1.5。", step: 0.1 },
  { key: "atrLen", label: "ATR 長度", hint: "平均真實波幅的根數。預設 14。", step: 1 },
  { key: "breakM", label: "破軌倍數 m", hint: "收盤越過軌道超過 m×ATR 才算破軌。影線或未超過的實體不算破。預設 0.5。", step: 0.05 },
  { key: "wickMult", label: "長引線倍數", hint: "引線長於實體的幾倍，且下一根收回，視為超漲超跌或騙線。預設 2。", step: 0.1 },
  { key: "nightAnomalyAtr", label: "夜盤異常振幅（ATR 倍）", hint: "夜盤單根振幅超過此倍數就不當錨點。預設 3。", step: 0.1 },
  { key: "touchTolAtr", label: "觸線容許（ATR 倍）", hint: "靠近軌道或框邊、準備觀察進出的距離。預設 0.15。", step: 0.01 },
  { key: "overshootAtr", label: "超漲超跌幅度（ATR 倍）", hint: "用 ATR 比例取代舊的固定點數。預設 0.35。", step: 0.05 },
  { key: "rangeBars", label: "區間框最少根數", hint: "預設 6。", step: 1 },
  { key: "rangeAtr", label: "區間框最大振幅（ATR 倍）", hint: "預設 1.6。", step: 0.1 },
  { key: "projectionTol", label: "N／1:1 誤差", hint: "兩段力道相差在此比例內視為滿足。預設 0.2。", step: 0.05 },
  { key: "channelCount", label: "候選軌道組數", hint: "畫出評分最高的幾組。預設 3。", step: 1 },
  { key: "parallelSteps", label: "上下再疊幾條平行線", hint: "主通道之外再複製的等距線。預設 2。", step: 1 },
  { key: "falseBreakBars", label: "假突破收回根數", hint: "突破後幾根內收回算假突破。預設 3。", step: 1 },
  { key: "swingTimeBars", label: "短波段時間停損根數", hint: "日K做多短波段持有滿這麼多根仍未出場，就以收盤價平倉。預設 20。", step: 1 },
  { key: "costPoints", label: "來回成本（點）", hint: "F 勝率優先與日K做多短波段每筆來回扣除的點數。預設 2。", step: 1 },
];
