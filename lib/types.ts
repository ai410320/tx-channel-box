export type SessionKind = "day" | "night";
/** Chart view. `full` merges night and day. `night` stays available on the API. */
export type MarketSession = SessionKind | "full";
export type Timeframe = "5m" | "60m" | "1d";
export type EdgeMode = "wick" | "body";
export type Direction = "up" | "down" | "range";
export type RuleSet = "original" | "F" | "swing";

export interface Bar {
  /** Unix seconds of the bar start. */
  time: number;
  /** Trading date YYYY-MM-DD. Night bars after midnight keep the session trading date. */
  tradeDate: string;
  session: SessionKind;
  contract: string;
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
}

export interface MinuteBar extends Bar {
  calendarDate: string;
}

export interface NightSummary {
  tradeDate: string;
  contract: string;
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
  retestedSupport: boolean;
  supportPrice: number | null;
  note: string;
}

export interface GapInfo {
  tradeDate: string;
  dayOpen: number;
  prevDayClose: number;
  gap: number;
  nightClose: number | null;
  gapVsNight: number | null;
}

export interface SessionRange {
  tradeDate: string;
  dayHigh: number | null;
  dayLow: number | null;
  nightHigh: number | null;
  nightLow: number | null;
  dayClose: number | null;
  nightClose: number | null;
}

export interface MarketPayload {
  session: MarketSession;
  timeframe: Timeframe;
  bars: Bar[];
  contract: string;
  contractsByDate: Record<string, string>;
  rollDates: string[];
  night: NightSummary | null;
  gap: GapInfo | null;
  sessionRange: SessionRange | null;
  source: string;
  live: boolean;
  liveNote: string;
  updatedAt: string;
  warnings: string[];
}

export interface AnalysisParams {
  /** Pivot confirms only after price reverses by k × ATR. */
  reversalK: number;
  atrLen: number;
  /** Close beyond the rail by more than m × ATR counts as a break. */
  breakM: number;
  wickMult: number;
  nightAnomalyAtr: number;
  touchTolAtr: number;
  overshootAtr: number;
  rangeBars: number;
  rangeAtr: number;
  projectionTol: number;
  channelCount: number;
  parallelSteps: number;
  falseBreakBars: number;
  /** original keeps the close-break stats. F is the win-rate variant. swing is the long-only daily swing. */
  ruleSet: RuleSet;
  /** F stop distance beyond the rail or box edge, in entry-bar ATR. */
  stopAtrK: number;
  /** Round-trip cost in index points for F and the daily swing. */
  costPoints: number;
  /** Daily-swing time stop, in bars. */
  swingTimeBars: number;
}

export interface SwingPoint {
  index: number;
  confirmIndex: number;
  kind: "high" | "low";
  price: number;
  wickPrice: number;
  bodyPrice: number;
  weight: number;
  excluded: boolean;
  reason: string;
}

export interface ChannelLine {
  id: string;
  direction: "up" | "down";
  score: number;
  i1: number;
  p1: number;
  i2: number;
  p2: number;
  slope: number;
  width: number;
  touches: number;
  insideRatio: number;
  note: string;
}

export interface BoxZone {
  id: string;
  kind: "range" | "pullback" | "force" | "projection" | "gap" | "rose";
  label: string;
  i1: number;
  i2: number;
  top: number;
  bottom: number;
  status: "inside" | "breakout" | "breakdown" | "retest" | "false-break" | "projected";
  note: string;
}

export interface Hint {
  id: string;
  index: number;
  price: number;
  side: "long" | "short" | "exit" | "info";
  title: string;
  detail: string;
}

export interface TradeStat {
  entryIndex: number;
  exitIndex: number;
  side: "long" | "short";
  entry: number;
  exit: number;
  pnl: number;
  reason: string;
  setup: string;
}

export interface StatsResult {
  trades: number;
  wins: number;
  losses: number;
  winRate: number | null;
  avgPnl: number | null;
  avgWin: number | null;
  avgLoss: number | null;
  avgGross: number | null;
  avgNet: number | null;
  maxDrawdown: number;
  openTrades: number;
  samples: TradeStat[];
  rules: string[];
  ruleSet: RuleSet;
}

export type MarketStateLabel = "趨勢向上" | "趨勢向下" | "盤整";

export interface MarketState {
  label: MarketStateLabel;
  reason: string;
}

export interface Situation {
  position: string;
  support: number | null;
  supportName: string;
  resistance: number | null;
  resistanceName: string;
  hint: string;
  stop: number | null;
  stopNote: string;
}

export interface AnalysisResult {
  direction: Direction;
  state: MarketState;
  situation: Situation;
  atr: number;
  swings: SwingPoint[];
  channels: ChannelLine[];
  boxes: BoxZone[];
  hints: Hint[];
  forceUnit: number | null;
  oneToOne: string | null;
  timeWave: string | null;
  summary: string[];
  stats: StatsResult;
}
