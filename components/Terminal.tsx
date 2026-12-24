"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { CandleChart } from "@/components/CandleChart";
import { analyze, overallState } from "@/lib/analysis";
import { DEFAULT_PARAMS, PARAM_HELP } from "@/lib/defaults";
import { formatTaipei, isSessionOpen, isTradingHours, taipeiParts } from "@/lib/time";
import type { AnalysisParams, AnalysisResult, EdgeMode, MarketPayload, RuleSet, SessionKind, Timeframe } from "@/lib/types";

const TIMEFRAMES: Timeframe[] = ["5m", "60m", "1d"];
const TF_LABEL: Record<Timeframe, string> = { "5m": "5分", "60m": "60分", "1d": "日K" };

const STORE = "tx-channel-params-v1";

export function Terminal() {
  const [session, setSession] = useState<SessionKind>("day");
  const [tf, setTf] = useState<Timeframe>("5m");
  const [edge, setEdge] = useState<EdgeMode>("wick");
  const [params, setParams] = useState<AnalysisParams>(DEFAULT_PARAMS);
  const [books, setBooks] = useState<Partial<Record<Timeframe, MarketPayload>>>({});
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(true);
  const payload = books[tf] ?? null;

  useEffect(() => {
    try {
      const raw = localStorage.getItem(STORE);
      if (raw) setParams({ ...DEFAULT_PARAMS, ...JSON.parse(raw) });
    } catch {
      /* ignore broken local settings */
    }
  }, []);

  const load = useCallback(async () => {
    setLoading((prev) => prev || Object.keys(books).length === 0);
    setError("");
    try {
      const entries = await Promise.all(
        TIMEFRAMES.map(async (frame) => {
          const res = await fetch(`/api/market?session=${session}&tf=${frame}`, { cache: "no-store" });
          const json = await res.json();
          if (!res.ok) throw new Error(json.error || "讀取失敗");
          return [frame, json as MarketPayload] as const;
        }),
      );
      setBooks(Object.fromEntries(entries));
    } catch (err) {
      setError(err instanceof Error ? err.message : "讀取失敗");
    } finally {
      setLoading(false);
    }
  }, [session]);

  useEffect(() => {
    void load();
  }, [load]);

  useEffect(() => {
    const id = window.setInterval(() => {
      if (isTradingHours()) void load();
    }, 20000);
    return () => window.clearInterval(id);
  }, [load]);

  const analyses = useMemo(() => {
    const out: Partial<Record<Timeframe, AnalysisResult>> = {};
    for (const frame of TIMEFRAMES) {
      const book = books[frame];
      if (book?.bars.length) out[frame] = analyze(book.bars, edge, params, frame, book.live);
    }
    return out;
  }, [books, edge, params]);
  const analysis = analyses[tf] ?? null;
  const overall = overallState(analyses["1d"]?.state, analyses["60m"]?.state, analyses["5m"]?.state);
  const situation = analysis?.situation;
  const lastBar = payload?.bars.at(-1);
  const stale = payload && lastBar ? dataStale(payload, tf, session) : false;
  const [clock, setClock] = useState("");
  const [panelOpen, setPanelOpen] = useState(false);
  useEffect(() => {
    const tick = () => {
      const p = taipeiParts();
      setClock(`${p.ymd} ${String(p.hour).padStart(2, "0")}:${String(p.minute).padStart(2, "0")}`);
    };
    tick();
    const id = window.setInterval(tick, 15000);
    return () => window.clearInterval(id);
  }, []);

  function updateParam(key: keyof AnalysisParams, value: number) {
    setParams((prev) => {
      const next = { ...prev, [key]: value };
      localStorage.setItem(STORE, JSON.stringify(next));
      return next;
    });
  }

  function setRuleSet(ruleSet: RuleSet) {
    setParams((prev) => {
      const next = { ...prev, ruleSet };
      localStorage.setItem(STORE, JSON.stringify(next));
      return next;
    });
  }

  const stats = analysis?.stats;
  const gap = payload?.gap;
  const night = payload?.night;

  return (
    <div className="app">
      <header className="top">
        <div className="brand">
          台指期軌道框型
          <span>近月 {payload?.contract || "—"}</span>
        </div>
        <div className="meta">
          {payload ? `${payload.bars.length} 根 · ${payload.live ? "盤中更新" : "已收盤資料"}` : "讀取中"}
        </div>
        <div className="controls">
          <div className="seg">
            <button className={session === "day" ? "on" : ""} onClick={() => setSession("day")}>日盤</button>
            <button className={session === "night" ? "on" : ""} onClick={() => setSession("night")}>夜盤</button>
          </div>
          <div className="seg">
            <button className={tf === "5m" ? "on" : ""} onClick={() => setTf("5m")}>5分</button>
            <button className={tf === "60m" ? "on" : ""} onClick={() => setTf("60m")}>60分</button>
            <button className={tf === "1d" ? "on" : ""} onClick={() => setTf("1d")}>日K</button>
          </div>
          <div className="seg">
            <button className={edge === "wick" ? "on" : ""} onClick={() => setEdge("wick")}>影線</button>
            <button className={edge === "body" ? "on" : ""} onClick={() => setEdge("body")}>實體</button>
          </div>
        </div>
      </header>

      <section className="now" aria-label="目前狀況">
        <div className="now-head">
          <div>
            <div className="now-kicker">目前狀況 · {session === "day" ? "日盤" : "夜盤"} · {TF_LABEL[tf]}</div>
            <div className={`now-state ${stateClass(overall.label)}`}>{analyses["60m"] ? overall.label : "判斷中"}</div>
            <div className="now-reason">{overall.reason}</div>
          </div>
          <div className="now-price">
            <b>{lastBar ? lastBar.close.toFixed(0) : "—"}</b>
            <span>{lastBar ? `資料 ${formatTaipei(lastBar.time)}` : "尚無價格"}</span>
            <span>台北 {clock || "—"}</span>
            {stale ? <strong className="stale">資料可能延遲</strong> : <em>{sessionStatus(session)}</em>}
          </div>
        </div>
        <div className="now-tfs">
          {TIMEFRAMES.map((frame) => {
            const state = analyses[frame]?.state;
            return (
              <button key={frame} className={`state ${stateClass(state?.label)} ${tf === frame ? "current" : ""}`} onClick={() => setTf(frame)}>
                <span>{TF_LABEL[frame]}</span>
                <b>{state?.label ?? "—"}</b>
              </button>
            );
          })}
        </div>
        <div className="now-grid">
          <div><span>價格位置</span><b>{situation?.position ?? "—"}</b></div>
          <div><span>最近支撐</span><b>{fmtLevel(situation?.support, situation?.supportName)}</b></div>
          <div><span>最近壓力</span><b>{situation?.resistance == null ? "上方暫無更近壓力" : fmtLevel(situation.resistance, situation.resistanceName)}</b></div>
          <div><span>目前提示</span><b>{situation?.hint ?? "—"}</b></div>
          <div><span>停損參考</span><b>{situation?.stop == null ? "—" : situation.stop.toFixed(0)}</b></div>
          <div><span>停損說明</span><b>{situation?.stopNote || "—"}</b></div>
          <div><span>昨夜盤</span><b>{night ? `高 ${night.high}　低 ${night.low}　收 ${night.close}` : "—"}</b></div>
          <div><span>今日缺口</span><b className={gap && gap.gap < 0 ? "down" : "up"}>{gap ? `${gap.gap >= 0 ? "+" : ""}${gap.gap.toFixed(0)} 點` : "—"}</b></div>
        </div>
      </section>

      {payload?.liveNote ? <div className="banner">{payload.liveNote}</div> : null}
      {error ? <div className="error">{error}</div> : null}
      {loading && !payload ? <div className="error">正在向期交所讀取台指期資料，第一次會比較久。</div> : null}

      <div className="layout">
        <div className="chart-col">
          <CandleChart bars={payload?.bars ?? []} analysis={analysis} payload={payload} showNight={session === "day"} />
          <div className="legend">
            <span><i className="sw" style={{ background: "#e25b5b" }} />上升主軌與平行線</span>
            <span><i className="sw" style={{ background: "#3dbe8c" }} />下降主軌與平行線</span>
            <span><i className="sw" style={{ background: "#e0b15a" }} />中線與框</span>
            <span><i className="sw" style={{ background: "#7eb6ff" }} />力道投影</span>
            <span><i className="sw" style={{ background: "#c9a0ff" }} />夜盤高低（日盤圖參考）</span>
            <span>紅漲綠跌。十字線可讀價格。單指左右拖曳，雙指縮放。</span>
          </div>
          <button className="panel-toggle" type="button" aria-expanded={panelOpen} onClick={() => setPanelOpen((open) => !open)}>
            {panelOpen ? "收合設定與統計" : "設定與統計"}
          </button>
        </div>

        <aside className={panelOpen ? "side open" : "side"}>
          <section>
            <h2>盤前與位置</h2>
            {gap ? (
              <div className="kv">
                <span>日盤缺口</span>
                <b className={gap.gap >= 0 ? "up" : "down"}>{gap.gap >= 0 ? "+" : ""}{gap.gap.toFixed(0)} 點</b>
                <span>今開</span><b>{gap.dayOpen}</b>
                <span>前一日收</span><b>{gap.prevDayClose}</b>
                <span>對夜盤收</span>
                <b>{gap.gapVsNight == null ? "—" : `${gap.gapVsNight >= 0 ? "+" : ""}${gap.gapVsNight.toFixed(0)} 點`}</b>
              </div>
            ) : <p>尚無缺口資料。</p>}
            {night ? (
              <p>
                夜盤 {night.tradeDate}：高 {night.high}、低 {night.low}、收 {night.close}。
                {night.retestedSupport ? " 夜盤曾回測支撐。" : " 夜盤未明確回測前段支撐。"}
                {night.note}
              </p>
            ) : null}
            <p className="hint">日盤缺口＝今日 08:45 開盤減前一日盤 13:45 收盤。夜盤異常價不當錨點。</p>
          </section>

          <section>
            <h2>目前判斷</h2>
            <ul>{analysis?.summary.map((line) => <li key={line}>{line}</li>)}</ul>
          </section>

          <section>
            <h2>進出提示</h2>
            {analysis?.hints.length ? (
              <ul>
                {analysis.hints.map((h) => (
                  <li key={h.id}><b>{h.title}</b>：{h.detail}</li>
                ))}
              </ul>
            ) : <p>這一根沒有靠近軌道或框邊的提示。</p>}
          </section>

          <section>
            <h2>軌道與框</h2>
            <ul>
              {analysis?.channels.map((c) => <li key={c.id}>{c.note}，評分 {c.score.toFixed(1)}</li>)}
              {analysis?.boxes.map((b) => <li key={b.id}>{b.label} {b.bottom.toFixed(0)}–{b.top.toFixed(0)}，{statusText(b.status)}。{b.note}</li>)}
            </ul>
          </section>

          <section>
            <h2>簡單歷史統計</h2>
            <p className="hint">依目前週期、時段與參數，在已載入的歷史上重跑提示規則。這不是完整回測。</p>
            <div className="seg rule-switch" role="group" aria-label="統計規則">
              <button type="button" className={params.ruleSet !== "F" ? "on" : ""} onClick={() => setRuleSet("original")}>原始規則</button>
              <button type="button" className={params.ruleSet === "F" ? "on" : ""} onClick={() => setRuleSet("F")}>F 勝率優先</button>
            </div>
            <p className="hint">目前統計規則：{params.ruleSet === "F" ? "F 勝率優先" : "原始規則"}。</p>
            {stats ? (
              <>
                <div className="statgrid">
                  <div className="stat">筆數<b>{stats.trades}</b></div>
                  <div className="stat">勝率<b>{stats.winRate == null ? "—" : `${(stats.winRate * 100).toFixed(1)}%`}</b></div>
                  <div className="stat">平均損益<b>{fmt(stats.avgPnl)}</b></div>
                  <div className="stat">最大回撤<b>{stats.maxDrawdown.toFixed(1)} 點</b></div>
                  <div className="stat">平均獲利<b>{fmt(stats.avgWin)}</b></div>
                  <div className="stat">平均虧損<b>{fmt(stats.avgLoss)}</b></div>
                  {stats.ruleSet === "F" ? (
                    <>
                      <div className="stat">平均毛損益<b>{fmt(stats.avgGross)}</b></div>
                      <div className="stat">平均淨損益<b>{fmt(stats.avgNet)}</b></div>
                    </>
                  ) : null}
                </div>
                <p className="hint">
                  {stats.ruleSet === "F"
                    ? `勝 ${stats.wins}、敗 ${stats.losses}。淨損益已扣每筆 ${params.costPoints} 點。`
                    : `未平倉 ${stats.openTrades} 筆，不列入勝率。勝 ${stats.wins}、敗 ${stats.losses}。`}
                </p>
                <ul>{stats.rules.map((r) => <li key={r}>{r}</li>)}</ul>
              </>
            ) : null}
          </section>

          <section>
            <h2>參數</h2>
            <div className="params">
              {PARAM_HELP.map((item) => (
                <label key={item.key}>
                  <span>{item.label}<br /><span className="hint">{item.hint}</span></span>
                  <input
                    type="number"
                    step={item.step}
                    value={params[item.key]}
                    onChange={(e) => updateParam(item.key, Number(e.target.value))}
                  />
                </label>
              ))}
            </div>
            <p className="hint"><button onClick={() => { setParams(DEFAULT_PARAMS); localStorage.removeItem(STORE); }}>恢復預設</button></p>
          </section>

          <section>
            <h2>資料來源</h2>
            <p>{payload?.source}</p>
            <p className="hint">更新時間 {payload?.updatedAt ? new Date(payload.updatedAt).toLocaleString("zh-TW", { timeZone: "Asia/Taipei" }) : "—"}。交易時段每 20 秒重讀。</p>
            {payload?.warnings?.length ? <ul>{payload.warnings.map((w) => <li key={w}>{w}</li>)}</ul> : null}
            <p className="hint">僅供研究與畫線練習，不是下單建議。</p>
          </section>
        </aside>
      </div>
    </div>
  );
}

