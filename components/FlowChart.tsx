"use client";

import { useEffect, useRef, useState } from "react";
import { ColorType, CrosshairMode, LineSeries, LineStyle, createChart, type IChartApi, type ISeriesApi, type UTCTimestamp } from "lightweight-charts";
import type { FlowPoint } from "@/lib/flowCharts";

export interface FlowSeries {
  name: string;
  color: string;
  data: FlowPoint[];
  axis?: "left" | "right";
  dashed?: boolean;
}

function labelOf(time: unknown): string {
  if (typeof time === "string") return time;
  if (time && typeof time === "object" && "year" in time) {
    const day = time as { year: number; month: number; day: number };
    return `${day.year}-${String(day.month).padStart(2, "0")}-${String(day.day).padStart(2, "0")}`;
  }
  if (typeof time === "number") return new Date((time as UTCTimestamp) * 1000).toISOString().slice(0, 10);
  return "";
}

export function FlowChart({ title, series, note }: { title: string; series: FlowSeries[]; note?: string }) {
  const host = useRef<HTMLDivElement>(null);
  const chartRef = useRef<IChartApi | null>(null);
  const [tip, setTip] = useState("點圖可看當日數值");
  const usable = series.filter((item) => item.data.length > 0);
  const seriesKey = usable.map((item) => `${item.name}:${item.axis ?? "left"}:${item.data.length}:${item.data.at(-1)?.time ?? ""}:${item.data.at(-1)?.value ?? ""}`).join("|");

  useEffect(() => {
    if (!host.current || usable.length === 0) return;
    const chart = createChart(host.current, {
      autoSize: true,
      layout: { background: { type: ColorType.Solid, color: "#0d1115" }, textColor: "#c5d2dc", fontSize: 11 },
      grid: { vertLines: { color: "#1b242c" }, horzLines: { color: "#1b242c" } },
      crosshair: { mode: CrosshairMode.Normal },
      rightPriceScale: { borderColor: "#2c3844", visible: usable.some((item) => item.axis === "right") },
      leftPriceScale: { borderColor: "#2c3844", visible: true },
      timeScale: { borderColor: "#2c3844", fixLeftEdge: true, fixRightEdge: true },
      handleScroll: { mouseWheel: false, pressedMouseMove: true, horzTouchDrag: true, vertTouchDrag: false },
      handleScale: { axisPressedMouseMove: false, mouseWheel: false, pinch: true },
      localization: {
        locale: "zh-TW",
        dateFormat: "MM/dd",
        timeFormatter: (time: unknown) => labelOf(time),
      },
    });
    const lines: { name: string; api: ISeriesApi<"Line"> }[] = [];
    for (const item of usable) {
      const line = chart.addSeries(LineSeries, {
        color: item.color,
        lineWidth: 2,
        lineStyle: item.dashed ? LineStyle.Dashed : LineStyle.Solid,
        priceScaleId: item.axis === "right" ? "right" : "left",
        priceLineVisible: false,
        lastValueVisible: false,
        crosshairMarkerRadius: 4,
      });
      line.setData(item.data);
      lines.push({ name: item.name, api: line });
    }
    chart.timeScale().fitContent();
    chartRef.current = chart;
    chart.subscribeCrosshairMove((param) => {
      if (!param.time) {
        setTip("點圖可看當日數值");
        return;
      }
      const bits = lines.map(({ name, api }) => {
        const point = param.seriesData.get(api) as { value?: number } | undefined;
        const value = point?.value;
        return `${name} ${value == null ? "—" : value.toLocaleString("zh-TW", { maximumFractionDigits: 2 })}`;
      });
      setTip(`${labelOf(param.time)}　${bits.join("　")}`);
    });
    return () => {
      chart.remove();
      chartRef.current = null;
    };
  }, [title, seriesKey]);

  return (
    <figure className="flow-chart">
      <figcaption>{title}</figcaption>
      <div className="flow-legend">
        {usable.map((item) => (
          <span key={item.name}><i style={{ background: item.color }} />{item.name}{item.axis === "right" ? "（右軸）" : ""}</span>
        ))}
      </div>
      {usable.length ? <div className="flow-chart-host" ref={host} /> : <p className="hint">這段期間沒有這組資料。</p>}
      <p className="flow-tip">{tip}</p>
      {note ? <p className="hint">{note}</p> : null}
    </figure>
  );
}
