"use client";

import { useEffect, useMemo, useState } from "react";
import { FlowChart, type FlowSeries } from "@/components/FlowChart";
import { foreignNightEq, mtxRetailRatio, nightChange, points, sliceRange, tmfRetailRatio, type FlowRange, type NightFlowRow } from "@/lib/flowCharts";
import { foreignEquivalent, retailRatio, type PositioningDay } from "@/lib/positioning";

interface Payload {
  asOf: string;
  latest: PositioningDay;
  previous: PositioningDay | null;
  history: PositioningDay[];
  nightAsOf: string | null;
  nightStale: boolean;
  nightNote: string;
  nightHistory: NightFlowRow[];
  closes: { date: string; close: number }[];
  nightVolumes: { date: string; volume: number }[];
  warnings: string[];
  disclaimer: string;
}

const RANGES: { id: FlowRange; label: string }[] = [
  { id: 20, label: "20日" },
  { id: 60, label: "60日" },
  { id: "all", label: "全部" },
];

function n(value: number | null | undefined, digits = 0): string {
  if (value == null || !Number.isFinite(value)) return "—";
  return value.toLocaleString("zh-TW", { maximumFractionDigits: digits });
}

function chg(latest: number | null | undefined, previous: number | null | undefined): string {
  if (latest == null || previous == null) return "—";
  const delta = latest - previous;
  return `${delta > 0 ? "+" : ""}${n(delta)}`;
}

function inWindow<T extends { date: string }>(rows: T[], from: string | undefined, to: string | undefined): T[] {
  if (!from || !to) return rows;
  return rows.filter((row) => row.date >= from && row.date <= to);
}

