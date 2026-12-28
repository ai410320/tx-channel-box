import { bodyHigh, bodyLow } from "./bars";
import { taipeiParts } from "./time";
import type {
  AnalysisParams,
  AnalysisResult,
  Bar,
  BoxZone,
  ChannelLine,
  Direction,
  EdgeMode,
  Hint,
  RuleSet,
  StatsResult,
  SwingPoint,
  Timeframe,
  TradeStat,
} from "./types";

export function trueRanges(bars: Bar[]): number[] {
  return bars.map((bar, i) => {
    if (i === 0) return bar.high - bar.low;
    const prev = bars[i - 1].close;
    return Math.max(bar.high - bar.low, Math.abs(bar.high - prev), Math.abs(bar.low - prev));
  });
}

/** Wilder ATR. Value at i uses only bars 0..i. */
export function atrSeries(bars: Bar[], len: number): number[] {
  const tr = trueRanges(bars);
  const out = new Array(bars.length).fill(0);
  if (!bars.length) return out;
  const n = Math.max(1, Math.round(len));
  let sum = 0;
  for (let i = 0; i < bars.length; i++) {
    if (i < n) {
      sum += tr[i];
      out[i] = sum / (i + 1);
    } else if (i === n) {
      sum += tr[i];
      out[i] = sum / n;
    } else {
      out[i] = (out[i - 1] * (n - 1) + tr[i]) / n;
    }
  }
  return out;
}

function taipeiHour(unixSec: number): number {
  return taipeiParts(new Date(unixSec * 1000)).hour;
}

function edgeHigh(bar: Bar, mode: EdgeMode): number {
  return mode === "wick" ? bar.high : bodyHigh(bar);
}

function edgeLow(bar: Bar, mode: EdgeMode): number {
  return mode === "wick" ? bar.low : bodyLow(bar);
}

function isNightAbnormal(bars: Bar[], i: number, atr: number[], params: AnalysisParams): boolean {
  if (bars[i].session !== "night") return false;
  const span = bars[i].high - bars[i].low;
  return atr[i] > 0 && span > params.nightAnomalyAtr * atr[i];
}

function wickReject(bars: Bar[], i: number, kind: "high" | "low", params: AnalysisParams, atr: number): boolean {
  const bar = bars[i];
  const body = Math.abs(bar.close - bar.open);
  const upper = bar.high - Math.max(bar.open, bar.close);
  const lower = Math.min(bar.open, bar.close) - bar.low;
  const next = bars[i + 1];
  if (!next) return false;
  if (kind === "high" && upper > params.wickMult * Math.max(body, 1) && upper > 0.2 * atr && next.close < bar.high - upper * 0.6) {
    return true;
  }
  if (kind === "low" && lower > params.wickMult * Math.max(body, 1) && lower > 0.2 * atr && next.close > bar.low + lower * 0.6) {
    return true;
  }
  return false;
}

/**
 * ATR reversal pivots. A pivot is confirmed only on the later bar where price
 * has reversed by at least k × ATR. confirmIndex is that later bar.
 */
export function findPivots(
  bars: Bar[],
  mode: EdgeMode,
  params: AnalysisParams,
  asOf = bars.length - 1,
): SwingPoint[] {
  const atr = atrSeries(bars, params.atrLen);
  const pivots: SwingPoint[] = [];
  if (asOf < 2) return pivots;

  let dir: 0 | 1 | -1 = 0;
  let extIdx = 0;
  let extPrice = edgeHigh(bars[0], mode);
  let extLowIdx = 0;
  let extLow = edgeLow(bars[0], mode);

  const push = (index: number, confirmIndex: number, kind: "high" | "low") => {
    const bar = bars[index];
    const reasons: string[] = [];
    let excluded = false;
    if (isNightAbnormal(bars, index, atr, params)) {
      excluded = true;
      reasons.push("夜盤異常價");
    }
    if (wickReject(bars, index, kind, params, atr[index] || atr[confirmIndex])) {
      excluded = true;
      reasons.push(kind === "high" ? "上影騙線或超漲" : "下影騙線或超跌");
    }
    const price = kind === "high" ? edgeHigh(bar, mode) : edgeLow(bar, mode);
    pivots.push({
      index,
      confirmIndex,
      kind,
      price,
      wickPrice: kind === "high" ? bar.high : bar.low,
      bodyPrice: kind === "high" ? bodyHigh(bar) : bodyLow(bar),
      weight: excluded ? 0 : 1,
      excluded,
      reason: reasons.join("、"),
    });
  };

  for (let i = 1; i <= asOf; i++) {
    const hi = edgeHigh(bars[i], mode);
    const lo = edgeLow(bars[i], mode);
    const thr = params.reversalK * (atr[i] || atr[i - 1] || 0);
    if (thr <= 0) continue;

    if (dir === 0) {
      if (hi >= extPrice) {
        extPrice = hi;
        extIdx = i;
      }
      if (lo <= extLow) {
        extLow = lo;
        extLowIdx = i;
      }
      if (extPrice - lo >= thr && extIdx < i) {
        push(extIdx, i, "high");
        dir = -1;
        extLow = lo;
        extLowIdx = i;
      } else if (hi - extLow >= thr && extLowIdx < i) {
        push(extLowIdx, i, "low");
        dir = 1;
        extPrice = hi;
        extIdx = i;
      }
      continue;
    }

    if (dir === 1) {
      if (hi >= extPrice) {
        extPrice = hi;
        extIdx = i;
      } else if (extPrice - lo >= thr) {
        push(extIdx, i, "high");
        dir = -1;
        extLow = lo;
        extLowIdx = i;
      }
    } else if (lo <= extLow) {
      extLow = lo;
      extLowIdx = i;
    } else if (hi - extLow >= thr) {
      push(extLowIdx, i, "low");
      dir = 1;
      extPrice = hi;
      extIdx = i;
    }
  }
  return pivots;
}

function usable(pivots: SwingPoint[], asOf: number, kind: "high" | "low"): SwingPoint[] {
  return pivots.filter((p) => p.kind === kind && !p.excluded && p.confirmIndex <= asOf && p.index <= asOf);
}

export function railPrice(ch: ChannelLine, index: number): number {
  return ch.p1 + ch.slope * (index - ch.i1);
}

export function channelBounds(ch: ChannelLine, index: number): { lower: number; upper: number } {
  const base = railPrice(ch, index);
  if (ch.direction === "up") return { lower: base, upper: base + ch.width };
  return { upper: base, lower: base - ch.width };
}

function directionOf(bars: Bar[], pivots: SwingPoint[], asOf: number): Direction {
  const highs = usable(pivots, asOf, "high").slice(-3);
  const lows = usable(pivots, asOf, "low").slice(-3);
  let score = 0;
  if (highs.length >= 2) score += highs[highs.length - 1].price > highs[highs.length - 2].price ? 1 : -1;
  if (lows.length >= 2) score += lows[lows.length - 1].price > lows[lows.length - 2].price ? 1 : -1;
  const from = Math.max(0, asOf - 30);
  let sumX = 0, sumY = 0, sumXY = 0, sumXX = 0, n = 0;
  for (let i = from; i <= asOf; i++) {
    sumX += i;
    sumY += bars[i].close;
    sumXY += i * bars[i].close;
    sumXX += i * i;
    n++;
  }
  const denom = n * sumXX - sumX * sumX;
  const slope = denom === 0 ? 0 : (n * sumXY - sumX * sumY) / denom;
  if (slope > 0) score += 1;
  if (slope < 0) score -= 1;
  if (score >= 2) return "up";
  if (score <= -2) return "down";
  return "range";
}

