import assert from "node:assert/strict";
import test from "node:test";
import { barEndUnix, decideAction, maDeductBullish, maDeducts, tailorHeldAction } from "../lib/action";
import { chipFromHistory } from "../lib/chipFilter";
import { monthlySettlementDate, optionsBias, optionsLight, percentileBelow, tradingDaysAfter } from "../lib/positioning";
import { taipeiUnix } from "../lib/time";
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
  const fast = frame(Array(24).fill(38010), "up", 38000, 400, { low: 38002, open: 38008, close: 38018, high: 38022 });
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
  const dailyCloses = Array(70).fill(38020);
  dailyCloses[69] = 38040;
  const daily = frame(dailyCloses, "down", 38000, 400);
  const hourly = frame(Array(24).fill(38020), "down", 38000, 400, { low: 38005, close: 38020, open: 38010 });
  const fast = frame(Array(24).fill(38010), "down", 38000, 400, { low: 38002, open: 38008, close: 38018, high: 38022 });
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

function timedBar(close: number, time: number, extra: Partial<Bar> = {}): Bar {
  return {
    time,
    tradeDate: "2026-12-28",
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

function timedFrame(closes: number[], start: number, step: number, direction: "up" | "down", lower: number, width: number, last?: Partial<Bar>) {
  const bars = closes.map((close, index) => timedBar(close, start + index * step, index === closes.length - 1 ? last : {}));
  return { bars, analysis: analysis(direction, channel(direction, lower, width)) };
}

test("day 60m bars end on the Taipei session marks", () => {
  const open = timedBar(38000, taipeiUnix("2026-12-28", "084500"));
  const last = timedBar(38000, taipeiUnix("2026-12-28", "124500"));
  assert.equal(barEndUnix(open, "60m"), taipeiUnix("2026-12-28", "094500"));
  assert.equal(barEndUnix(last, "60m"), taipeiUnix("2026-12-28", "134500"));
  assert.equal(barEndUnix(timedBar(38000, taipeiUnix("2026-12-28", "134000")), "5m"), taipeiUnix("2026-12-28", "134500"));
});

test("forming 60m bar below the rail does not trigger 不做新多單", () => {
  const start = taipeiUnix("2026-12-28", "084500");
  const daily = timedFrame(Array(24).fill(38100), taipeiUnix("2026-11-20", "084500"), 86400, "up", 38000, 400);
  const hourly = timedFrame([...Array(8).fill(38100), 37900], start - 8 * 3600, 3600, "up", 38000, 400, { close: 37900, low: 37880, open: 38040, high: 38050 });
  const fast = timedFrame(Array(12).fill(38040), start, 300, "up", 38000, 400);
  const action = decideAction({
    daily,
    hourly,
    fast,
    settlementWeek: false,
    optionsBias: 100,
    staleWarning: null,
    computedAt: "2026-12-28T01:22:00.000Z",
    now: taipeiUnix("2026-12-28", "092200"),
    liveLast: 37900,
  });
  assert.notEqual(action.state, "不做新多單");
  assert.notEqual(action.turning, "轉弱");
});

test("closed 60m bar below the rail triggers 不做新多單 and holds until a later close recovers", () => {
  const start = taipeiUnix("2026-12-28", "084500");
  const daily = timedFrame(Array(24).fill(38100), taipeiUnix("2026-11-20", "084500"), 86400, "up", 38000, 400);
  const broken = timedFrame([...Array(7).fill(38100), 37900], taipeiUnix("2026-12-28", "024500"), 3600, "up", 38000, 400, { close: 37900, low: 37880, open: 38040, high: 38050 });
  const fast = timedFrame(Array(12).fill(38040), start, 300, "up", 38000, 400);
  const held = decideAction({
    daily,
    hourly: broken,
    fast,
    settlementWeek: false,
    optionsBias: 100,
    staleWarning: null,
    now: taipeiUnix("2026-12-28", "104600"),
    liveLast: 38120,
  });
  assert.equal(broken.bars.at(-1)?.time, taipeiUnix("2026-12-28", "094500"));
  assert.equal(held.state, "不做新多單");
  assert.equal(held.turning, "轉弱");
  assert.match(held.reason, /已收完的 60 分/);
  assert.match(held.reason, /下一根已收完的 60 分/);

  const recoveredBars = [...broken.bars, timedBar(38110, taipeiUnix("2026-12-28", "104500"), { low: 38080, open: 38090, high: 38140 })];
  const recovered = decideAction({
    daily,
    hourly: { bars: recoveredBars, analysis: broken.analysis },
    fast,
    settlementWeek: false,
    optionsBias: 100,
    staleWarning: null,
    now: taipeiUnix("2026-12-28", "114600"),
    liveLast: 38110,
  });
  assert.notEqual(recovered.state, "不做新多單");
});

test("forming 5m red bar does not confirm a long", () => {
  const start = taipeiUnix("2026-12-28", "084500");
  const daily = timedFrame(Array(24).fill(38100), taipeiUnix("2026-11-20", "084500"), 86400, "up", 38000, 400);
  const hourly = timedFrame(Array(8).fill(38020), taipeiUnix("2026-12-24", "084500"), 3600, "up", 38000, 400, { low: 38005, close: 38020, open: 38010 });
  const fastBars = [
    ...Array.from({ length: 8 }, (_, index) => timedBar(38010, start + index * 300)),
    timedBar(38018, start + 8 * 300, { low: 38002, open: 38030, close: 38018, high: 38032 }),
    timedBar(38016, start + 9 * 300, { low: 38002, open: 38008, close: 38016, high: 38020 }),
  ];
  const action = decideAction({
    daily,
    hourly,
    fast: { bars: fastBars, analysis: hourly.analysis },
    settlementWeek: false,
    optionsBias: 100,
    staleWarning: null,
    now: start + 9 * 300 + 60,
    liveLast: 38016,
  });
  assert.equal(action.state, "準備做多（接近支撐，等確認K棒）");
  assert.equal(action.trigger.confirmed, false);
});

test("intrabar hard stop needs price beyond the stop by 1 ATR", () => {
  const daily = frame(Array(24).fill(38100), "up", 38000, 400);
  const hourly = frame(Array(24).fill(38020), "up", 38000, 400, { low: 38040, close: 38060, open: 38050 });
  const fast = frame(Array(24).fill(38040), "up", 38000, 400, { low: 38030, close: 38040, open: 38036 });
  const stop = 38000 - 0.5 * 40;
  const mild = decideAction({
    daily,
    hourly,
    fast,
    settlementWeek: false,
    optionsBias: 100,
    staleWarning: null,
    computedAt: "2026-12-25T00:00:00.000Z",
    liveLast: stop - 10,
  });
  assert.notEqual(mild.state, "出場/停損");
  const hard = decideAction({
    daily,
    hourly,
    fast,
    settlementWeek: false,
    optionsBias: 100,
    staleWarning: null,
    computedAt: "2026-12-25T00:00:00.000Z",
    liveLast: stop - 40,
  });
  assert.equal(hard.state, "出場/停損");
  assert.match(hard.reason, /盤中硬停損/);
  const bounced = decideAction({
    daily,
    hourly,
    fast,
    settlementWeek: false,
    optionsBias: 100,
    staleWarning: null,
    computedAt: "2026-12-25T00:00:00.000Z",
    liveLast: stop - 10,
    liveLow: stop - 40,
  });
  assert.equal(bounced.state, "出場/停損");
  assert.match(bounced.reason, /盤中硬停損/);
});

test("range keeps the channel that still holds the close", () => {
  const daily = frame(Array(24).fill(38100), "down", 36000, 2000);
  const hourly = frame(Array(24).fill(38190), "up", 38100, 3000);
  hourly.analysis.direction = "range";
  hourly.analysis.channels = [
    channel("down", 36387, 1442),
    channel("up", 38107, 3023),
  ];
  hourly.analysis.channels[0].score = 38.3;
  hourly.analysis.channels[1].score = 38.1;
  const fast = frame(Array(24).fill(38090), "up", 38100, 3000);
  const action = decideAction({
    daily,
    hourly,
    fast,
    settlementWeek: false,
    optionsBias: 100,
    staleWarning: "期交所歷史行情下載失敗，歷史 K 棒先用 2026-12-24 前的存檔。最後一根 2026-12-28 11:10。",
    stale: false,
    computedAt: "2026-12-28T03:15:00.000Z",
    liveLast: 38097,
  });
  assert.equal(action.prices.support, 38107);
  assert.equal(action.prices.resistance, 41130);
  assert.notEqual(action.state, "到目標減碼");
  assert.equal(action.stale, false);
  assert.match(action.staleWarning ?? "", /歷史行情下載失敗/);
});

test("levels entirely below the last price do not emit a trade state", () => {
  const daily = frame(Array(24).fill(38100), "down", 36000, 2000);
  const hourly = frame(Array(24).fill(38100), "down", 36387, 1442);
  const fast = frame(Array(24).fill(38100), "down", 36387, 1442);
  const action = decideAction({
    daily,
    hourly,
    fast,
    settlementWeek: false,
    optionsBias: 100,
    staleWarning: null,
    computedAt: "2026-12-28T03:15:00.000Z",
    liveLast: 38126,
  });
  assert.equal(action.state, "觀望");
  assert.equal(action.size, "none");
  assert.match(action.reason, /軌道位置不可用/);
  assert.equal(action.prices.support, null);
  assert.equal(action.prices.resistance, null);
});

test("a lower-ranked channel is used when the top channels have lost the close", () => {
  const daily = frame(Array(24).fill(38100), "down", 36000, 2000);
  const hourly = frame(Array(24).fill(38000), "up", 37817, 3158);
  hourly.analysis.direction = "range";
  hourly.analysis.channels = [
    channel("down", 36324, 1442),
    channel("up", 38115, 2954),
    channel("up", 37817, 3158),
  ];
  const fast = frame(Array(24).fill(38040), "up", 37817, 3158);
  const action = decideAction({
    daily,
    hourly,
    fast,
    settlementWeek: false,
    optionsBias: 100,
    staleWarning: null,
    computedAt: "2026-12-28T05:00:00.000Z",
    liveLast: 38123,
  });
  assert.equal(action.prices.support, 37817);
  assert.equal(action.prices.resistance, 40975);
  assert.ok(action.prices.target1 != null && action.prices.target1 > 38123);
  assert.notEqual(action.state, "到目標減碼");
});

test("a wide channel is not the long reference when a tighter channel holds the close", () => {
  const daily = frame(Array(24).fill(38100), "down", 33000, 6000);
  const hourly = frame(Array(24).fill(38000), "down", 34548, 4584);
  hourly.analysis.direction = "range";
  hourly.analysis.channels = [
    channel("down", 34548, 4584),
    channel("up", 37542, 2729),
  ];
  const fast = frame(Array(24).fill(38080), "down", 34548, 4584);
  const action = decideAction({
    daily,
    hourly,
    fast,
    settlementWeek: false,
    optionsBias: 100,
    staleWarning: null,
    computedAt: "2026-12-28T05:00:00.000Z",
    liveLast: 38123,
  });
  assert.equal(action.prices.support, 37542);
  assert.equal(action.prices.resistance, 40271);
  assert.ok((action.prices.support ?? 0) > 36000);
  assert.notEqual(action.state, "到目標減碼");
  assert.ok(action.prices.target1 == null || action.prices.target1 >= 38123 || action.state === "觀望" || action.state.startsWith("準備") || action.state === "可進場做多" || action.state === "持有續抱");
});

test("price above the target in a holding channel gives 到目標減碼", () => {
  const daily = frame(Array(24).fill(38300), "up", 38000, 400);
  const hourly = frame(Array(24).fill(38300), "up", 38000, 400, { low: 38280, close: 38300, open: 38290, high: 38320 });
  const fast = frame(Array(24).fill(38310), "up", 38000, 400);
  const action = decideAction({
    daily,
    hourly,
    fast,
    settlementWeek: false,
    optionsBias: 100,
    staleWarning: null,
    computedAt: "2026-12-28T05:00:00.000Z",
    liveLast: 38340,
  });
  assert.equal(action.prices.support, 38000);
  assert.equal(action.prices.target1, 38200);
  assert.ok(action.prices.last != null && action.prices.target1 != null && action.prices.last > action.prices.target1);
  assert.equal(action.state, "到目標減碼");
  assert.match(action.reason, /已達第一目標中線，建議先平倉 50%/);
  assert.match(action.reason, /續看上軌 38400/);
  assert.equal(action.prices.target2, 38400);
});

test("a held long above the target gives 到目標減碼", () => {
  const daily = frame(Array(24).fill(38300), "up", 38000, 400);
  const hourly = frame(Array(24).fill(38300), "up", 38000, 400, { low: 38280, close: 38300, open: 38290, high: 38320 });
  const fast = frame(Array(24).fill(38310), "up", 38000, 400);
  const action = decideAction({
    daily,
    hourly,
    fast,
    settlementWeek: false,
    optionsBias: 100,
    staleWarning: null,
    computedAt: "2026-12-28T05:00:00.000Z",
    liveLast: 38340,
  });
  const held = tailorHeldAction(action, 38340, true);
  assert.equal(held.state, "到目標減碼");
  assert.match(held.reason, /進場價未知/);
  const withEntry = tailorHeldAction(action, 38340, true, 38040);
  assert.equal(withEntry.stop, 38040);
  assert.match(withEntry.reason, /保本停損 38040/);
});

test("price well above support but below the target inside the channel is not unusable", () => {
  const daily = frame(Array(24).fill(38240), "up", 38000, 800);
  const hourly = frame(Array(24).fill(38240), "up", 38000, 800, { low: 38220, close: 38240, open: 38230, high: 38260 });
  hourly.analysis.atr = 40;
  const fast = frame(Array(24).fill(38250), "up", 38000, 800);
  const action = decideAction({
    daily,
    hourly,
    fast,
    settlementWeek: false,
    optionsBias: 100,
    staleWarning: null,
    computedAt: "2026-12-28T05:00:00.000Z",
    liveLast: 38280,
  });
  assert.equal(action.prices.support, 38000);
  assert.equal(action.prices.target1, 38400);
  assert.ok(action.prices.last != null && action.prices.support != null && action.prices.last - action.prices.support > 3 * 40);
  assert.ok(action.prices.target1 != null && action.prices.last < action.prices.target1);
  assert.doesNotMatch(action.reason, /軌道位置不可用/);
  assert.notEqual(action.state, "到目標減碼");
});

test("wrong-side rails still stay 觀望 and do not reduce a held long", () => {
  const daily = frame(Array(24).fill(38100), "down", 36000, 2000);
  const hourly = frame(Array(24).fill(38100), "down", 36387, 1442);
  const fast = frame(Array(24).fill(38100), "down", 36387, 1442);
  const action = decideAction({
    daily,
    hourly,
    fast,
    settlementWeek: false,
    optionsBias: 100,
    staleWarning: null,
    computedAt: "2026-12-28T03:15:00.000Z",
    liveLast: 38126,
  });
  assert.equal(action.state, "觀望");
  assert.match(action.reason, /軌道位置不可用/);
  const held = tailorHeldAction(action, 38126, true);
  assert.equal(held.state, "觀望");
  assert.match(held.reason, /軌道位置不可用/);
});

test("a 60m low that touched support earlier is not near support after price leaves", () => {
  const daily = frame(Array(24).fill(38900), "down", 36000, 4000);
  const hourly = frame(Array(24).fill(38880), "up", 38375, 3200, { low: 38301, close: 38880, open: 38420, high: 38920 });
  hourly.analysis.atr = 268;
  const fast = frame(Array(24).fill(38890), "up", 38375, 3200, { low: 38860, close: 38905, open: 38880, high: 38920 });
  const action = decideAction({
    daily,
    hourly,
    fast,
    settlementWeek: false,
    optionsBias: 100,
    staleWarning: null,
    computedAt: "2026-12-29T01:52:00.000Z",
    liveLast: 38905,
  });
  assert.equal(action.prices.support, 38375);
  assert.equal(action.prices.last, 38905);
  assert.notEqual(action.state, "準備做多（接近支撐，等確認K棒）");
  assert.notEqual(action.state, "可進場做多");
  assert.notEqual(action.location, "near-support");
});

test("price at support with a bullish 5m confirmation allows a long", () => {
  const daily = frame(Array(24).fill(38100), "up", 38000, 400);
  const hourly = frame(Array(24).fill(38016), "up", 38000, 400, { low: 38004, close: 38016, open: 38010 });
  const fast = frame(Array(24).fill(38008), "up", 38000, 400, { low: 38002, open: 38006, close: 38018, high: 38022 });
  const action = decideAction({
    daily,
    hourly,
    fast,
    settlementWeek: false,
    optionsBias: 100,
    staleWarning: null,
    computedAt: "2026-12-29T01:52:00.000Z",
    liveLast: 38018,
  });
  assert.equal(action.state, "可進場做多");
  assert.equal(action.location, "near-support");
  assert.equal(action.trigger.confirmed, true);
});

test("price at support without a confirmation waits for the 5m bar", () => {
  const daily = frame(Array(24).fill(38100), "up", 38000, 400);
  const hourly = frame(Array(24).fill(38016), "up", 38000, 400, { low: 38004, close: 38016, open: 38020 });
  const fast = frame(Array(24).fill(38012), "up", 38000, 400, { low: 38002, open: 38020, close: 38010, high: 38022 });
  const action = decideAction({
    daily,
    hourly,
    fast,
    settlementWeek: false,
    optionsBias: 100,
    staleWarning: null,
    computedAt: "2026-12-29T01:52:00.000Z",
    liveLast: 38010,
  });
  assert.equal(action.state, "準備做多（接近支撐，等確認K棒）");
  assert.equal(action.location, "near-support");
  assert.equal(action.trigger.confirmed, false);
});

test("a holding channel may reduce when price is above the midline target", () => {
  const daily = frame(Array(24).fill(38100), "down", 36000, 3000);
  const hourly = frame(Array(24).fill(38100), "down", 36800, 2400);
  const fast = frame(Array(24).fill(38120), "down", 36800, 2400);
  const action = decideAction({
    daily,
    hourly,
    fast,
    settlementWeek: false,
    optionsBias: 100,
    staleWarning: null,
    computedAt: "2026-12-28T05:00:00.000Z",
    liveLast: 38123,
  });
  assert.equal(action.prices.support, 36800);
  assert.equal(action.prices.resistance, 39200);
  assert.equal(action.prices.target1, 38000);
  assert.equal(action.prices.target2, 38000);
  assert.equal(action.state, "到目標減碼");
  assert.match(action.reason, /下降軌道/);
  assert.doesNotMatch(action.reason, /平倉 50%/);
});

function supportEntry() {
  const daily = frame(Array(24).fill(38100), "up", 38000, 400);
  const hourly = frame(Array(24).fill(38016), "up", 38000, 400, { low: 38004, close: 38016, open: 38010 });
  const fast = frame(Array(24).fill(38008), "up", 38000, 400, { low: 38002, open: 38006, close: 38018, high: 38022 });
  return { daily, hourly, fast };
}

test("chip filter blocks a confirmed support long when yesterday's chips do not agree", () => {
  const frames = supportEntry();
  const action = decideAction({
    ...frames,
    settlementWeek: false,
    optionsBias: 100,
    staleWarning: null,
    computedAt: "2026-12-29T01:52:00.000Z",
    liveLast: 38018,
    chip: { foreignFuturesChg: -120, mtxRetailNet: 800, chipConfirmed: false, date: "2026-12-28", available: true },
  });
  assert.equal(action.state, "觀望");
  assert.equal(action.reason, "價格靠近支撐並收紅，但昨日外資期貨未增且小台散戶未偏空，籌碼未配合先觀望");
  assert.equal(action.context.chip.date, "2026-12-28");
  assert.equal(action.context.chip.chipConfirmed, false);
});

test("chip filter allows the long when either foreign futures rose or retail MTX is short", () => {
  const frames = supportEntry();
  const foreign = decideAction({
    ...frames,
    settlementWeek: false,
    optionsBias: 100,
    staleWarning: null,
    liveLast: 38018,
    chip: { foreignFuturesChg: 40, mtxRetailNet: 800, chipConfirmed: true, date: "2026-12-28", available: true },
  });
  const retail = decideAction({
    ...frames,
    settlementWeek: false,
    optionsBias: 100,
    staleWarning: null,
    liveLast: 38018,
    chip: { foreignFuturesChg: -10, mtxRetailNet: -30, chipConfirmed: true, date: "2026-12-28", available: true },
  });
  assert.equal(foreign.state, "可進場做多");
  assert.equal(retail.state, "可進場做多");
});

test("missing chip data does not block a confirmed support long", () => {
  const frames = supportEntry();
  const action = decideAction({
    ...frames,
    settlementWeek: false,
    optionsBias: 100,
    staleWarning: null,
    liveLast: 38018,
    chip: { foreignFuturesChg: null, mtxRetailNet: null, chipConfirmed: false, date: null, available: false },
  });
  assert.equal(action.state, "可進場做多");
  assert.match(action.reason, /籌碼資料缺/);
});

test("chip date is the previous trading day and ignores the trade date", () => {
  const chip = chipFromHistory([
    { date: "2026-12-24", foreignTx: -100, retailMtxNet: 20 },
    { date: "2026-12-28", foreignTx: -40, retailMtxNet: 15 },
    { date: "2026-12-29", foreignTx: 5000, retailMtxNet: -900 },
  ], "2026-12-29");
  assert.equal(chip.date, "2026-12-28");
  assert.equal(chip.foreignFuturesChg, 60);
  assert.equal(chip.mtxRetailNet, 15);
  assert.equal(chip.chipConfirmed, true);
  const blocked = chipFromHistory([
    { date: "2026-12-24", foreignTx: -40, retailMtxNet: -10 },
    { date: "2026-12-28", foreignTx: -80, retailMtxNet: 15 },
    { date: "2026-12-29", foreignTx: 9000, retailMtxNet: -900 },
  ], "2026-12-29");
  assert.equal(blocked.date, "2026-12-28");
  assert.equal(blocked.foreignFuturesChg, -40);
  assert.equal(blocked.chipConfirmed, false);
});

test("night bars around 15:00 use the latest published day before the next trade date", () => {
  // 12/29 15:00 night bars belong to trade date 12/30. TAIFEX has not published 12/29 yet.
  const chip = chipFromHistory([
    { date: "2026-12-24", foreignTx: -99484, retailMtxNet: 5099 },
    { date: "2026-12-28", foreignTx: -98632, retailMtxNet: 5295 },
    { date: "2026-12-30", foreignTx: 100, retailMtxNet: -800 },
  ], "2026-12-30");
  assert.equal(chip.date, "2026-12-28");
  assert.equal(chip.foreignFuturesChg, 852);
  assert.equal(chip.mtxRetailNet, 5295);
  assert.equal(chip.chipConfirmed, true);
  assert.equal(chip.available, true);
});

test("after the evening publish, night bars use that day's chip row and still ignore the trade date", () => {
  const chip = chipFromHistory([
    { date: "2026-12-24", foreignTx: -99484, retailMtxNet: 5099 },
    { date: "2026-12-28", foreignTx: -98632, retailMtxNet: 5295 },
    { date: "2026-12-29", foreignTx: -98000, retailMtxNet: -120 },
    { date: "2026-12-30", foreignTx: 8000, retailMtxNet: -900 },
  ], "2026-12-30");
  assert.equal(chip.date, "2026-12-29");
  assert.equal(chip.foreignFuturesChg, 632);
  assert.equal(chip.mtxRetailNet, -120);
  assert.equal(chip.chipConfirmed, true);
});

test("missing chip data stays unavailable and does not block a confirmed support long", () => {
  const chip = chipFromHistory([{ date: "2026-12-30", foreignTx: -1, retailMtxNet: 1 }], "2026-12-30");
  assert.equal(chip.date, null);
  assert.equal(chip.available, false);
  assert.equal(chip.chipConfirmed, false);
  const frames = supportEntry();
  const action = decideAction({
    ...frames,
    settlementWeek: false,
    optionsBias: 100,
    staleWarning: null,
    liveLast: 38018,
    chip,
  });
  assert.equal(action.state, "可進場做多");
  assert.match(action.reason, /籌碼資料缺/);
  assert.doesNotMatch(action.reason, /籌碼未配合/);
});


test("close above the primary down rail plus half an ATR is not a down regime", () => {
  const primary = { ...channel("down", 37000, 1800), id: "primary", score: 9 };
  const wide = { ...channel("down", 36000, 9000), id: "wide", score: 2 };
  const closes = Array(70).fill(39205);
  const bars = closes.map((close, index) => bar(close, index));
  const dailyAnalysis = analysis("down", primary, 100);
  dailyAnalysis.channels = [primary, wide];
  const hourly = frame(Array(24).fill(39200), "down", 38800, 800);
  const fast = frame(Array(24).fill(39200), "down", 38800, 800);
  const action = decideAction({
    daily: { bars, analysis: dailyAnalysis },
    hourly,
    fast,
    settlementWeek: false,
    optionsBias: 100,
    staleWarning: null,
    liveLast: 39205,
  });
  // Primary upper is 38,800. Release is 38,800 + 0.5×100 = 38,850. The wider channel still holds 39,205.
  assert.equal(action.direction.regime === "down", false);
  assert.equal(action.direction.regime === "break-down", false);
  assert.equal(action.context.deduct.downReleaseClose, 38850);
  assert.equal(action.context.deduct.blockNote, null);
  assert.equal(action.prices.support, 38800);
  assert.equal(action.prices.resistance, 39600);
});

test("down regime blocks a new long unless the 60-day deduct turns bullish", () => {
  const flat = Array(70).fill(38020);
  const daily = frame(flat, "down", 38000, 400);
  const hourly = frame(Array(24).fill(38016), "down", 38000, 400, { low: 38004, close: 38016, open: 38010 });
  const fast = frame(Array(24).fill(38008), "down", 38000, 400, { low: 38002, open: 38006, close: 38018, high: 38022 });
  const blocked = decideAction({
    daily,
    hourly,
    fast,
    settlementWeek: false,
    optionsBias: 100,
    staleWarning: null,
    liveLast: 38018,
    chip: { foreignFuturesChg: 10, mtxRetailNet: -5, chipConfirmed: true, date: "2026-12-28", available: true },
  });
  assert.equal(blocked.direction.regime, "down");
  assert.equal(blocked.state, "不做新多單");
  assert.equal(blocked.reason, "日K下降軌道且 60 日均線扣抵值未翻多，不做新多單");
  assert.equal(blocked.context.deduct.ma60Bullish, false);

  const rising = Array(70).fill(38020);
  rising[69] = 38100;
  const allowed = decideAction({
    daily: frame(rising, "down", 38000, 400),
    hourly,
    fast,
    settlementWeek: false,
    optionsBias: 100,
    staleWarning: null,
    liveLast: 38018,
    chip: { foreignFuturesChg: 10, mtxRetailNet: -5, chipConfirmed: true, date: "2026-12-28", available: true },
  });
  assert.equal(allowed.context.deduct.ma60Bullish, true);
  assert.equal(allowed.context.deduct.ma20Bullish, true);
  assert.equal(allowed.state, "可進場做多");
  assert.equal(allowed.size, "full");
  assert.equal(allowed.prices.target2, allowed.prices.target1);

  const half = decideAction({
    daily: frame(rising, "down", 38000, 400),
    hourly,
    fast,
    settlementWeek: true,
    optionsBias: 100,
    staleWarning: null,
    liveLast: 38018,
    chip: { foreignFuturesChg: 10, mtxRetailNet: -5, chipConfirmed: true, date: "2026-12-28", available: true },
  });
  assert.equal(half.state, "可進場做多");
  assert.equal(half.size, "half");
});

test("deduct values are the next five closes leaving the average", () => {
  const closes = Array.from({ length: 70 }, (_, index) => 1000 + index);
  const bars = closes.map((close, index) => bar(close, index));
  assert.deepEqual(maDeducts(bars, 20), [1050, 1051, 1052, 1053, 1054]);
  assert.equal(maDeductBullish(bars, 20), true);
  assert.deepEqual(maDeducts(bars, 60), [1010, 1011, 1012, 1013, 1014]);
  const stateKeyBefore = decideAction({
    daily: frame(closes, "up", 38000, 400),
    hourly: frame(Array(24).fill(38240), "up", 38000, 800),
    fast: frame(Array(24).fill(38250), "up", 38000, 800),
    settlementWeek: false,
    optionsBias: 100,
    staleWarning: null,
    liveLast: 38280,
  }).stateKey;
  const changed = decideAction({
    daily: frame(closes, "up", 38000, 400),
    hourly: frame(Array(24).fill(38240), "up", 38000, 800),
    fast: frame(Array(24).fill(38250), "up", 38000, 800),
    settlementWeek: false,
    optionsBias: 100,
    staleWarning: null,
    liveLast: 38280,
    chip: { foreignFuturesChg: -1, mtxRetailNet: 9, chipConfirmed: false, date: "2026-12-28", available: true },
  });
  assert.equal(changed.stateKey, stateKeyBefore);
});

