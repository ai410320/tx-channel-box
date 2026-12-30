"use client";

import { useEffect, useRef, useState } from "react";
import {
  CandlestickSeries,
  ColorType,
  CrosshairMode,
  HistogramSeries,
  LineSeries,
  LineStyle,
  createChart,
  type IChartApi,
  type ISeriesApi,
  type LogicalRange,
  type UTCTimestamp,
} from "lightweight-charts";
import { channelBounds, railPrice } from "@/lib/analysis";
import { chartTimeUnix, formatAxisTick, formatBarCrosshair } from "@/lib/barTime";
import { CHART } from "@/lib/chartPalette";
import { closedDailyBars, deductZone, formatPoints, movingAverage, nextDeduct, type DeductZone } from "@/lib/maZones";
import { previousClose, sessionRangeFromChart } from "@/lib/sessionRange";
import type { AnalysisResult, Bar, ChannelLine, MarketPayload, SessionRange, Timeframe } from "@/lib/types";

interface Props {
  bars: Bar[];
  analysis: AnalysisResult | null;
  payload: MarketPayload | null;
  showNight: boolean;
  timeframe: Timeframe;
  showMa60Deduct?: boolean;
  showMa20Deduct?: boolean;
}

export function CandleChart({ bars, analysis, payload, showNight, timeframe, showMa60Deduct = true, showMa20Deduct = true }: Props) {
  const host = useRef<HTMLDivElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const chartRef = useRef<IChartApi | null>(null);
  const candleRef = useRef<ISeriesApi<"Candlestick"> | null>(null);
  const volumeRef = useRef<ISeriesApi<"Histogram"> | null>(null);
  const ma20Ref = useRef<ISeriesApi<"Line"> | null>(null);
  const ma60Ref = useRef<ISeriesApi<"Line"> | null>(null);
  const barsRef = useRef(bars);
  const analysisRef = useRef(analysis);
  const payloadRef = useRef(payload);
  const showNightRef = useRef(showNight);
  const timeframeRef = useRef(timeframe);
  const showMa60Ref = useRef(showMa60Deduct);
  const showMa20Ref = useRef(showMa20Deduct);
  const scaleRef = useRef<{ low: number; high: number } | null>(null);
  const shownBarsRef = useRef<Bar[]>([]);
  const shownKeyRef = useRef("");
  const rightPadRef = useRef(12);
  const adjustingRef = useRef(false);
  const drawRef = useRef<() => void>(() => {});
  const [cross, setCross] = useState("移動十字線可看開高低收");

  barsRef.current = bars;
  analysisRef.current = analysis;
  payloadRef.current = payload;
  showNightRef.current = showNight;
  timeframeRef.current = timeframe;
  showMa60Ref.current = showMa60Deduct;
  showMa20Ref.current = showMa20Deduct;

  useEffect(() => {
    if (!host.current) return;
    const chart = createChart(host.current, {
      autoSize: true,
      layout: { background: { type: ColorType.Solid, color: "#0d1115" }, textColor: "#c5d2dc" },
      grid: { vertLines: { color: "#1b242c" }, horzLines: { color: "#1b242c" } },
      crosshair: {
        mode: CrosshairMode.Normal,
        vertLine: { style: LineStyle.Solid },
        horzLine: { style: LineStyle.Solid },
      },
      rightPriceScale: { borderColor: "#2c3844" },
      timeScale: {
        borderColor: "#2c3844",
        timeVisible: true,
        secondsVisible: false,
        rightOffset: 12,
        tickMarkFormatter: (time: number, tickMarkType: number) => {
          const frame = timeframeRef.current;
          const bar = barsRef.current.find((item) => chartTimeUnix(item, frame) === time);
          return formatAxisTick(time, tickMarkType, frame, bar);
        },
      },
      handleScroll: { mouseWheel: true, pressedMouseMove: true, horzTouchDrag: true, vertTouchDrag: false },
      handleScale: { axisPressedMouseMove: true, mouseWheel: true, pinch: true },
      localization: {
        timeFormatter: (t: number) => {
          const frame = timeframeRef.current;
          const bar = barsRef.current.find((item) => chartTimeUnix(item, frame) === t);
          return bar ? formatBarCrosshair(bar, frame, bar) : "";
        },
      },
    });
    const candles = chart.addSeries(CandlestickSeries, {
      upColor: "#e25b5b",
      downColor: "#3dbe8c",
      borderUpColor: "#e25b5b",
      borderDownColor: "#3dbe8c",
      wickUpColor: "#e25b5b",
      wickDownColor: "#3dbe8c",
      priceLineVisible: false,
      priceLineStyle: LineStyle.Solid,
    });
    const volume = chart.addSeries(HistogramSeries, {
      priceFormat: { type: "volume" },
      priceScaleId: "vol",
    });
    chart.priceScale("vol").applyOptions({ scaleMargins: { top: 0.82, bottom: 0 } });
    candles.applyOptions({
      autoscaleInfoProvider: (original: () => { priceRange: { minValue: number; maxValue: number } | null } | null) => {
        const base = original();
        const extra = scaleRef.current;
        // Leaving the daily view can autoscale before the new bars have a price range.
        if (!base?.priceRange || !extra) return base;
        return {
          ...base,
          priceRange: {
            minValue: Math.min(base.priceRange.minValue, extra.low),
            maxValue: Math.max(base.priceRange.maxValue, extra.high),
          },
        };
      },
    });
    const ma20 = chart.addSeries(LineSeries, { color: CHART.ma20Line, lineWidth: 2, lineStyle: LineStyle.Solid, priceLineVisible: false, lastValueVisible: false, crosshairMarkerVisible: false });
    const ma60 = chart.addSeries(LineSeries, { color: CHART.ma60, lineWidth: 3, lineStyle: LineStyle.Solid, priceLineVisible: false, lastValueVisible: false, crosshairMarkerVisible: false });
    chartRef.current = chart;
    candleRef.current = candles;
    volumeRef.current = volume;
    ma20Ref.current = ma20;
    ma60Ref.current = ma60;

    const onMove = () => drawRef.current();
    chart.timeScale().subscribeVisibleLogicalRangeChange(onMove);
    chart.subscribeCrosshairMove((param) => {
      if (!param.time || !candleRef.current) return;
      const data = param.seriesData.get(candleRef.current) as { open: number; high: number; low: number; close: number } | undefined;
      if (!data) return;
      const t = typeof param.time === "number" ? param.time : 0;
      const frame = timeframeRef.current;
      const bar = barsRef.current.find((item) => chartTimeUnix(item, frame) === t);
      setCross(bar ? formatBarCrosshair(bar, frame, data) : `開 ${data.open}　高 ${data.high}　低 ${data.low}　收 ${data.close}`);
    });

    const ro = new ResizeObserver(() => drawRef.current());
    ro.observe(host.current);

    drawRef.current = () => {
      const cvs = canvas.current;
      const ch = chartRef.current;
      const series = candleRef.current;
      const currentBars = barsRef.current;
      const currentAnalysis = analysisRef.current;
      const currentPayload = payloadRef.current;
      if (!cvs || !ch || !series || !host.current) return;
      const rect = host.current.getBoundingClientRect();
      const dpr = window.devicePixelRatio || 1;
      cvs.width = Math.floor(rect.width * dpr);
      cvs.height = Math.floor(rect.height * dpr);
      cvs.style.width = `${rect.width}px`;
      cvs.style.height = `${rect.height}px`;
      const ctx = cvs.getContext("2d");
      if (!ctx) return;
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.clearRect(0, 0, rect.width, rect.height);
      const xOf = (index: number) => ch.timeScale().logicalToCoordinate(index as never);
      const yOf = (price: number) => series.priceToCoordinate(price);
      if (!currentAnalysis) return;

      const plotWidth = Math.max(80, rect.width - ch.priceScale("right").width());
      const compact = plotWidth < 560;
      const gutter = compact ? 104 : 156;
      const pad = compact ? 30 : 18;
      if (pad !== rightPadRef.current && !adjustingRef.current) {
        adjustingRef.current = true;
        rightPadRef.current = pad;
        ch.timeScale().applyOptions({ rightOffset: pad });
        if (currentBars.length) {
          if (timeframeRef.current === "1d") focusDailyDeducts(ch, currentBars, pad);
          else ch.timeScale().fitContent();
        }
        adjustingRef.current = false;
      }

      for (const box of currentAnalysis.boxes) {
        const x1 = xOf(box.i1);
        const x2 = xOf(Math.max(box.i2, box.i1 + 1));
        const y1 = yOf(box.top);
        const y2 = yOf(box.bottom);
        if (x1 == null || x2 == null || y1 == null || y2 == null) continue;
        ctx.fillStyle = box.kind === "projection" ? "rgba(86,180,233,0.12)" : "rgba(240,228,66,0.12)";
        ctx.strokeStyle = box.kind === "projection" ? CHART.projection : CHART.mid;
        ctx.lineWidth = box.kind === "projection" ? 1.5 : 2;
        ctx.setLineDash([]);
        ctx.fillRect(x1, y1, Math.max(2, x2 - x1), y2 - y1);
        ctx.strokeRect(x1, y1, Math.max(2, x2 - x1), y2 - y1);
        ctx.fillStyle = CHART.mid;
        ctx.font = "11px sans-serif";
        if (x1 + 4 + ctx.measureText(box.label).width < plotWidth - gutter) ctx.fillText(box.label, x1 + 4, y1 - 4);
      }

      const tags: EdgeTag[] = [];
      currentAnalysis.channels.forEach((channel, idx) => {
        tags.push(...drawChannel(ctx, channel, idx === 0, xOf, yOf, currentBars.length, plotWidth, currentAnalysis));
      });

      const range = currentPayload?.sessionRange ?? sessionRangeFromChart(currentBars, currentPayload?.night ?? null);
      if (range) {
        for (const line of sessionLines(range)) {
          const y = yOf(line.price);
          if (y == null) continue;
          ctx.strokeStyle = line.color;
          ctx.lineWidth = 1.5;
          ctx.setLineDash([]);
          ctx.beginPath();
          ctx.moveTo(0, y);
          ctx.lineTo(plotWidth, y);
          ctx.stroke();
          tags.push({
            y,
            text: `${line.label} ${formatPoints(line.price)}`,
            shortText: `${line.shortLabel} ${formatPoints(line.price)}`,
            color: line.color,
            priority: 4,
          });
        }
      }
      for (const line of closeLines(currentPayload, currentBars, range)) {
        const y = yOf(line.price);
        if (y == null) continue;
        ctx.strokeStyle = line.color;
        ctx.lineWidth = line.width;
        ctx.setLineDash([]);
        ctx.beginPath();
        ctx.moveTo(0, y);
        ctx.lineTo(plotWidth, y);
        ctx.stroke();
        tags.push({
          y,
          text: `${line.label} ${formatPoints(line.price)}`,
          shortText: `${line.shortLabel} ${formatPoints(line.price)}`,
          color: line.color,
          priority: line.label.includes("現價") || line.label.includes("收盤") || line.label.includes("日K收盤") ? 1 : 3,
        });
      }
      if (timeframeRef.current === "1d") {
        const closed = closedDailyBars(currentBars, Math.floor(Date.now() / 1000));
        const maTags: [number | null | undefined, string, string][] = [
          [movingAverage(closed, 20).at(-1), "MA20", CHART.ma20Line],
          [movingAverage(closed, 60).at(-1), "MA60", CHART.ma60],
        ];
        for (const [price, label, color] of maTags) {
          if (price == null) continue;
          const y = yOf(price);
          if (y == null) continue;
          tags.push({ y, text: `${label} ${formatPoints(price)}`, shortText: `${label} ${formatPoints(price)}`, color, priority: 2 });
        }
      }
      drawEdgeTags(ctx, tags, plotWidth, rect.height, compact, gutter);

      if (timeframeRef.current === "1d") {
        drawDeductOverlay(ctx, ch, series, currentBars, rect.width, showMa60Ref.current, showMa20Ref.current, plotWidth - gutter);
      }

      for (const hint of currentAnalysis.hints) {
        const x = xOf(hint.index);
        const y = yOf(hint.price);
        if (x == null || y == null) continue;
        ctx.fillStyle = hint.side === "long" ? CHART.upRail : hint.side === "short" ? CHART.downRail : CHART.text;
        ctx.beginPath();
        ctx.arc(x, y, 4, 0, Math.PI * 2);
        ctx.fill();
      }
    };

    drawRef.current();
    return () => {
      ro.disconnect();
      chart.timeScale().unsubscribeVisibleLogicalRangeChange(onMove);
      chart.remove();
      chartRef.current = null;
      candleRef.current = null;
      volumeRef.current = null;
      ma20Ref.current = null;
      ma60Ref.current = null;
      shownBarsRef.current = [];
      shownKeyRef.current = "";
    };
  }, []);

  useEffect(() => {
    const chart = chartRef.current;
    const candles = candleRef.current;
    if (!chart || !candles || !bars.length) return;

    const viewKey = payload ? `${payload.session}:${payload.timeframe}` : "";
    const previousBars = shownBarsRef.current;
    const previousRange = chart.timeScale().getVisibleLogicalRange();
    const sameView = viewKey !== "" && viewKey === shownKeyRef.current && previousBars.length > 0 && previousRange != null;

    const frame = timeframe;
    if (frame !== "1d") {
      scaleRef.current = null;
      ma20Ref.current?.setData([]);
      ma60Ref.current?.setData([]);
    }
    candles.setData(
      bars.map((b) => ({
        time: chartTimeUnix(b, frame) as UTCTimestamp,
        open: b.open,
        high: b.high,
        low: b.low,
        close: b.close,
      })),
    );
    volumeRef.current?.setData(
      bars.map((b) => ({
        time: chartTimeUnix(b, frame) as UTCTimestamp,
        value: b.volume,
        color: b.close >= b.open ? "rgba(226,91,91,0.45)" : "rgba(61,190,140,0.45)",
      })),
    );
    paintMovingAverages(bars, frame, ma20Ref.current, ma60Ref.current, scaleRef, showMa60Deduct, showMa20Deduct);

    const hostWidth = host.current?.getBoundingClientRect().width ?? 800;
    const pad = hostWidth < 620 ? 30 : 18;
    if (pad !== rightPadRef.current) {
      rightPadRef.current = pad;
      chart.timeScale().applyOptions({ rightOffset: pad });
    }

    if (!sameView || !previousRange) {
      if (frame === "1d") focusDailyDeducts(chart, bars, rightPadRef.current);
      else chart.timeScale().fitContent();
    } else {
      const restored = restoreRange(previousBars, bars, previousRange, timeframe);
      if (restored) chart.timeScale().setVisibleLogicalRange(restored);
    }

    shownBarsRef.current = bars;
    shownKeyRef.current = viewKey;
    drawRef.current();
  }, [bars, analysis, payload, showNight, timeframe, showMa60Deduct, showMa20Deduct]);

  return (
    <div className="chart-wrap">
      <div className="cross">{cross}</div>
      <div className="chart" ref={host} />
      <canvas className="overlay" ref={canvas} />
    </div>
  );
}

