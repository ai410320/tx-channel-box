"use client";

import { useEffect, useRef, useState } from "react";
import {
  CandlestickSeries,
  ColorType,
  CrosshairMode,
  HistogramSeries,
  createChart,
  type IChartApi,
  type ISeriesApi,
  type UTCTimestamp,
} from "lightweight-charts";
import { channelBounds, railPrice } from "@/lib/analysis";
import { formatTaipei } from "@/lib/time";
import type { AnalysisResult, Bar, ChannelLine, MarketPayload } from "@/lib/types";

interface Props {
  bars: Bar[];
  analysis: AnalysisResult | null;
  payload: MarketPayload | null;
  showNight: boolean;
}

export function CandleChart({ bars, analysis, payload, showNight }: Props) {
  const host = useRef<HTMLDivElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const chartRef = useRef<IChartApi | null>(null);
  const candleRef = useRef<ISeriesApi<"Candlestick"> | null>(null);
  const volumeRef = useRef<ISeriesApi<"Histogram"> | null>(null);
  const [cross, setCross] = useState("移動十字線可看開高低收");

  useEffect(() => {
    if (!host.current) return;
    const chart = createChart(host.current, {
      autoSize: true,
      layout: { background: { type: ColorType.Solid, color: "#0d1115" }, textColor: "#c5d2dc" },
      grid: { vertLines: { color: "#1b242c" }, horzLines: { color: "#1b242c" } },
      crosshair: { mode: CrosshairMode.Normal },
      rightPriceScale: { borderColor: "#2c3844" },
      timeScale: { borderColor: "#2c3844", timeVisible: true, secondsVisible: false },
      localization: {
        timeFormatter: (t: number) => formatTaipei(t, true),
      },
    });
    const candles = chart.addSeries(CandlestickSeries, {
      upColor: "#e25b5b",
      downColor: "#3dbe8c",
      borderUpColor: "#e25b5b",
      borderDownColor: "#3dbe8c",
      wickUpColor: "#e25b5b",
      wickDownColor: "#3dbe8c",
    });
    const volume = chart.addSeries(HistogramSeries, {
      priceFormat: { type: "volume" },
      priceScaleId: "vol",
    });
    chart.priceScale("vol").applyOptions({ scaleMargins: { top: 0.82, bottom: 0 } });
    chartRef.current = chart;
    candleRef.current = candles;
    volumeRef.current = volume;

    const onMove = () => draw();
    chart.timeScale().subscribeVisibleLogicalRangeChange(onMove);
    chart.subscribeCrosshairMove((param) => {
      if (!param.time || !candleRef.current) return;
      const data = param.seriesData.get(candleRef.current) as { open: number; high: number; low: number; close: number } | undefined;
      if (!data) return;
      const t = typeof param.time === "number" ? param.time : 0;
      setCross(`${formatTaipei(t)}　開 ${data.open}　高 ${data.high}　低 ${data.low}　收 ${data.close}`);
    });

    const ro = new ResizeObserver(() => draw());
    ro.observe(host.current);

    function draw() {
      const cvs = canvas.current;
      const ch = chartRef.current;
      const series = candleRef.current;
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
      if (!analysis) return;

      for (const box of analysis.boxes) {
        const x1 = xOf(box.i1);
        const x2 = xOf(Math.max(box.i2, box.i1 + 1));
        const y1 = yOf(box.top);
        const y2 = yOf(box.bottom);
        if (x1 == null || x2 == null || y1 == null || y2 == null) continue;
        ctx.fillStyle = box.kind === "projection" ? "rgba(126,182,255,0.10)" : box.kind === "rose" ? "rgba(224,177,90,0.12)" : "rgba(224,177,90,0.08)";
        ctx.strokeStyle = box.kind === "projection" ? "rgba(126,182,255,0.85)" : "rgba(224,177,90,0.8)";
        ctx.lineWidth = 1;
        ctx.fillRect(x1, y1, Math.max(2, x2 - x1), y2 - y1);
        ctx.strokeRect(x1, y1, Math.max(2, x2 - x1), y2 - y1);
        ctx.fillStyle = "#e0b15a";
        ctx.font = "11px sans-serif";
        ctx.fillText(box.label, x1 + 4, y1 - 4);
      }

      analysis.channels.forEach((channel, idx) => {
        drawChannel(ctx, channel, idx === 0, xOf, yOf, bars.length, analysis);
      });

      if (showNight && payload?.night) {
        const lines: [number, string, string][] = [
          [payload.night.high, "夜高", "#c9a0ff"],
          [payload.night.low, "夜低", "#c9a0ff"],
          [payload.night.close, "夜收", "#f0d7a2"],
        ];
        for (const [price, label, color] of lines) {
          const y = yOf(price);
          if (y == null) continue;
          ctx.strokeStyle = color;
          ctx.setLineDash([4, 4]);
          ctx.beginPath();
          ctx.moveTo(0, y);
          ctx.lineTo(rect.width, y);
          ctx.stroke();
          ctx.setLineDash([]);
          ctx.fillStyle = color;
          ctx.fillText(`${label} ${price}`, 8, y - 3);
        }
      }

      for (const hint of analysis.hints) {
        const x = xOf(hint.index);
        const y = yOf(hint.price);
        if (x == null || y == null) continue;
        ctx.fillStyle = hint.side === "long" ? "#e25b5b" : hint.side === "short" ? "#3dbe8c" : "#d5e0e8";
        ctx.beginPath();
        ctx.arc(x, y, 4, 0, Math.PI * 2);
        ctx.fill();
      }
    }

    (chart as IChartApi & { __draw?: () => void }).__draw = draw;
    return () => {
      ro.disconnect();
      chart.remove();
      chartRef.current = null;
    };
    // Recreate when the bar identity changes enough to reset the view.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [bars, analysis, payload, showNight]);

  useEffect(() => {
    const chart = chartRef.current;
    const candles = candleRef.current;
    if (!chart || !candles || !bars.length) return;
    candles.setData(
      bars.map((b) => ({
        time: b.time as UTCTimestamp,
        open: b.open,
        high: b.high,
        low: b.low,
        close: b.close,
      })),
    );
    volumeRef.current?.setData(
      bars.map((b) => ({
        time: b.time as UTCTimestamp,
        value: b.volume,
        color: b.close >= b.open ? "rgba(226,91,91,0.45)" : "rgba(61,190,140,0.45)",
      })),
    );
    chart.timeScale().fitContent();
    const draw = (chart as IChartApi & { __draw?: () => void }).__draw;
    draw?.();
  }, [bars, analysis, payload, showNight]);

  return (
    <div className="chart-wrap">
      <div className="cross">{cross}</div>
      <div className="chart" ref={host} />
      <canvas className="overlay" ref={canvas} />
    </div>
  );
}

function drawChannel(
  ctx: CanvasRenderingContext2D,
  channel: ChannelLine,
  primary: boolean,
  xOf: (i: number) => number | null,
  yOf: (p: number) => number | null,
  n: number,
  analysis: AnalysisResult,
) {
  const steps = 2;
  const color = channel.direction === "up" ? "rgba(226,91,91," : "rgba(61,190,140,";
  const last = n - 1;
  const from = channel.i1;
  const to = last + 4;
  const drawLine = (offset: number, dash: number[], alpha: number, width: number) => {
    ctx.strokeStyle = `${color}${alpha})`;
    ctx.lineWidth = width;
    ctx.setLineDash(dash);
    ctx.beginPath();
    let started = false;
    for (let i = from; i <= to; i++) {
      const price = railPrice(channel, Math.min(i, last)) + offset;
      const x = xOf(Math.min(i, last));
      const y = yOf(price);
      if (x == null || y == null) continue;
      const xx = i > last ? (xOf(last) ?? x) + (i - last) * 8 : x;
      if (!started) {
        ctx.moveTo(xx, y);
        started = true;
      } else ctx.lineTo(xx, y);
    }
    ctx.stroke();
    ctx.setLineDash([]);
  };

  const sign = channel.direction === "up" ? 1 : -1;
  drawLine(0, [], primary ? 0.95 : 0.45, primary ? 2 : 1);
  drawLine(sign * channel.width, [], primary ? 0.95 : 0.45, primary ? 2 : 1);
  if (primary) {
    drawLine(sign * channel.width * 0.5, [5, 4], 0.8, 1);
    for (let s = 1; s <= steps; s++) {
      drawLine(sign * channel.width * (s + 1), [2, 3], 0.35, 1);
      drawLine(-sign * channel.width * s, [2, 3], 0.35, 1);
    }
  }
  void channelBounds;
  void analysis;
}
