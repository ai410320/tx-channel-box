import assert from "node:assert/strict";
import test from "node:test";
import { decideAction, tailorHeldAction } from "../lib/action";
import { monthlySettlementDate, optionsBias, optionsLight, percentileBelow, tradingDaysAfter } from "../lib/positioning";
import type { AnalysisResult, Bar, ChannelLine } from "../lib/types";

function bar(close: number, index: number, extra: Partial<Bar> = {}): Bar {
  return {
    time: 1_700_000_000 + index * 300,
    tradeDate: "2026-12-24",
    session: "day",
    contract: "202701",
    open: close - 4,
    high: close + 6,
    low: close - 8,
    close,
    volume: 100,
    ...extra,
  };
}

function channel(direction: "up" | "down", lower: number, width: number): ChannelLine {
  return {
    id: "ch",
    direction,
    score: 1,
    i1: 0,
    p1: direction === "up" ? lower : lower + width,
    i2: 20,
    p2: direction === "up" ? lower : lower + width,
    slope: 0,
    width,
    touches: 4,
    insideRatio: 0.8,
    note: "",
  };
}

function analysis(direction: "up" | "down", ch: ChannelLine, atr = 40): AnalysisResult {
  return {
    direction,
    state: { label: direction === "up" ? "趨勢向上" : "趨勢向下", reason: "" },
    situation: {
      position: "",
      support: null,
      supportName: "",
      resistance: null,
      resistanceName: "",
      hint: "",
      stop: null,
      stopNote: "",
    },
    atr,
    swings: [],
    channels: [ch],
    boxes: [],
    hints: [],
    forceUnit: null,
    oneToOne: null,
    timeWave: null,
    summary: [],
    stats: {
      trades: 0,
      wins: 0,
      losses: 0,
      winRate: null,
      avgPnl: null,
      avgWin: null,
      avgLoss: null,
      avgGross: null,
      avgNet: null,
      maxDrawdown: 0,
      openTrades: 0,
      samples: [],
      rules: [],
      ruleSet: "original",
    },
  };
}

function frame(closes: number[], direction: "up" | "down", lower: number, width: number, last?: Partial<Bar>) {
  const bars = closes.map((close, index) => bar(close, index, index === closes.length - 1 ? last : {}));
  return { bars, analysis: analysis(direction, channel(direction, lower, width)) };
}

test("settlement postpones when the third Wednesday is closed", () => {
  assert.equal(monthlySettlementDate(2026, 2), "2026-02-23");
  assert.equal(monthlySettlementDate(2026, 12), "2026-12-16");
  assert.equal(tradingDaysAfter("2026-12-16", "2026-12-28"), 7);
});

test("options bias is call net amount minus put net amount", () => {
  assert.equal(optionsBias(687023, 12914), 674109);
  assert.equal(optionsLight(674109, -120447), "green");
  assert.equal(optionsLight(-10, -4), "red");
  assert.equal(percentileBelow(Array.from({ length: 250 }, (_, i) => i), 21), 21 / 250);
});

test("near support without a bullish 5m bar waits for confirmation", () => {
  const daily = frame(Array(24).fill(38100), "up", 38000, 400);
  const hourly = frame(Array(24).fill(38020), "up", 38000, 400, { low: 38005, close: 38020, open: 38030 });
  const fast = frame(Array(24).fill(38020), "up", 38000, 400, { low: 38002, open: 38030, close: 38018, high: 38032 });
  const action = decideAction({
    daily,
    hourly,
    fast,
    settlementWeek: false,
    optionsBias: 100,
    staleWarning: null,
    computedAt: "2026-12-25T00:00:00.000Z",
  });
  assert.equal(action.state, "準備做多（接近支撐，等確認K棒）");
  assert.equal(action.location, "near-support");
});

test("bullish 5m confirmation near support allows a long", () => {
  const daily = frame(Array(24).fill(38100), "up", 38000, 400);
  const hourly = frame(Array(24).fill(38020), "up", 38000, 400, { low: 38005, close: 38020, open: 38010 });
  const fast = frame(Array(24).fill(38010), "up", 38000, 400, { low: 38002, open: 38008, close: 38024, high: 38028 });
  const action = decideAction({
    daily,
    hourly,
    fast,
    settlementWeek: false,
    optionsBias: 100,
    staleWarning: "期交所下載失敗，目前使用 2026-12-24 前的存檔資料。",
    computedAt: "2026-12-25T00:00:00.000Z",
  });
  assert.equal(action.state, "可進場做多");
  assert.equal(action.size, "full");
  assert.equal(action.turning, "可能轉折");
  assert.equal(action.stale, true);
  assert.equal(action.prices.target1, 38200);
  assert.equal(action.prices.target2, 38400);
  const again = decideAction({
    daily,
    hourly,
    fast,
    settlementWeek: false,
    optionsBias: 100,
    staleWarning: "期交所下載失敗，目前使用 2026-12-24 前的存檔資料。",
    computedAt: "2026-12-25T01:00:00.000Z",
  });
  assert.equal(action.stateKey, again.stateKey);
  assert.equal(action.hash, again.hash);
});

test("descending channel and context modifiers cut size and the second target", () => {
  const daily = frame(Array(24).fill(38020), "down", 38000, 400);
  const hourly = frame(Array(24).fill(38020), "down", 38000, 400, { low: 38005, close: 38020, open: 38010 });
  const fast = frame(Array(24).fill(38010), "down", 38000, 400, { low: 38002, open: 38008, close: 38024, high: 38028 });
  const action = decideAction({
    daily,
    hourly,
    fast,
    settlementWeek: true,
    optionsBias: -20,
    staleWarning: null,
    computedAt: "2026-12-25T00:00:00.000Z",
  });
  assert.equal(action.state, "可進場做多");
  assert.equal(action.size, "half");
  assert.equal(action.prices.target1, 38200);
  assert.equal(action.prices.target2, 38200);
  assert.match(action.context.sizeNote, /下降軌道/);
});

test("daily breakdown blocks new longs and a held position is tailored only in the browser helper", () => {
  const daily = frame(Array(24).fill(37900), "up", 38000, 400, { close: 37900, low: 37890, open: 37940, high: 37950 });
  const hourly = frame(Array(24).fill(38100), "up", 38000, 400);
  const fast = frame(Array(24).fill(38100), "up", 38000, 400);
  const action = decideAction({
    daily,
    hourly,
    fast,
    settlementWeek: false,
    optionsBias: 100,
    staleWarning: null,
    computedAt: "2026-12-25T00:00:00.000Z",
  });
  assert.equal(action.state, "不做新多單");
  assert.equal(action.turning, "轉弱");
  const held = tailorHeldAction(action, 37900, true);
  assert.equal(held.state, "出場/停損");
  assert.equal(action.state, "不做新多單");
});