function paintMovingAverages(
  bars: Bar[],
  timeframe: Timeframe,
  ma20: ISeriesApi<"Line"> | null,
  ma60: ISeriesApi<"Line"> | null,
  scaleRef: { current: { low: number; high: number } | null },
  showMa60: boolean,
  showMa20: boolean,
) {
  if (timeframe !== "1d") {
    ma20?.setData([]);
    ma60?.setData([]);
    scaleRef.current = null;
    return;
  }
  const closed = closedDailyBars(bars, Math.floor(Date.now() / 1000));
  const line = (length: number) => {
    const values = movingAverage(closed, length);
    return closed.flatMap((bar, index) => {
      const value = values[index];
      return value == null ? [] : [{ time: chartTimeUnix(bar, "1d") as UTCTimestamp, value }];
    });
  };
  ma20?.setData(line(20));
  ma60?.setData(line(60));
  const zones = [
    showMa60 ? deductZone(closed, 60) : null,
    showMa20 ? deductZone(closed, 20) : null,
  ].filter((zone): zone is DeductZone => zone != null);
  if (!zones.length) {
    scaleRef.current = null;
    return;
  }
  scaleRef.current = {
    low: Math.min(...zones.map((zone) => zone.low), closed.at(-1)?.close ?? Infinity),
    high: Math.max(...zones.map((zone) => zone.high), closed.at(-1)?.close ?? -Infinity),
  };
}