function fitChannels(
  bars: Bar[],
  pivots: SwingPoint[],
  mode: EdgeMode,
  params: AnalysisParams,
  atrNow: number,
  asOf: number,
  direction: Direction,
): ChannelLine[] {
  const tol = params.touchTolAtr * atrNow;
  const dirs: Array<"up" | "down"> = direction === "down" ? ["down", "up"] : ["up", "down"];
  const found: ChannelLine[] = [];

  for (const dir of dirs) {
    const anchors = usable(pivots, asOf, dir === "up" ? "low" : "high").slice(-8);
    for (let a = 0; a < anchors.length; a++) {
      for (let b = a + 1; b < anchors.length; b++) {
        const pA = anchors[a];
        const pB = anchors[b];
        if (pB.index - pA.index < 3) continue;
        const slope = (pB.price - pA.price) / (pB.index - pA.index);
        if (dir === "up" && slope <= 0) continue;
        if (dir === "down" && slope >= 0) continue;

        const dists: number[] = [];
        for (let i = pA.index; i <= asOf; i++) {
          const base = pA.price + slope * (i - pA.index);
          const extreme = dir === "up" ? edgeHigh(bars[i], mode) : edgeLow(bars[i], mode);
          const dist = dir === "up" ? extreme - base : base - extreme;
          if (dist > 0) dists.push(dist);
        }
        dists.sort((a, b) => a - b);
        // Use a high percentile so one crash wick does not set the whole channel width.
        const width = dists.length ? dists[Math.min(dists.length - 1, Math.floor(dists.length * 0.9))] : 0;
        if (width < Math.max(atrNow * 0.4, 1)) continue;

        let touches = 0;
        let inside = 0;
        let counted = 0;
        for (let i = pA.index; i <= asOf; i++) {
          const base = pA.price + slope * (i - pA.index);
          const lower = dir === "up" ? base : base - width;
          const upper = dir === "up" ? base + width : base;
          const close = bars[i].close;
          counted++;
          if (close >= lower - tol && close <= upper + tol) inside++;
          const probe = dir === "up" ? edgeLow(bars[i], mode) : edgeHigh(bars[i], mode);
          if (Math.abs(probe - base) <= tol) touches++;
        }
        const insideRatio = counted ? inside / counted : 0;
        if (insideRatio < 0.55 || touches < 2) continue;

        let openHits = 0;
        for (let i = pA.index; i <= asOf; i++) {
          const base = pA.price + slope * (i - pA.index);
          const other = dir === "up" ? base + width : base - width;
          if (Math.abs(bars[i].open - other) <= tol * 1.5) openHits++;
        }
        const score = touches * 2 + insideRatio * 10 + openHits + (direction === dir ? 3 : 0) + Math.min(pB.index - pA.index, 40) / 20;
        found.push({
          id: `${dir}-${pA.index}-${pB.index}`,
          direction: dir,
          score,
          i1: pA.index,
          p1: pA.price,
          i2: pB.index,
          p2: pB.price,
          slope,
          width,
          touches,
          insideRatio,
          note: `${dir === "up" ? "上升" : "下降"}軌道，觸及 ${touches} 次，收盤在通道內 ${(insideRatio * 100).toFixed(0)}%`,
        });
      }
    }
  }

  found.sort((a, b) => b.score - a.score);
  const picked: ChannelLine[] = [];
  for (const ch of found) {
    if (picked.some((p) => p.direction === ch.direction && Math.abs(p.slope - ch.slope) < 1e-6 && Math.abs(p.i1 - ch.i1) < 2)) continue;
    picked.push(ch);
    if (picked.length >= params.channelCount) break;
  }
  return picked;
}

function overlapZone(bars: Bar[], i: number): { top: number; bottom: number } | null {
  if (i <= 0) return null;
  const a = bars[i - 1];
  const b = bars[i];
  const top = Math.min(bodyHigh(a), bodyHigh(b));
  const bottom = Math.max(bodyLow(a), bodyLow(b));
  if (top > bottom) return { top, bottom };
  const wickTop = Math.min(a.high, b.high);
  const wickBot = Math.max(a.low, b.low);
  if (wickTop > wickBot) return { top: wickTop, bottom: wickBot };
  return null;
}

