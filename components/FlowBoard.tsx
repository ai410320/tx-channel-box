"use client";

import { useEffect, useState } from "react";
import { foreignEquivalent, retailRatio, type PositioningDay } from "@/lib/positioning";

interface NightRow {
  date: string;
  nightEvening: string;
  nightForeignTx: number;
  nightForeignMtx: number;
  nightForeignTmf: number;
  nightTrustEq: number;
  nightDealerEq: number;
  nightClose: number | null;
  prevDayClose: number | null;
  dayForeignEq: number;
}

interface Payload {
  asOf: string;
  latest: PositioningDay;
  previous: PositioningDay | null;
  history: PositioningDay[];
  nightAsOf: string | null;
  nightStale: boolean;
  nightNote: string;
  nightHistory: NightRow[];
  warnings: string[];
  disclaimer: string;
}

function n(value: number | null | undefined, digits = 0): string {
  if (value == null || !Number.isFinite(value)) return "—";
  return value.toLocaleString("zh-TW", { maximumFractionDigits: digits });
}

function chg(latest: number | null | undefined, previous: number | null | undefined): string {
  if (latest == null || previous == null) return "—";
  const delta = latest - previous;
  return `${delta > 0 ? "+" : ""}${n(delta)}`;
}

export function FlowBoard() {
  const [data, setData] = useState<Payload | null>(null);
  const [error, setError] = useState("");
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
  const nightChange = night?.nightClose != null && night.prevDayClose != null ? night.nightClose - night.prevDayClose : null;
  const quote = latest?.night?.find((row) => row.contract === "TX");

  return (
    <main className="flow">
      <p><a href="/">回主畫面</a></p>
      <h1>法人與散戶動向</h1>
      {error ? <p className="error">{error}</p> : null}
      {!data && !error ? <p>讀取中</p> : null}
      {data && latest ? (
        <>
          <p className="hint">未平倉資料日 {data.asOf}。含夜盤、日盤收盤後公布。</p>
          <p className="flow-note">{data.nightNote}</p>
          {data.warnings.map((warning) => <p key={warning} className="alert warn">{warning}</p>)}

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
                  <span>夜盤收盤 {n(night.nightClose)}　漲跌 {nightChange == null ? "—" : `${nightChange > 0 ? "+" : ""}${nightChange}`}</span>
                  <span>近月夜盤成交量 {n(quote?.volume)}　開收 {quote?.change == null ? "—" : `${quote.change > 0 ? "+" : ""}${quote.change}`}</span>
                </article>
              </div>
            ) : <p>還沒有夜盤法人交易存檔。</p>}
          </section>

          <section>
            <h2>近 40 日</h2>
            <div className="flow-scroll">
              <table>
                <thead>
                  <tr><th>日期</th><th>外資等值</th><th>選擇權偏多</th><th>小台散戶比</th><th>夜盤外資大台</th><th>夜盤漲跌</th></tr>
                </thead>
                <tbody>
                  {data.history.slice().reverse().map((day) => {
                    const nightRow = data.nightHistory.find((row) => row.date === day.date);
                    const change = nightRow?.nightClose != null && nightRow.prevDayClose != null ? nightRow.nightClose - nightRow.prevDayClose : null;
                    return (
                      <tr key={day.date}>
                        <td>{day.date}</td>
                        <td>{n(day.foreignEq)}</td>
                        <td>{n(day.bias)}</td>
                        <td>{n(retailRatio(day.retailMtxLong, day.retailMtxShort), 2)}</td>
                        <td>{nightRow ? n(nightRow.nightForeignTx) : "—"}</td>
                        <td>{change == null ? "—" : `${change > 0 ? "+" : ""}${change}`}</td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </section>
          <p className="hint">{data.disclaimer}</p>
        </>
      ) : null}
    </main>
  );
}