function focusDailyDeducts(chart: IChartApi, bars: Bar[], rightPad: number) {
  const closed = closedDailyBars(bars, Math.floor(Date.now() / 1000));
  if (closed.length < 60) {
    chart.timeScale().fitContent();
    return;
  }
  const start = closed[Math.max(0, closed.length - 68)];
  const startIndex = bars.findIndex((bar) => bar.tradeDate === start.tradeDate && bar.time === start.time);
  if (startIndex < 0) {
    chart.timeScale().fitContent();
    return;
  }
  chart.timeScale().setVisibleLogicalRange({ from: startIndex - 1, to: bars.length + rightPad });
}

function drawDeductOverlay(
  ctx: CanvasRenderingContext2D,
  chart: IChartApi,
  series: ISeriesApi<"Candlestick">,
  bars: Bar[],
  width: number,
  showMa60: boolean,
  showMa20: boolean,
  labelLimit: number,
) {
  const closed = closedDailyBars(bars, Math.floor(Date.now() / 1000));
  const zones = [
    showMa60 ? deductZone(closed, 60) : null,
    showMa20 ? deductZone(closed, 20) : null,
  ].filter((zone): zone is DeductZone => zone != null);
  const indexOf = (closedIndex: number) => {
    const bar = closed[closedIndex];
    if (!bar) return null;
    const found = bars.findIndex((item) => item.time === bar.time && item.tradeDate === bar.tradeDate);
    return found < 0 ? null : found;
  };
  const xOf = (index: number) => chart.timeScale().logicalToCoordinate(index as never);
  const yOf = (price: number) => series.priceToCoordinate(price);
  let zoneLeft = width;
  for (const zone of zones) {
    const i1 = indexOf(zone.from);
    const i2 = indexOf(zone.to);
    const n1 = indexOf(zone.nextFrom);
    const n2 = indexOf(zone.nextTo);
    if (i1 == null || i2 == null) continue;
    const x1 = xOf(i1);
    const x2 = xOf(i2);
    const yHigh = yOf(zone.high);
    const yLow = yOf(zone.low);
    if (x1 == null || x2 == null || yHigh == null || yLow == null) continue;
    const left = Math.min(x1, x2);
    const right = Math.max(x1, x2);
    zoneLeft = Math.min(zoneLeft, left);
    const top = Math.min(yHigh, yLow);
    const height = Math.max(2, Math.abs(yLow - yHigh));
    const ma60 = zone.length === 60;
    ctx.fillStyle = ma60 ? "rgba(230,159,0,0.20)" : "rgba(0,114,178,0.28)";
    ctx.strokeStyle = ma60 ? CHART.ma60 : CHART.ma20;
    ctx.lineWidth = ma60 ? 3 : 2;
    ctx.setLineDash([]);
    ctx.fillRect(left, top, Math.max(2, right - left), height);
    ctx.strokeRect(left, top, Math.max(2, right - left), height);
    if (n1 != null && n2 != null) {
      const nx1 = xOf(n1);
      const nx2 = xOf(n2);
      const nextBars = closed.slice(zone.nextFrom, zone.nextTo + 1);
      const nextHigh = Math.max(...nextBars.map((bar) => bar.close));
      const nextLow = Math.min(...nextBars.map((bar) => bar.close));
      const nyHigh = yOf(nextHigh);
      const nyLow = yOf(nextLow);
      if (nx1 != null && nx2 != null && nyHigh != null && nyLow != null) {
        ctx.fillStyle = zone.length === 60 ? "rgba(230,159,0,0.42)" : "rgba(0,114,178,0.48)";
        ctx.fillRect(Math.min(nx1, nx2), Math.min(nyHigh, nyLow), Math.max(2, Math.abs(nx2 - nx1)), Math.max(2, Math.abs(nyLow - nyHigh)));
      }
    }
    if (width >= 520 && left + 4 + ctx.measureText(zone.label).width < labelLimit) {
      ctx.fillStyle = zone.length === 60 ? "#ffe08a" : "#b9e4ff";
      ctx.font = "11px sans-serif";
      ctx.fillText(zone.label, left + 4, Math.max(12, top - 4));
    }
  }
  for (const length of [20, 60] as const) {
    const mark = nextDeduct(closed, length);
    if (!mark) continue;
    const chartIndex = indexOf(mark.index);
    if (chartIndex == null) continue;
    const x = xOf(chartIndex);
    const y = yOf(mark.close);
    if (x == null || y == null) continue;
    const color = length === 60 ? CHART.ma60 : CHART.ma20Line;
    ctx.fillStyle = color;
    ctx.beginPath();
    ctx.moveTo(x, y - 7);
    ctx.lineTo(x + 5, y);
    ctx.lineTo(x, y + 7);
    ctx.lineTo(x - 5, y);
    ctx.closePath();
    ctx.fill();
    if (width >= 520 && x + 7 + ctx.measureText(formatPoints(mark.close)).width < labelLimit) {
      ctx.font = "10px sans-serif";
      ctx.fillText(formatPoints(mark.close), x + 7, y - 8);
    }
  }
  void zoneLeft;
}