function buildBoxes(
  bars: Bar[],
  pivots: SwingPoint[],
  mode: EdgeMode,
  params: AnalysisParams,
  atrNow: number,
  asOf: number,
  showGaps = true,
): { boxes: BoxZone[]; forceUnit: number | null; oneToOne: string | null } {
  const boxes: BoxZone[] = [];
  const minBars = Math.max(4, Math.round(params.rangeBars));
  let i = Math.max(0, asOf - 80);
  while (i + minBars - 1 <= asOf) {
    const end = i + minBars - 1;
    let hi = -Infinity;
    let lo = Infinity;
    let bodyHi = -Infinity;
    let bodyLo = Infinity;
    for (let j = i; j <= end; j++) {
      hi = Math.max(hi, bars[j].high);
      lo = Math.min(lo, bars[j].low);
      bodyHi = Math.max(bodyHi, bodyHigh(bars[j]));
      bodyLo = Math.min(bodyLo, bodyLow(bars[j]));
    }
    const span = mode === "wick" ? hi - lo : bodyHi - bodyLo;
    if (span > 0 && span <= params.rangeAtr * atrNow) {
      let topTouch = 0;
      let botTouch = 0;
      const top = mode === "wick" ? hi : bodyHi;
      const bot = mode === "wick" ? lo : bodyLo;
      const tol = params.touchTolAtr * atrNow;
      for (let j = i; j <= end; j++) {
        if (Math.abs(edgeHigh(bars[j], mode) - top) <= tol) topTouch++;
        if (Math.abs(edgeLow(bars[j], mode) - bot) <= tol) botTouch++;
      }
      if (topTouch >= 2 && botTouch >= 2) {
        let zoneTop = top;
        let zoneBot = bot;
        for (let j = i; j <= end; j++) {
          const ov = overlapZone(bars, j);
          if (!ov) continue;
          if (Math.abs(ov.top - top) <= tol) zoneTop = Math.max(zoneTop, ov.top);
          if (Math.abs(ov.bottom - bot) <= tol) zoneBot = Math.min(zoneBot, ov.bottom);
        }
        boxes.push({
          id: `range-${i}-${end}`,
          kind: "range",
          label: "區間框",
          i1: i,
          i2: end,
          top: zoneTop,
          bottom: zoneBot,
          status: "inside",
          note: `${mode === "wick" ? "影線" : "實體"}區間，上下緣至少各觸及兩次`,
        });
        i = end + 1;
        continue;
      }
    }
    i++;
  }

  const lows = usable(pivots, asOf, "low");
  const highs = usable(pivots, asOf, "high");
  let forceUnit: number | null = null;
  if (lows.length && highs.length) {
    const lastLow = lows[lows.length - 1];
    const lastHigh = highs[highs.length - 1];
    const earlier = lastHigh.index > lastLow.index ? lastLow : lastHigh;
    const later = lastHigh.index > lastLow.index ? lastHigh : lastLow;
    forceUnit = Math.abs(later.price - earlier.price);
    boxes.push({
      id: "force-last",
      kind: "force",
      label: "力道框",
      i1: earlier.index,
      i2: later.index,
      top: Math.max(earlier.price, later.price),
      bottom: Math.min(earlier.price, later.price),
      status: "inside",
      note: `最近一段完整擺動，高度 ${forceUnit.toFixed(0)} 點，作為下一段力道單位`,
    });

    const dirUp = later.kind === "high";
    const projTop = dirUp ? later.price + forceUnit : later.price;
    const projBot = dirUp ? later.price : later.price - forceUnit;
    boxes.push({
      id: "proj-next",
      kind: "projection",
      label: dirUp ? "上漲投影" : "下跌投影",
      i1: later.index,
      i2: asOf,
      top: Math.max(projTop, projBot),
      bottom: Math.min(projTop, projBot),
      status: "projected",
      note: `從轉折點複製 1 倍力道，投影下一框`,
    });

    // Pullback box: the consolidation after the last impulse, if price stayed inside a band.
    const after = bars.slice(later.index, asOf + 1);
    if (after.length >= minBars) {
      const top = Math.max(...after.map((b) => edgeHigh(b, mode)));
      const bot = Math.min(...after.map((b) => edgeLow(b, mode)));
      if (top - bot <= params.rangeAtr * atrNow * 1.15) {
        boxes.push({
          id: "pullback",
          kind: "pullback",
          label: dirUp ? "回檔框" : "反彈框",
          i1: later.index,
          i2: asOf,
          top,
          bottom: bot,
          status: "inside",
          note: "力道之後的整理區",
        });
      }
    }
  }

  // Gap box on the latest session open versus previous session close. 全盤 draws no day gap.
  if (showGaps && asOf >= 1) {
    for (let j = Math.max(1, asOf - 40); j <= asOf; j++) {
      if (bars[j].tradeDate === bars[j - 1].tradeDate) continue;
      // 全盤 has no day/night gap line. Day-session charts still mark the day gap.
      if (bars[j].session === "night" || bars[j - 1].session === "night") continue;
      if (taipeiHour(bars[j].time) >= 15) continue;
      const gapTop = Math.max(bars[j].open, bars[j - 1].close);
      const gapBot = Math.min(bars[j].open, bars[j - 1].close);
      if (gapTop - gapBot >= Math.max(atrNow * 0.25, 8)) {
        boxes.push({
          id: `gap-${j}`,
          kind: "gap",
          label: "缺口框",
          i1: j - 1,
          i2: Math.min(asOf, j + 3),
          top: gapTop,
          bottom: gapBot,
          status: "inside",
          note: "跨交易日缺口，本身當作一段撐壓",
        });
      }
    }
  }

  let oneToOne: string | null = null;
  if (highs.length >= 2 && lows.length >= 1 && forceUnit) {
    const h1 = highs[highs.length - 2];
    const h2 = highs[highs.length - 1];
    const midLow = lows.filter((p) => p.index > h1.index && p.index < h2.index).at(-1);
    if (midLow) {
      const up1 = h1.price - (lows.filter((p) => p.index < h1.index).at(-1)?.price ?? midLow.price);
      const up2 = h2.price - midLow.price;
      if (up1 > 0) {
        const diff = Math.abs(up2 - up1) / up1;
        oneToOne = diff <= params.projectionTol
          ? `第二段上漲 ${up2.toFixed(0)} 點，接近第一段 ${up1.toFixed(0)} 點，可視為 N 漲滿足。`
          : `第二段上漲 ${up2.toFixed(0)} 點，第一段 ${up1.toFixed(0)} 點，尚未落到 1:1 誤差內。`;
      }
    }
  }

  // Rose force: impulse then no pullback of at least 35% before continuing.
  if (forceUnit && highs.length && lows.length) {
    const lastHigh = highs[highs.length - 1];
    const lastLow = lows[lows.length - 1];
    if (lastHigh.index > lastLow.index && asOf - lastHigh.index >= 3) {
      const pull = lastHigh.price - Math.min(...bars.slice(lastHigh.index, asOf + 1).map((b) => b.low));
      if (pull < forceUnit * 0.35 && bars[asOf].close > lastHigh.price - forceUnit * 0.2) {
        boxes.push({
          id: "rose",
          kind: "rose",
          label: "玫瑰力道",
          i1: lastHigh.index,
          i2: asOf,
          top: lastHigh.price,
          bottom: lastHigh.price - forceUnit,
          status: "inside",
          note: "該回檔而沒回，這段未歸還力道之後可能回補",
        });
      }
    }
  }

  // Status of the latest range/pullback box versus the break threshold.
  const atr = atrSeries(bars, params.atrLen);
  for (const box of boxes) {
    if (box.kind === "projection" || box.kind === "force" || box.kind === "rose") continue;
    const br = params.breakM * (atr[asOf] || atrNow);
    const close = bars[asOf].close;
    if (close > box.top + br) box.status = "breakout";
    else if (close < box.bottom - br) box.status = "breakdown";
    else if (bars[asOf].high > box.top && close <= box.top + br) box.status = "retest";
    else if (bars[asOf].low < box.bottom && close >= box.bottom - br) box.status = "retest";
    else box.status = "inside";

    const look = Math.min(asOf, box.i2 + params.falseBreakBars);
    if (box.i2 < asOf) {
      let brokeUp = false;
      let brokeDn = false;
      for (let j = box.i2 + 1; j <= look; j++) {
        if (bars[j].close > box.top + params.breakM * atr[j]) brokeUp = true;
        if (bars[j].close < box.bottom - params.breakM * atr[j]) brokeDn = true;
      }
      if ((brokeUp && close <= box.top) || (brokeDn && close >= box.bottom)) box.status = "false-break";
    }
  }

  const recent = boxes.filter((b) => b.kind === "range" && b.i2 >= asOf - 36).slice(-3);
  const gaps = boxes.filter((b) => b.kind === "gap" && b.i1 >= asOf - 8).slice(-2);
  const others = boxes.filter((b) => b.kind !== "range" && b.kind !== "gap");
  return { boxes: [...recent, ...gaps, ...others], forceUnit, oneToOne };
}