function fmtLevel(price: number | null | undefined, name?: string): string {
  if (price == null) return "—";
  return `${price.toFixed(0)}${name ? ` ${name}` : ""}`;
}

function sessionStatus(session: SessionKind): string {
  if (isSessionOpen(session)) return "交易中，自動更新";
  if (isTradingHours()) return "此時段已收盤";
  return "非交易時段";
}

function dataStale(payload: MarketPayload, tf: Timeframe, session: SessionKind): boolean {
  if (!isSessionOpen(session)) return false;
  const updatedAge = Date.now() - Date.parse(payload.updatedAt);
  if (!Number.isFinite(updatedAge) || updatedAge > 90_000) return true;
  if (tf === "1d") return false;
  const last = payload.bars.at(-1);
  if (!last) return true;
  const age = Date.now() / 1000 - last.time;
  if (tf === "5m") return age > 12 * 60;
  return age > 80 * 60;
}

function fmt(n: number | null | undefined): string {
  if (n == null) return "—";
  return `${n >= 0 ? "+" : ""}${n.toFixed(1)} 點`;
}

function stateClass(label?: string): string {
  if (label === "趨勢向上") return "upstate";
  if (label === "趨勢向下") return "downstate";
  return "flatstate";
}

function statusText(status: string): string {
  const map: Record<string, string> = {
    inside: "框內",
    breakout: "向上突破",
    breakdown: "向下跌破",
    retest: "回測中",
    "false-break": "假突破",
    projected: "投影",
  };
  return map[status] ?? status;
}