/** Keep the same candles and zoom after a refresh. Follow the newest bar only if that bar was already on screen. */
function restoreRange(previous: Bar[], next: Bar[], range: LogicalRange, timeframe: Timeframe): LogicalRange | null {
  const width = range.to - range.from;
  if (!(width > 0) || !previous.length || !next.length) return null;
  const following = range.to >= previous.length - 1 - 1;
  if (following) {
    const rightPad = range.to - (previous.length - 1);
    const to = next.length - 1 + rightPad;
    return { from: to - width, to } as LogicalRange;
  }
  const from = mapLogical(previous, next, range.from, timeframe);
  const to = mapLogical(previous, next, range.to, timeframe);
  if (from == null || to == null || !(to > from)) return null;
  return { from, to } as LogicalRange;
}

function mapLogical(previous: Bar[], next: Bar[], logical: number, timeframe: Timeframe): number | null {
  const last = previous.length - 1;
  if (logical <= 0) {
    const index = indexOfTime(next, chartTimeUnix(previous[0], timeframe), timeframe);
    return index == null ? null : index + logical;
  }
  if (logical >= last) {
    const index = indexOfTime(next, chartTimeUnix(previous[last], timeframe), timeframe);
    return index == null ? null : index + (logical - last);
  }
  const left = Math.floor(logical);
  const frac = logical - left;
  const index = indexOfTime(next, chartTimeUnix(previous[left], timeframe), timeframe);
  if (index == null) return null;
  return index + frac;
}