function timeWave(bars: Bar[], asOf: number): string | null {
  if (asOf < 5) return null;
  let hiIdx = asOf;
  let loIdx = asOf;
  for (let i = Math.max(0, asOf - 16); i <= asOf; i++) {
    if (bars[i].high >= bars[hiIdx].high) hiIdx = i;
    if (bars[i].low <= bars[loIdx].low) loIdx = i;
  }
  const sinceHigh = asOf - hiIdx;
  const sinceLow = asOf - loIdx;
  if (sinceHigh >= 3 && sinceHigh < sinceLow) {
    const mark = sinceHigh >= 12 ? 12 : sinceHigh >= 6 ? 6 : 3;
    return `創高後已過 ${sinceHigh} 根，時間波看到 ${mark} 根。第 ${mark + 1} 根若有方向再動作。`;
  }
  if (sinceLow >= 3) {
    const mark = sinceLow >= 12 ? 12 : sinceLow >= 6 ? 6 : 3;
    return `創低後已過 ${sinceLow} 根，時間波看到 ${mark} 根。第 ${mark + 1} 根若有方向再動作。`;
  }
  return null;
}

interface Snapshot {
  direction: Direction;
  atr: number;
  pivots: SwingPoint[];
  channels: ChannelLine[];
  boxes: BoxZone[];
  forceUnit: number | null;
  oneToOne: string | null;
}

function snapshot(bars: Bar[], mode: EdgeMode, params: AnalysisParams, asOf: number, showGaps = true): Snapshot {
  const atr = atrSeries(bars, params.atrLen);
  const pivots = findPivots(bars, mode, params, asOf);
  const direction = directionOf(bars, pivots, asOf);
  const atrNow = atr[asOf] || 1;
  const channels = fitChannels(bars, pivots, mode, params, atrNow, asOf, direction);
  const built = buildBoxes(bars, pivots, mode, params, atrNow, asOf, showGaps);
  return { direction, atr: atrNow, pivots, channels, boxes: built.boxes, forceUnit: built.forceUnit, oneToOne: built.oneToOne };
}

function activeChannel(snap: Snapshot, bars: Bar[], asOf: number, params: AnalysisParams): ChannelLine | null {
  if (!snap.channels.length) return null;
  const preferred = snap.channels.find((c) => c.direction === snap.direction) ?? null;
  const close = bars[asOf]?.close;
  if (close == null) return preferred ?? snap.channels[0];
  const holds = (channel: ChannelLine) => {
    const bounds = channelBounds(channel, asOf);
    const tol = params.touchTolAtr * (snap.atr || 1);
    return close >= bounds.lower - tol && close <= bounds.upper + tol;
  };
  if (preferred && holds(preferred)) return preferred;
  // A range has no preferred direction. Keep the rail set that still holds the close.
  const holding = snap.channels.find(holds);
  if (holding) return holding;
  return preferred ?? snap.channels[0];
}

function hintsAt(bars: Bar[], snap: Snapshot, params: AnalysisParams, asOf: number): Hint[] {
  const hints: Hint[] = [];
  const bar = bars[asOf];
  const tol = params.touchTolAtr * snap.atr;
  const br = params.breakM * snap.atr;
  const ch = activeChannel(snap, bars, asOf, params);
  if (ch) {
    const { lower, upper } = channelBounds(ch, asOf);
    if (bar.close < lower - br) {
      hints.push({
        id: "ch-break-dn",
        index: asOf,
        price: bar.close,
        side: ch.direction === "up" ? "short" : "info",
        title: "收盤破下軌",
        detail: `收盤低於下軌超過 ${params.breakM}×ATR，視為破軌。停損規則用同一條門檻。`,
      });
    } else if (bar.close > upper + br) {
      hints.push({
        id: "ch-break-up",
        index: asOf,
        price: bar.close,
        side: ch.direction === "down" ? "long" : "info",
        title: "收盤破上軌",
        detail: `收盤高於上軌超過 ${params.breakM}×ATR，視為破軌。突破後等回測，不追價。`,
      });
    } else {
      if (Math.abs(bar.close - lower) <= tol || (bar.low <= lower + tol && bar.close >= lower - br)) {
        hints.push({
          id: "ch-long",
          index: asOf,
          price: lower,
          side: "long",
          title: "下軌附近偏多觀察",
          detail: "多要多在下軌。影線碰到但收盤沒有超過破軌門檻，仍算軌道內。",
        });
      }
      if (Math.abs(bar.close - upper) <= tol || (bar.high >= upper - tol && bar.close <= upper + br)) {
        hints.push({
          id: "ch-short",
          index: asOf,
          price: upper,
          side: "short",
          title: "上軌附近偏空觀察",
          detail: "空要空在上軌，出也是出在上軌。",
        });
      }
      const mid = (lower + upper) / 2;
      if (Math.abs(bar.close - mid) <= tol) {
        hints.push({
          id: "ch-mid",
          index: asOf,
          price: mid,
          side: "info",
          title: "靠近中線",
          detail: "力道的一半，只作位置參考。",
        });
      }
    }
    // Exhaustion: moved toward a rail but reversed while still farther than the touch band.
    if (asOf >= 2) {
      const prev = bars[asOf - 1];
      if (prev.high < upper - params.overshootAtr * snap.atr && bar.close < prev.close && prev.close > (lower + upper) / 2) {
        hints.push({
          id: "exhaust-up",
          index: asOf,
          price: bar.close,
          side: "info",
          title: "上漲力竭",
          detail: "還沒碰到該到的上軌就縮回來。",
        });
      }
    }
  }

  const box = [...snap.boxes].reverse().find((b) => b.kind === "range" || b.kind === "pullback");
  if (box) {
    if (box.status === "inside") {
      hints.push({
        id: "box-inside",
        index: asOf,
        price: bar.close,
        side: "info",
        title: "框內先觀望",
        detail: "區間盤等突破或跌破，再等回測。",
      });
    } else if (box.status === "breakout") {
      hints.push({
        id: "box-bo",
        index: asOf,
        price: box.top,
        side: "long",
        title: "框頂突破",
        detail: "收盤站上框頂超過破軌門檻。不追，等回測框頂。",
      });
    } else if (box.status === "breakdown") {
      hints.push({
        id: "box-bd",
        index: asOf,
        price: box.bottom,
        side: "short",
        title: "框底跌破",
        detail: "收盤跌破框底超過破軌門檻。可再往下貼一個力道框。",
      });
    } else if (box.status === "retest") {
      hints.push({
        id: "box-rt",
        index: asOf,
        price: bar.close,
        side: "info",
        title: "回測框邊",
        detail: "突破或跌破後回到框邊附近，等吞噬再確認。",
      });
    } else if (box.status === "false-break") {
      hints.push({
        id: "box-fb",
        index: asOf,
        price: bar.close,
        side: "exit",
        title: "假突破收回框內",
        detail: "突破後在設定根數內收回，先停損，站回再看。",
      });
    }
  }

  // SOP sketch on the latest bars: reclaim, retest, engulf.
  if (ch && asOf >= 3) {
    const { lower } = channelBounds(ch, asOf);
    const c1 = bars[asOf - 2];
    const c2 = bars[asOf - 1];
    const c3 = bars[asOf];
    if (c1.close < lower && c2.close >= lower && c3.low <= lower + tol && c3.close > c2.high) {
      hints.push({
        id: "sop-long",
        index: asOf,
        price: c3.close,
        side: "long",
        title: "SOP 站上、回測、吞噬",
        detail: "跌破後站回下軌，回測沒破，再吞噬前一段。",
      });
    }
  }
  return hints;
}