export function FlowBoard() {
  const [data, setData] = useState<Payload | null>(null);
  const [error, setError] = useState("");
  const [range, setRange] = useState<FlowRange>(60);
  useEffect(() => {
    fetch("/api/positioning", { cache: "no-store" })
      .then(async (res) => {
        const json = await res.json();
        if (!res.ok) throw new Error(json.error || "讀取失敗");
        setData(json as Payload);
      })
      .catch((err: unknown) => setError(err instanceof Error ? err.message : "讀取失敗"));
  }, []);

  const latest = data?.latest;
  const prev = data?.previous;
  const night = data?.nightHistory.at(-1);
  const nightMove = night ? nightChange(night) : null;
  const quote = latest?.night?.find((row) => row.contract === "TX");

  const view = useMemo(() => {
    if (!data) return null;
    const history = sliceRange(data.history, range);
    const from = history[0]?.date;
    const to = history.at(-1)?.date;
    const nightRows = inWindow(data.nightHistory, from, to);
    const closes = inWindow(data.closes ?? [], from, to);
    const volumes = inWindow(data.nightVolumes ?? [], from, to);
    const price: FlowSeries = { name: "台指收盤", color: "#93a4b3", axis: "right", dashed: true, data: points(closes, (row) => row.close) };
    return {
      history,
      nightRows,
      price,
      volumes,
      foreignOi: [
        { name: "外資淨部位", color: "#e0b15a", data: points(history, (row) => row.foreignEq) },
        price,
      ] as FlowSeries[],
      foreignTrade: [
        { name: "日盤外資等值", color: "#e0b15a", data: points(nightRows, (row) => row.dayForeignEq) },
        { name: "夜盤外資等值", color: "#7eb6ff", data: points(nightRows, (row) => foreignNightEq(row)) },
        price,
      ] as FlowSeries[],
      optionsBias: [
        { name: "偏多", color: "#e0b15a", data: points(history, (row) => row.bias) },
        price,
      ] as FlowSeries[],
      pcr: [
        { name: "PCR", color: "#c792ea", data: points(history, (row) => row.pcrOi) },
        price,
      ] as FlowSeries[],
      nightInstitutions: [
        { name: "外資", color: "#e0b15a", data: points(nightRows, (row) => foreignNightEq(row)) },
        { name: "投信", color: "#c792ea", data: points(nightRows, (row) => row.nightTrustEq) },
        { name: "自營", color: "#3dbe8c", data: points(nightRows, (row) => row.nightDealerEq) },
      ] as FlowSeries[],
      retail: [
        { name: "小台", color: "#e0b15a", data: points(history, (row) => mtxRetailRatio(row)) },
        { name: "微台", color: "#7eb6ff", data: points(history, (row) => tmfRetailRatio(row)) },
        price,
      ] as FlowSeries[],
      nightClose: [
        { name: "夜盤收盤", color: "#7eb6ff", data: points(nightRows, (row) => row.nightClose) },
        price,
      ] as FlowSeries[],
      nightMove: [
        { name: "夜盤漲跌", color: "#e0b15a", data: points(nightRows, (row) => nightChange(row)) },
      ] as FlowSeries[],
      nightVolume: [
        { name: "夜盤成交量", color: "#7eb6ff", data: points(volumes, (row) => row.volume) },
      ] as FlowSeries[],
    };
  }, [data, range]);

  return (
    <main className="flow">
      <p><a href="/">回主畫面</a></p>
      <h1>法人與散戶動向</h1>
      {error ? <p className="error">{error}</p> : null}
      {!data && !error ? <p>讀取中</p> : null}
      {data && latest && view ? (
        <>
          <p className="hint">未平倉資料日 {data.asOf}。含夜盤、日盤收盤後公布。</p>
          <p className="flow-note">{data.nightNote}</p>
          {data.warnings.map((warning) => <p key={warning} className="alert warn">{warning}</p>)}

          <div className="flow-range" role="group" aria-label="圖表區間">
            {RANGES.map((item) => (
              <button key={String(item.id)} className={range === item.id ? "on" : ""} onClick={() => setRange(item.id)}>{item.label}</button>
            ))}
          </div>

          <section>
            <h2>外資期貨</h2>
            <FlowChart title="外資期貨淨未平倉（大小台）" series={view.foreignOi} note="未平倉含夜盤，日盤收盤後公布。右軸是台指期日盤收盤。" />
            <FlowChart title="外資期貨交易淨額：日盤與夜盤" series={view.foreignTrade} note="日盤與夜盤是交易淨口數，不是未平倉。夜盤外資等值 = 大台 + 小台/4 + 微台/20。這組目前只有已存下的夜盤交易日。" />
          </section>

          <section>
            <h2>外資選擇權</h2>
            <FlowChart title="外資選擇權偏多（千元）" series={view.optionsBias} note="買權淨額減賣權淨額。右軸是台指期日盤收盤。" />
            <FlowChart title="Put/Call 未平倉比" series={view.pcr} note="PCR 只有較近的存檔日。右軸是台指期日盤收盤。" />
          </section>

          <section>
            <h2>法人夜盤交易</h2>
            <FlowChart title="夜盤三大法人交易等值" series={view.nightInstitutions} note="投信與自營的日盤交易歷史還沒有逐日存檔，所以這裡只畫夜盤。" />
          </section>

          <section>
            <h2>散戶指標</h2>
            <FlowChart title="散戶多空比" series={view.retail} note="多空比 = 散戶多方未平倉 / 散戶空方未平倉。只有日盤收盤後。右軸是台指期日盤收盤。" />
          </section>

          <section>
            <h2>夜盤</h2>
            <FlowChart title="夜盤收盤" series={view.nightClose} note="右軸是台指期日盤收盤。" />
            <FlowChart title="夜盤漲跌" series={view.nightMove} note="夜盤漲跌 = 夜盤收盤減前一日盤收盤。" />
            <FlowChart title="夜盤近月成交量" series={view.nightVolume} note="成交量取當日夜盤成交量最大的台指期契約。" />
          </section>

          <section>
            <h2>未平倉（含夜盤、日盤收盤後公布）</h2>
            <div className="flow-cards">
              {[
                ["外資", latest.foreignTx, latest.foreignMtx, latest.foreignTmf, prev?.foreignTx, prev?.foreignMtx, prev?.foreignTmf],
                ["投信", latest.trustTx, latest.trustMtx, latest.trustTmf, prev?.trustTx, prev?.trustMtx, prev?.trustTmf],
                ["自營商", latest.dealerTx, latest.dealerMtx, latest.dealerTmf, prev?.dealerTx, prev?.dealerMtx, prev?.dealerTmf],
              ].map(([name, tx, mtx, tmf, ptx, pmtx, ptmf]) => (
                <article key={String(name)} className="flow-card">
                  <b>{name}</b>
                  <span>大台 {n(tx as number)}（{chg(tx as number, ptx as number)}）</span>
                  <span>小台 {n(mtx as number)}（{chg(mtx as number, pmtx as number)}）</span>
                  <span>微台 {n(tmf as number)}（{chg(tmf as number, ptmf as number)}）</span>
                </article>
              ))}
            </div>
            <div className="flow-cards">
              <article className="flow-card"><b>外資選擇權</b><span>買權淨額 {n(latest.foreignCallAmt)} 千元</span><span>賣權淨額 {n(latest.foreignPutAmt)} 千元</span></article>
              <article className="flow-card"><b>投信選擇權</b><span>買權淨額 {n(latest.trustCallAmt)} 千元</span><span>賣權淨額 {n(latest.trustPutAmt)} 千元</span></article>
              <article className="flow-card"><b>自營商選擇權</b><span>買權淨額 {n(latest.dealerCallAmt)} 千元</span><span>賣權淨額 {n(latest.dealerPutAmt)} 千元</span></article>
            </div>
          </section>

          <section>
            <h2>散戶（只有日盤收盤後）</h2>
            <div className="flow-cards">
              <article className="flow-card">
                <b>小台散戶</b>
                <span>多 {n(latest.retailMtxLong)}　空 {n(latest.retailMtxShort)}</span>
                <span>多空比 {n(retailRatio(latest.retailMtxLong, latest.retailMtxShort), 2)}</span>
              </article>
              <article className="flow-card">
                <b>微台散戶</b>
                <span>多 {n(latest.retailTmfLong)}　空 {n(latest.retailTmfShort)}</span>
                <span>多空比 {n(retailRatio(latest.retailTmfLong, latest.retailTmfShort), 2)}</span>
              </article>
            </div>
            <p className="hint">夜盤沒有散戶未平倉，所以不算夜盤散戶多空比。</p>
          </section>

          <section>
            <h2>夜盤與日盤交易</h2>
            <p className="hint">夜盤法人資料日 {data.nightAsOf ?? "—"}{data.nightStale ? "。這是最後一筆，不是更新失敗後的估算。" : ""}</p>
            {night ? (
              <div className="flow-cards">
                <article className="flow-card">
                  <b>夜盤外資交易淨口數</b>
                  <span>大台 {n(night.nightForeignTx)}　小台 {n(night.nightForeignMtx)}　微台 {n(night.nightForeignTmf)}</span>
                  <span>大台等值 {n(foreignEquivalent(night.nightForeignTx, night.nightForeignMtx, night.nightForeignTmf))}</span>
                  <span>投信等值 {n(night.nightTrustEq)}　自營等值 {n(night.nightDealerEq)}</span>
                </article>
                <article className="flow-card">
                  <b>日盤外資交易</b>
                  <span>日盤外資等值 {n(night.dayForeignEq)} 口</span>
                  <span>這是全日交易淨額扣掉夜盤，不是未平倉。</span>
                </article>
                <article className="flow-card">
                  <b>夜盤價格</b>
                  <span>夜盤收盤 {n(night.nightClose)}　漲跌 {nightMove == null ? "—" : `${nightMove > 0 ? "+" : ""}${nightMove}`}</span>
                  <span>近月夜盤成交量 {n(quote?.volume)}　開收 {quote?.change == null ? "—" : `${quote.change > 0 ? "+" : ""}${quote.change}`}</span>
                </article>
              </div>
            ) : <p>還沒有夜盤法人交易存檔。</p>}
          </section>

          <details className="flow-table" open>
            <summary>數字表（{range === "all" ? "全部" : `${range}日`}）</summary>
            <div className="flow-scroll">
              <table>
                <thead>
                  <tr><th>日期</th><th>外資等值</th><th>選擇權偏多</th><th>小台散戶比</th><th>微台散戶比</th><th>PCR</th><th>夜盤外資大台</th><th>日盤外資等值</th><th>夜盤漲跌</th><th>台指收盤</th></tr>
                </thead>
                <tbody>
                  {view.history.slice().reverse().map((day) => {
                    const nightRow = data.nightHistory.find((row) => row.date === day.date);
                    const change = nightRow ? nightChange(nightRow) : null;
                    const close = data.closes.find((row) => row.date === day.date)?.close;
                    return (
                      <tr key={day.date}>
                        <td>{day.date}</td>
                        <td>{n(day.foreignEq)}</td>
                        <td>{n(day.bias)}</td>
                        <td>{n(mtxRetailRatio(day), 2)}</td>
                        <td>{n(tmfRetailRatio(day), 2)}</td>
                        <td>{n(day.pcrOi, 2)}</td>
                        <td>{nightRow ? n(nightRow.nightForeignTx) : "—"}</td>
                        <td>{nightRow ? n(nightRow.dayForeignEq) : "—"}</td>
                        <td>{change == null ? "—" : `${change > 0 ? "+" : ""}${change}`}</td>
                        <td>{n(close)}</td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </details>
          <p className="hint">{data.disclaimer}</p>
        </>
      ) : null}
    </main>
  );
}