function indexOfTime(bars: Bar[], time: number, timeframe: Timeframe): number | null {
  let lo = 0;
  let hi = bars.length - 1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    const stamp = chartTimeUnix(bars[mid], timeframe);
    if (stamp === time) return mid;
    if (stamp < time) lo = mid + 1;
    else hi = mid - 1;
  }
  return null;
}

interface EdgeTag {
  y: number;
  text: string;
  shortText: string;
  color: string;
  priority: number;
}

function sessionLines(range: SessionRange): { price: number; label: string; shortLabel: string; color: string }[] {
  const lines: { price: number; label: string; shortLabel: string; color: string }[] = [];
  if (range.dayHigh != null) lines.push({ price: range.dayHigh, label: "日盤高", shortLabel: "日高", color: CHART.dayLevel });
  if (range.dayLow != null) lines.push({ price: range.dayLow, label: "日盤低", shortLabel: "日低", color: CHART.dayLevel });
  if (range.nightHigh != null) lines.push({ price: range.nightHigh, label: "夜盤高", shortLabel: "夜高", color: CHART.night });
  if (range.nightLow != null) lines.push({ price: range.nightLow, label: "夜盤低", shortLabel: "夜低", color: CHART.night });
  return lines;
}

function closeLines(
  payload: MarketPayload | null,
  bars: Bar[],
  range: SessionRange | null,
): { price: number; label: string; shortLabel: string; color: string; width: number }[] {
  const lines: { price: number; label: string; shortLabel: string; color: string; width: number }[] = [];
  const shortOf = (label: string) => {
    if (label.includes("現價")) return "現價";
    if (label.includes("日K收盤") || label.includes("收盤")) return "收盤";
    if (label.includes("日盤收")) return "日收";
    if (label.includes("夜盤收")) return "夜收";
    return "前收";
  };
  const add = (price: number | null | undefined, label: string, color: string, width: number) => {
    if (price == null) return;
    const same = lines.find((line) => Math.round(line.price) === Math.round(price));
    if (same) {
      if (!same.label.includes(label)) same.label = `${same.label}／${label}`;
      same.shortLabel = shortOf(same.label);
      same.width = Math.max(same.width, width);
      return;
    }
    lines.push({ price, label, shortLabel: shortOf(label), color, width });
  };
  add(range?.dayClose, "日盤收", CHART.dayLevel, 2);
  add(range?.nightClose, "夜盤收", CHART.night, 2);
  add(payload?.gap?.prevDayClose ?? previousClose(bars), "前收", CHART.text, 1.5);
  const last = bars.at(-1)?.close;
  add(last, payload?.live ? "現價" : "收盤", "#F4F7FA", 2);
  if (payload?.timeframe === "1d") {
    const closed = closedDailyBars(bars, Math.floor(Date.now() / 1000)).at(-1)?.close;
    add(closed, "日K收盤", "#F4F7FA", 2);
  }
  return lines;
}