const STAT_RULES = [
  "這是載入區間上的簡單歷史統計，不是完整回測，也沒有計算手續費、滑價與保證金。",
  "每一根訊號只用當時已確認的轉折：轉折要等反向走出 k×ATR 之後才可用，不偷看後面的 K 棒。",
  "進場：收盤靠近下軌做多、靠近上軌做空；或收盤突破框邊超過 m×ATR。框內不進場。同一時間只留一個部位，以訊號 K 棒收盤價進場。",
  "停利：軌道單看到對面軌道；框單看到力道投影的對邊。之後每一根用當時的軌道位置檢查。",
  "停損：收盤反向越過軌道或框邊，且超過 m×ATR。同一根若停利與停損都碰到，先算停損。",
  "資料結束時還沒出場的單不列入勝率。",
];

const STAT_RULES_F = [
  "目前統計使用 F 勝率優先。這仍是載入區間上的簡單歷史統計，不是完整回測。",
  "每一根訊號只用當時已確認的轉折，不偷看後面的 K 棒。",
  "進場條件與原始規則相同，但訊號 K 棒必須收在交易方向：做多要收盤高於開盤，做空要收盤低於開盤。",
  "停利：軌道單看到該根中線；框單看到框的中點。停利價必須在進場價的獲利方向。",
  "停損：盤中碰到軌道外側，或框單的框底／框頂外側，距離為進場當根 ATR 的 1.5 倍。做多軌道停在下軌下方，做空軌道停在上軌上方；框單做多停在框底下方，做空停在框頂上方。跳空穿過停損價時，以該根開盤價成交。同一根若停利與停損都碰到，先算停損。",
  "5 分與 60 分若交易日改變仍未出場，以進場日最後一根收盤價平倉，原因記為收盤前平倉。資料在進場日結束時，也以最後一根收盤價平倉。日 K 每根已是當日收盤，所以不會只因下一根換日就平倉。",
  "每筆來回扣 2 點。勝率、平均損益與最大回撤用扣成本後的淨損益；畫面同時列出毛損益。",
];

const STAT_RULES_SWING = [
  "目前統計使用日K做多短波段。只做多，可留倉過夜。這仍是載入區間上的簡單歷史統計，不是完整回測。",
  "行情先看當時已確認的主通道方向；沒有通道時改看區間框。",
  "上升通道：低點距下軌在 0.15×ATR 內，且收盤沒有低於下軌超過 0.5×ATR，收盤做多，目標上軌。",
  "下降通道：低點距下軌在 0.35×ATR 內，且收盤沒有跌破下軌，收盤做多，目標中線。這類單標記為下降軌道中的多單。",
  "沒有通道時：低點靠近框底做多，目標框頂。",
  "停損：收盤低於下軌或框底超過 0.5×ATR，或盤中低點碰到下軌或框底下方 1×ATR。跳空穿過停損價時，以開盤價成交。同一根先算停損。",
  "持有滿 20 根仍未出場，以該根收盤價平倉。每筆來回扣 2 點。資料結束時還沒出場的單不列入勝率。",
];

function runStats(
  bars: Bar[],
  mode: EdgeMode,
  params: AnalysisParams,
  liveLast: boolean,
  timeframe: Timeframe,
): StatsResult {
  const useF = params.ruleSet === "F";
  const useSwing = params.ruleSet === "swing";
  const ruleSet: RuleSet = useSwing ? "swing" : useF ? "F" : "original";
  const costPoints = Number.isFinite(params.costPoints) ? params.costPoints : 2;
  const rules = useSwing ? STAT_RULES_SWING : useF ? STAT_RULES_F : STAT_RULES;
  const last = bars.length - 1 - (liveLast ? 1 : 0);
  const samples: TradeStat[] = [];
  const grossPnls: number[] = [];
  let open = 0;
  if (last < params.atrLen + 5) {
    return {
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
      samples,
      rules,
      ruleSet,
    };
  }

  const atr = atrSeries(bars, params.atrLen);
  const flattenDaily = useF && timeframe !== "1d";
  let i = params.atrLen + 2;
  while (i <= last) {
    const snap = snapshot(bars, mode, params, i);
    const setup = useSwing ? swingEntry(bars, snap, params, i) : entrySetup(bars, snap, params, i);
    if (!setup) {
      i++;
      continue;
    }
    const entry = bars[i].close;
    const entryAtr = atr[i] || snap.atr;
    let exitIndex = -1;
    let exitPrice = entry;
    let reason = "";
    for (let j = i + 1; j <= last; j++) {
      if (flattenDaily && bars[j].tradeDate !== bars[i].tradeDate) {
        exitIndex = j - 1;
        exitPrice = bars[j - 1].close;
        reason = "收盤前平倉";
        break;
      }
      const managed = manageTrade(bars, mode, params, setup, i, j, atr[j] || snap.atr, entryAtr);
      if (managed) {
        exitIndex = j;
        exitPrice = managed.price;
        reason = managed.reason;
        break;
      }
    }
    if (exitIndex < 0) {
      if (useF) {
        exitIndex = last;
        exitPrice = bars[last].close;
        reason = bars[last].tradeDate === bars[i].tradeDate ? "收盤前平倉" : "資料結束平倉";
      } else {
        open++;
        break;
      }
    }
    const gross = setup.side === "long" ? exitPrice - entry : entry - exitPrice;
    const pnl = useF || useSwing ? gross - costPoints : gross;
    grossPnls.push(gross);
    samples.push({
      entryIndex: i,
      exitIndex,
      side: setup.side,
      entry,
      exit: exitPrice,
      pnl,
      reason,
      setup: setup.label,
    });
    i = exitIndex + 1;
  }

  const wins = samples.filter((t) => t.pnl > 0);
  const losses = samples.filter((t) => t.pnl <= 0);
  let equity = 0;
  let peak = 0;
  let maxDd = 0;
  for (const t of samples) {
    equity += t.pnl;
    peak = Math.max(peak, equity);
    maxDd = Math.max(maxDd, peak - equity);
  }
  const avg = (xs: number[]) => (xs.length ? xs.reduce((s, n) => s + n, 0) / xs.length : null);
  return {
    trades: samples.length,
    wins: wins.length,
    losses: losses.length,
    winRate: samples.length ? wins.length / samples.length : null,
    avgPnl: avg(samples.map((t) => t.pnl)),
    avgWin: avg(wins.map((t) => t.pnl)),
    avgLoss: avg(losses.map((t) => t.pnl)),
    avgGross: avg(grossPnls),
    avgNet: avg(samples.map((t) => t.pnl)),
    maxDrawdown: maxDd,
    openTrades: open,
    samples: samples.slice(-12),
    rules,
    ruleSet,
  };
}

interface Setup {
  side: "long" | "short";
  label: string;
  kind: "channel" | "box";
  channel?: ChannelLine;
  boxTop?: number;
  boxBottom?: number;
  targetSpan?: number;
  regime?: "up" | "down" | "box";
}

function entrySetup(bars: Bar[], snap: Snapshot, params: AnalysisParams, i: number): Setup | null {
  const bar = bars[i];
  const tol = params.touchTolAtr * snap.atr;
  const br = params.breakM * snap.atr;
  const box = [...snap.boxes].reverse().find((b) => (b.kind === "range" || b.kind === "pullback") && b.i2 < i);
  const prev = bars[i - 1];
  const span = snap.forceUnit ?? (box ? box.top - box.bottom : 0);
  if (box && prev && bar.close > box.top + br && prev.close <= box.top + br && box.top + span > bar.close) {
    return confirmEntry(bars, params, i, {
      side: "long",
      label: "框頂突破",
      kind: "box",
      boxTop: box.top,
      boxBottom: box.bottom,
      targetSpan: span,
    });
  }
  if (box && prev && bar.close < box.bottom - br && prev.close >= box.bottom - br && box.bottom - span < bar.close) {
    return confirmEntry(bars, params, i, {
      side: "short",
      label: "框底跌破",
      kind: "box",
      boxTop: box.top,
      boxBottom: box.bottom,
      targetSpan: span,
    });
  }

  const ch = activeChannel(snap, bars, i, params);
  if (!ch) return null;
  const { lower, upper } = channelBounds(ch, i);
  if (bar.close < lower - br || bar.close > upper + br) return null;
  if (ch.direction === "up" && bar.close <= lower + tol && bar.close >= lower - br && upper > bar.close) {
    return confirmEntry(bars, params, i, { side: "long", label: "下軌偏多", kind: "channel", channel: ch });
  }
  if (ch.direction === "down" && bar.close >= upper - tol && bar.close <= upper + br && lower < bar.close) {
    return confirmEntry(bars, params, i, { side: "short", label: "上軌偏空", kind: "channel", channel: ch });
  }
  return null;
}

function swingEntry(bars: Bar[], snap: Snapshot, params: AnalysisParams, i: number): Setup | null {
  const bar = bars[i];
  const atr = snap.atr || 1;
  const ch = activeChannel(snap, bars, i, params);
  if (ch) {
    const { lower, upper } = channelBounds(ch, i);
    if (upper <= bar.close) return null;
    if (ch.direction === "up") {
      if (Math.abs(bar.low - lower) <= 0.15 * atr && bar.close >= lower - 0.5 * atr) {
        return { side: "long", label: "上升軌道下軌做多", kind: "channel", channel: ch, regime: "up" };
      }
      return null;
    }
    if (Math.abs(bar.low - lower) <= 0.35 * atr && bar.close >= lower) {
      return { side: "long", label: "下降軌道中的多單", kind: "channel", channel: ch, regime: "down" };
    }
    return null;
  }
  const box = [...snap.boxes].reverse().find((b) => (b.kind === "range" || b.kind === "pullback") && b.i2 < i);
  if (!box) return null;
  if (Math.abs(bar.low - box.bottom) <= 0.15 * atr && bar.close >= box.bottom - 0.5 * atr && bar.close <= box.top) {
    return { side: "long", label: "框底做多", kind: "box", boxTop: box.top, boxBottom: box.bottom, regime: "box" };
  }
  void params;
  return null;
}

function confirmEntry(bars: Bar[], params: AnalysisParams, i: number, setup: Setup): Setup | null {
  if (params.ruleSet !== "F") return setup;
  const bar = bars[i];
  if (setup.side === "long" && !(bar.close > bar.open)) return null;
  if (setup.side === "short" && !(bar.close < bar.open)) return null;
  return setup;
}

function stopFill(bar: Bar, side: "long" | "short", stop: number): number | null {
  if (side === "long") {
    if (bar.open <= stop) return bar.open;
    if (bar.low <= stop) return stop;
    return null;
  }
  if (bar.open >= stop) return bar.open;
  if (bar.high >= stop) return stop;
  return null;
}

function targetFill(bar: Bar, side: "long" | "short", target: number, entry: number): number | null {
  if (side === "long") {
    if (!(target > entry)) return null;
    if (bar.open >= target) return bar.open;
    if (bar.high >= target) return target;
    return null;
  }
  if (!(target < entry)) return null;
  if (bar.open <= target) return bar.open;
  if (bar.low <= target) return target;
  return null;
}

function manageTrade(
  bars: Bar[],
  mode: EdgeMode,
  params: AnalysisParams,
  setup: Setup,
  entryIndex: number,
  j: number,
  atrJ: number,
  entryAtr: number,
): { price: number; reason: string } | null {
  const bar = bars[j];
  if (params.ruleSet === "swing") return manageSwing(bars, params, setup, entryIndex, j, atrJ);
  if (params.ruleSet === "F") {
    const stopAtrK = Number.isFinite(params.stopAtrK) ? params.stopAtrK : 1.5;
    const pad = stopAtrK * entryAtr;
    const entry = bars[entryIndex].close;
    if (setup.kind === "channel" && setup.channel) {
      const { lower, upper } = channelBounds(setup.channel, j);
      const stop = setup.side === "long" ? lower - pad : upper + pad;
      const stopped = stopFill(bar, setup.side, stop);
      if (stopped != null) return { price: stopped, reason: "碰到 ATR 停損" };
      const mid = (lower + upper) / 2;
      const targeted = targetFill(bar, setup.side, mid, entry);
      if (targeted != null) return { price: targeted, reason: "碰到中線停利" };
      return null;
    }
    const top = setup.boxTop ?? bar.close;
    const bot = setup.boxBottom ?? bar.close;
    const stop = setup.side === "long" ? bot - pad : top + pad;
    const stopped = stopFill(bar, setup.side, stop);
    if (stopped != null) return { price: stopped, reason: "碰到 ATR 停損" };
    const mid = (top + bot) / 2;
    const targeted = targetFill(bar, setup.side, mid, entry);
    if (targeted != null) return { price: targeted, reason: "碰到框中點停利" };
    return null;
  }
  const br = params.breakM * atrJ;
  if (setup.kind === "channel" && setup.channel) {
    // Freeze the channel known at entry. The rail is a straight line, so its later price was already determined.
    const { lower, upper } = channelBounds(setup.channel, j);
    if (setup.side === "long") {
      if (bar.close < lower - br) return { price: bar.close, reason: "收盤破下軌停損" };
      if (upper > bars[entryIndex].close && bar.high >= upper) return { price: upper, reason: "碰到上軌停利" };
    } else {
      if (bar.close > upper + br) return { price: bar.close, reason: "收盤破上軌停損" };
      if (lower < bars[entryIndex].close && bar.low <= lower) return { price: lower, reason: "碰到下軌停利" };
    }
    return null;
  }
  const top = setup.boxTop ?? bar.close;
  const bot = setup.boxBottom ?? bar.close;
  const span = setup.targetSpan ?? top - bot;
  if (setup.side === "long") {
    const target = top + span;
    if (bar.close < top - br) return { price: bar.close, reason: "跌回框頂下方停損" };
    if (target > bars[entryIndex].close && bar.high >= target) return { price: target, reason: "到達力道投影停利" };
  } else {
    const target = bot - span;
    if (bar.close > bot + br) return { price: bar.close, reason: "站回框底上方停損" };
    if (target < bars[entryIndex].close && bar.low <= target) return { price: target, reason: "到達力道投影停利" };
  }
  void mode;
  void entryIndex;
  void bars;
  return null;
}