function drawEdgeTags(
  ctx: CanvasRenderingContext2D,
  tags: EdgeTag[],
  plotWidth: number,
  height: number,
  compact: boolean,
  gutter: number,
) {
  const ordered = tags
    .filter((tag) => tag.y >= 8 && tag.y <= height - 8)
    .sort((a, b) => a.priority - b.priority || a.y - b.y);
  const placed: { top: number; bottom: number }[] = [];
  const step = 16;
  const maxShift = compact ? 32 : 40;
  ctx.font = compact ? "bold 10px sans-serif" : "bold 11px sans-serif";
  for (const tag of ordered) {
    let text = compact ? tag.shortText : tag.text;
    let width = ctx.measureText(text).width + 8;
    if (width > gutter - 6) {
      text = tag.shortText;
      width = ctx.measureText(text).width + 8;
    }
    if (width > gutter - 4) continue;
    let top: number | null = null;
    for (const shift of [0, -step, step, -step * 2, step * 2]) {
      if (Math.abs(shift) > maxShift) continue;
      const candidate = Math.min(height - 17, Math.max(2, tag.y + shift - 8));
      if (placed.some((item) => candidate < item.bottom + 1 && candidate + 15 > item.top - 1)) continue;
      top = candidate;
      break;
    }
    if (top == null) continue;
    const left = Math.max(plotWidth - gutter + 2, plotWidth - width - 4);
    ctx.fillStyle = "rgba(13,17,21,0.9)";
    ctx.fillRect(left, top, width, 15);
    ctx.fillStyle = tag.color;
    ctx.fillText(text, left + 4, top + 12);
    placed.push({ top, bottom: top + 15 });
  }
}