function manageSwing(
  bars: Bar[],
  params: AnalysisParams,
  setup: Setup,
  entryIndex: number,
  j: number,
  atrJ: number,
): { price: number; reason: string } | null {
  const bar = bars[j];
  const atr = atrJ || 1;
  const entry = bars[entryIndex].close;
  let lower: number;
  let target: number;
  let targetReason: string;
  if (setup.kind === "channel" && setup.channel) {
    const bounds = channelBounds(setup.channel, j);
    lower = bounds.lower;
    if (setup.regime === "down") {
      target = (bounds.lower + bounds.upper) / 2;
      targetReason = "碰到中線停利";
    } else {
      target = bounds.upper;
      targetReason = "碰到上軌停利";
    }
  } else {
    lower = setup.boxBottom ?? bar.close;
    target = setup.boxTop ?? bar.close;
    targetReason = "碰到框頂停利";
  }
  const stopped = stopFill(bar, "long", lower - atr);
  if (stopped != null) return { price: stopped, reason: "碰到盤中停損" };
  const targeted = targetFill(bar, "long", target, entry);
  if (targeted != null) return { price: targeted, reason: targetReason };
  if (bar.close < lower - 0.5 * atr) return { price: bar.close, reason: "收盤跌破停損" };
  const timeBars = Number.isFinite(params.swingTimeBars) ? Math.max(1, Math.round(params.swingTimeBars)) : 20;
  if (j - entryIndex >= timeBars) return { price: bar.close, reason: "時間停損" };
  return null;
}

function classifyState(
  bars: Bar[],
  snap: Snapshot,
  params: AnalysisParams,
  asOf: number,
): { label: "趨勢向上" | "趨勢向下" | "盤整"; reason: string } {
  const ch = activeChannel(snap, bars, asOf, params);
  const close = bars[asOf].close;
  const atr = snap.atr || 1;
  const look = Math.min(12, asOf);
  const slopeMove = ch ? ch.slope * look : 0;
  const slopeText = ch ? `軌道斜率 ${look} 根約 ${slopeMove >= 0 ? "+" : ""}${slopeMove.toFixed(0)} 點` : "尚無清楚軌道";
  const significant = Boolean(ch && ch.insideRatio >= 0.6 && Math.abs(slopeMove) >= 0.6 * atr);

  const boxes = snap.boxes.filter((b) => (b.kind === "range" || b.kind === "pullback") && b.i2 >= asOf - 12);
  const lastBox = boxes.at(-1) ?? null;
  const prevBox = boxes.length >= 2 ? boxes[boxes.length - 2] : null;
  const tol = params.touchTolAtr * atr;
  const insideBox = Boolean(lastBox && close <= lastBox.top + tol && close >= lastBox.bottom - tol);
  let stack: "up" | "down" | "flat" = "flat";
  if (lastBox && prevBox) {
    if (lastBox.bottom > prevBox.bottom + 0.2 * atr && lastBox.top >= prevBox.top - tol) stack = "up";
    else if (lastBox.top < prevBox.top - 0.2 * atr && lastBox.bottom <= prevBox.bottom + tol) stack = "down";
  }
  const boxText = lastBox ? `目前框 ${lastBox.bottom.toFixed(0)}–${lastBox.top.toFixed(0)}` : "目前沒有完整區間框";

  let brokeUp = false;
  let brokeDown = false;
  let posText = "";
  if (ch) {
    const { lower, upper } = channelBounds(ch, asOf);
    const br = params.breakM * atr;
    brokeUp = close > upper + br;
    brokeDown = close < lower - br;
    posText = brokeUp ? "收盤在上軌外" : brokeDown ? "收盤在下軌外" : "價格在軌道內";
  }

  if (significant && ch?.direction === "up" && !brokeDown && stack !== "down") {
    return {
      label: "趨勢向上",
      reason: `${slopeText}，${posText}${stack === "up" ? "，框往上堆" : ""}。${boxText}。`,
    };
  }
  if (significant && ch?.direction === "down" && !brokeUp && stack !== "up") {
    return {
      label: "趨勢向下",
      reason: `${slopeText}，${posText}${stack === "down" ? "，框往下堆" : ""}。${boxText}。`,
    };
  }
  if (insideBox && lastBox) {
    return {
      label: "盤整",
      reason: `價格停在同一框內，${boxText}。${slopeText}，還不夠當成趨勢。`,
    };
  }
  if (stack === "up" && !brokeDown && slopeMove > 0) {
    return { label: "趨勢向上", reason: `框往上堆，${boxText}。${slopeText}。` };
  }
  if (stack === "down" && !brokeUp && slopeMove < 0) {
    return { label: "趨勢向下", reason: `框往下堆，${boxText}。${slopeText}。` };
  }
  return {
    label: "盤整",
    reason: `${slopeText}，${boxText}${insideBox ? "，價格仍在框內" : "，框沒有單向堆疊"}。`,
  };
}

function describeSituation(
  bars: Bar[],
  snap: Snapshot,
  params: AnalysisParams,
  asOf: number,
  stateLabel: "趨勢向上" | "趨勢向下" | "盤整",
): {
  position: string;
  support: number | null;
  supportName: string;
  resistance: number | null;
  resistanceName: string;
  hint: string;
  stop: number | null;
  stopNote: string;
} {
  const close = bars[asOf].close;
  const atr = snap.atr || 1;
  const tol = params.touchTolAtr * atr;
  const br = params.breakM * atr;
  const ch = activeChannel(snap, bars, asOf, params);
  const box = [...snap.boxes].reverse().find((b) => (b.kind === "range" || b.kind === "pullback") && b.i2 >= asOf - 12) ?? null;
  const levels: { price: number; name: string }[] = [];
  if (ch) {
    const { lower, upper } = channelBounds(ch, asOf);
    levels.push({ price: lower, name: "下軌" }, { price: upper, name: "上軌" });
    levels.push({ price: (lower + upper) / 2, name: "中線" });
  }
  if (box) levels.push({ price: box.bottom, name: "框底" }, { price: box.top, name: "框頂" });

  const below = levels.filter((lv) => lv.price <= close + tol).sort((a, b) => b.price - a.price);
  const above = levels.filter((lv) => lv.price >= close - tol).sort((a, b) => a.price - b.price);
  const support = below[0] ?? null;
  const resistance = above.find((lv) => lv.price >= close - 0.01) ?? above[0] ?? null;

  const bits: string[] = [];
  if (ch) {
    const { lower, upper } = channelBounds(ch, asOf);
    const mid = (lower + upper) / 2;
    if (close > upper + br) bits.push("收盤破上軌");
    else if (close < lower - br) bits.push("收盤破下軌");
    else if (Math.abs(close - upper) <= tol || bars[asOf].high >= upper - tol) bits.push("靠近上軌");
    else if (Math.abs(close - lower) <= tol || bars[asOf].low <= lower + tol) bits.push("靠近下軌");
    else if (Math.abs(close - mid) <= tol) bits.push("靠近中線");
    else bits.push(close > mid ? "在軌道上半" : "在軌道下半");
  }
  if (box) {
    if (close > box.top + br) bits.push("在框頂上方");
    else if (close < box.bottom - br) bits.push("在框底下方");
    else if (Math.abs(close - box.top) <= tol) bits.push("靠近框頂");
    else if (Math.abs(close - box.bottom) <= tol) bits.push("靠近框底");
    else if (close <= box.top && close >= box.bottom) bits.push("在框內");
  }

  let hint = "等待";
  let stop: number | null = null;
  let stopNote = "";
  const brokeUp = Boolean(ch && close > channelBounds(ch, asOf).upper + br) || Boolean(box && close > box.top + br);
  const brokeDown = Boolean(ch && close < channelBounds(ch, asOf).lower - br) || Boolean(box && close < box.bottom - br);
  if (brokeUp || brokeDown) {
    hint = "破線";
    if (brokeDown) {
      const rail = ch ? channelBounds(ch, asOf).lower : box?.bottom ?? close;
      stop = rail - br;
      stopNote = "收盤跌破，停損參考在破線位置外側；站回前不反向";
    } else {
      const rail = ch && close > channelBounds(ch, asOf).upper + br ? channelBounds(ch, asOf).upper : box?.top ?? close;
      stop = rail;
      stopNote = "收盤向上破線，停損參考為被突破的軌道或框邊；等回測，不追價";
    }
  } else if (box && (box.status === "retest" || box.status === "false-break")) {
    hint = box.status === "false-break" ? "假突破，先等待" : "突破回測中";
    stop = close >= (box.top + box.bottom) / 2 ? box.top - br : box.bottom + br;
    stopNote = `回測失守的停損參考 ${stop.toFixed(0)}`;
  } else if (box && box.status === "inside" && close <= box.top && close >= box.bottom) {
    hint = "等待";
    stop = null;
    stopNote = `框內先等，向上突破看 ${ (box.top + br).toFixed(0) }，向下跌破看 ${ (box.bottom - br).toFixed(0) }`;
  } else if (ch && Math.abs(close - channelBounds(ch, asOf).lower) <= tol * 1.4) {
    hint = "偏多找下軌";
    stop = channelBounds(ch, asOf).lower - br;
    stopNote = `收盤跌破下軌再超過 ${params.breakM}×ATR 就停`;
  } else if (ch && Math.abs(close - channelBounds(ch, asOf).upper) <= tol * 1.4) {
    hint = "偏空找上軌";
    stop = channelBounds(ch, asOf).upper + br;
    stopNote = `收盤突破上軌再超過 ${params.breakM}×ATR 就停`;
  } else if (stateLabel === "趨勢向上" && ch) {
    hint = "偏多找下軌";
    stop = channelBounds(ch, asOf).lower - br;
    stopNote = "上升軌道裡等回到下軌，不追高";
  } else if (stateLabel === "趨勢向下" && ch) {
    hint = "偏空找上軌";
    stop = channelBounds(ch, asOf).upper + br;
    stopNote = "下降軌道裡等回到上軌，不追空";
  } else {
    hint = "等待";
    stopNote = "位置不清楚，先等靠近軌道或框邊";
  }

  return {
    position: bits.join("，") || "位置未明",
    support: support?.price ?? null,
    supportName: support?.name ?? "",
    resistance: resistance?.price ?? null,
    resistanceName: resistance?.name ?? "",
    hint,
    stop,
    stopNote,
  };
}

export function overallState(
  daily: { label: "趨勢向上" | "趨勢向下" | "盤整" } | undefined,
  hourly: { label: "趨勢向上" | "趨勢向下" | "盤整" } | undefined,
  fast: { label: "趨勢向上" | "趨勢向下" | "盤整" } | undefined,
): { label: "趨勢向上" | "趨勢向下" | "盤整"; reason: string } {
  if (hourly && hourly.label !== "盤整") {
    return { label: hourly.label, reason: `大格局看 60 分：${hourly.label}${fast ? `；5 分目前${fast.label}` : ""}` };
  }
  if (daily && daily.label !== "盤整" && (!hourly || hourly.label === "盤整")) {
    return { label: "盤整", reason: `60 分盤整，日K 為${daily.label}，先等 60 分表態` };
  }
  if (fast && fast.label !== "盤整") {
    return { label: "盤整", reason: `60 分仍盤整，5 分雖${fast.label}，先不當成整體趨勢` };
  }
  return { label: "盤整", reason: "60 分與 5 分都還在盤整" };
}

export function analyze(
  bars: Bar[],
  mode: EdgeMode,
  params: AnalysisParams,
  timeframe: Timeframe,
  liveLast = false,
  showGaps = true,
  withStats = true,
): AnalysisResult {
  if (bars.length < 8) {
    return {
      direction: "range",
      state: { label: "盤整", reason: "K 棒不足，先視為盤整。" },
      situation: {
        position: "資料不足",
        support: null,
        supportName: "",
        resistance: null,
        resistanceName: "",
        hint: "等待",
        stop: null,
        stopNote: "",
      },
      atr: 0,
      swings: [],
      channels: [],
      boxes: [],
      hints: [],
      forceUnit: null,
      oneToOne: null,
      timeWave: null,
      summary: ["K 棒不足，還不能畫軌道。"],
      stats: withStats ? runStats(bars, mode, params, liveLast, timeframe) : emptyStats(params),
    };
  }
  const asOf = bars.length - 1;
  const snap = snapshot(bars, mode, params, asOf, showGaps);
  const hints = hintsAt(bars, snap, params, asOf);
  const wave = timeWave(bars, asOf);
  const state = classifyState(bars, snap, params, asOf);
  const situation = describeSituation(bars, snap, params, asOf, state.label);
  const summary = [
    `${state.label}：${state.reason}`,
    snap.direction === "up" ? "近端轉折墊高，先看上升軌道，多在下軌、空在上軌。" : snap.direction === "down" ? "近端轉折墊低，先看下降軌道，空在上軌。" : "方向不明，先看區間框，等突破。",
    `目前 ATR ${snap.atr.toFixed(1)} 點。轉折確認：反向 ${params.reversalK}×ATR。破軌：收盤超過軌道 ${params.breakM}×ATR。`,
    mode === "wick" ? "框邊與錨點使用影線極值。" : "框邊與錨點使用實體高低。",
  ];
  if (snap.oneToOne) summary.push(snap.oneToOne);
  if (wave) summary.push(wave);
  return {
    direction: snap.direction,
    state,
    situation,
    atr: snap.atr,
    swings: snap.pivots.filter((p) => p.confirmIndex <= asOf),
    channels: snap.channels,
    boxes: snap.boxes,
    hints,
    forceUnit: snap.forceUnit,
    oneToOne: snap.oneToOne,
    timeWave: wave,
    summary,
    stats: withStats ? runStats(bars, mode, params, liveLast, timeframe) : emptyStats(params),
  };
}

function emptyStats(params: AnalysisParams): StatsResult {
  return {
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
    ruleSet: params.ruleSet,
  };
}