function drawChannel(
  ctx: CanvasRenderingContext2D,
  channel: ChannelLine,
  primary: boolean,
  xOf: (i: number) => number | null,
  yOf: (p: number) => number | null,
  n: number,
  plotWidth: number,
  analysis: AnalysisResult,
): EdgeTag[] {
  const steps = 2;
  const color = channel.direction === "up" ? "rgba(213,94,0," : "rgba(0,158,115,";
  const ink = channel.direction === "up" ? CHART.upRail : CHART.downRail;
  const name = channel.direction === "up" ? "上升軌" : "下降軌";
  const last = n - 1;
  const from = channel.i1;
  const to = last + 4;
  const lastX = xOf(last);
  const prevX = last > 0 ? xOf(last - 1) : null;
  const barSpacing = lastX != null && prevX != null && lastX !== prevX ? lastX - prevX : 8;
  const drawLine = (offset: number, alpha: number, width: number, stroke = color) => {
    ctx.strokeStyle = stroke === color ? `${color}${alpha})` : stroke;
    ctx.lineWidth = width;
    ctx.setLineDash([]);
    ctx.beginPath();
    let started = false;
    let endX: number | null = null;
    let endY: number | null = null;
    for (let i = from; i <= to; i++) {
      const price = railPrice(channel, i) + offset;
      const y = yOf(price);
      const xx = i <= last ? xOf(i) : lastX == null ? null : lastX + (i - last) * barSpacing;
      if (xx == null || y == null) continue;
      if (!started) {
        ctx.moveTo(xx, y);
        started = true;
      } else ctx.lineTo(xx, y);
      endX = xx;
      endY = y;
    }
    if (started && endX != null && endY != null && endX < plotWidth) {
      const price = railPrice(channel, last) + offset + channel.slope * Math.max(0, (plotWidth - endX) / barSpacing);
      const y = yOf(price);
      if (y != null) ctx.lineTo(plotWidth, y);
    }
    ctx.stroke();
  };

  const sign = channel.direction === "up" ? 1 : -1;
  const railWidth = primary ? 3 : 1.25;
  drawLine(0, primary ? 0.98 : 0.38, railWidth);
  drawLine(sign * channel.width, primary ? 0.98 : 0.38, railWidth);
  drawLine(sign * channel.width * 0.5, primary ? 1 : 0.4, primary ? 2 : 1, primary ? CHART.mid : "rgba(240,228,66,0.45)");
  if (primary) {
    for (let s = 1; s <= steps; s++) {
      drawLine(sign * channel.width * (s + 1), 0.22, 1);
      drawLine(-sign * channel.width * s, 0.22, 1);
    }
  }
  const tags: EdgeTag[] = [];
  if (!primary) {
    void channelBounds;
    void analysis;
    return tags;
  }
  const edges: [number, string][] = channel.direction === "up"
    ? [[0, "下緣"], [channel.width, "上緣"], [channel.width * 0.5, "中線"]]
    : [[0, "上緣"], [-channel.width, "下緣"], [-channel.width * 0.5, "中線"]];
  for (const [offset, edge] of edges) {
    const price = railPrice(channel, last) + offset;
    const y = yOf(price);
    if (y == null) continue;
    tags.push({
      y,
      text: `${name} ${edge} ${formatPoints(price)}`,
      shortText: `${edge} ${formatPoints(price)}`,
      color: edge === "中線" ? CHART.mid : ink,
      priority: 2,
    });
  }
  void channelBounds;
  void analysis;
  return tags;
}
