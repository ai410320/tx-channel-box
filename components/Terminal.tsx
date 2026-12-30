"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { ActionPanel } from "@/components/ActionPanel";
import { CandleChart } from "@/components/CandleChart";
import { SignalPanel } from "@/components/SignalPanel";
import { analyze, overallState } from "@/lib/analysis";
import { buildAlerts, CONTRACT_LABEL, markProfit, unrealizedNtd, type ContractKind, type HeldLong } from "@/lib/alerts";
import { DEFAULT_PARAMS, PARAM_HELP } from "@/lib/defaults";
import { isFallbackNotice } from "@/lib/fallback";
import { CHART } from "@/lib/chartPalette";
import { dailyScenarioView, formatPointGap, type DailyScenarioView, type ScenarioKey } from "@/lib/dailyScenario";
import { closedDailyBars, deductZone, formatPoints, maLegend, projectedMa60 } from "@/lib/maZones";
import { barsBehindCompletedSession } from "@/lib/sessionFreshness";
import { formatBarLabel } from "@/lib/barTime";
import { isSessionOpen, isTradingHours, taipeiParts } from "@/lib/time";
import type { MarketAction } from "@/lib/action";
import type { SignalLight } from "@/lib/positioning";
import type { AnalysisParams, AnalysisResult, Bar, EdgeMode, MarketPayload, MarketSession, RuleSet, Timeframe } from "@/lib/types";

const TIMEFRAMES: Timeframe[] = ["5m", "60m", "1d"];
const TF_LABEL: Record<Timeframe, string> = { "5m": "5分", "60m": "60分", "1d": "日K" };

const STORE = "tx-channel-params-v1";
const SESSION_STORE = "tx-channel-session-v1";
const HOLD_STORE = "tx-channel-held-long-v1";
const RULE_LABEL: Record<RuleSet, string> = {
  original: "原始規則",
  F: "F 勝率優先",
  swing: "日K做多短波段",
};

export function Terminal() {
  const [session, setSession] = useState<MarketSession>("full");
  const [tf, setTf] = useState<Timeframe>("5m");
  const [edge, setEdge] = useState<EdgeMode>("wick");
  const [params, setParams] = useState<AnalysisParams>(DEFAULT_PARAMS);
  const [books, setBooks] = useState<Partial<Record<Timeframe, MarketPayload>>>({});
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(true);
  const payload = books[tf] ?? null;
  const [action, setAction] = useState<MarketAction | null>(null);
  const [signals, setSignals] = useState<SignalLight[] | null>(null);
  const [signalAsOf, setSignalAsOf] = useState("");
  const [signalNote, setSignalNote] = useState("樣本小，燈號只供參考，不是投資建議，也不改變進出場規則。");
  const loadSeq = useRef(0);
  const loadBusy = useRef(false);

  useEffect(() => {
    try {
      const raw = localStorage.getItem(STORE);
      if (raw) setParams({ ...DEFAULT_PARAMS, ...JSON.parse(raw) });
    } catch {
      /* ignore broken local settings */
    }
    const saved = localStorage.getItem(SESSION_STORE);
    if (saved === "day" || saved === "full") setSession(saved);
  }, []);

  function chooseSession(next: MarketSession) {
    setSession(next);
    localStorage.setItem(SESSION_STORE, next);
  }

  const load = useCallback(async () => {
    const seq = ++loadSeq.current;
    loadBusy.current = true;
    setLoading((prev) => prev || Object.keys(books).length === 0);
    setError("");
    const signal = AbortSignal.timeout(8000);
    try {
      const marketPromise = Promise.all(
        TIMEFRAMES.map(async (frame) => {
          const res = await fetch(`/api/market?session=${session}&tf=${frame}`, { cache: "no-store", signal });
          const json = await res.json();
          if (!res.ok) throw new Error(json.error || "讀取失敗");
          return [frame, json as MarketPayload] as const;
        }),
      );
      const actionPromise = fetch(`/api/action?session=${session}`, { cache: "no-store", signal });
      const signalPromise = fetch("/api/positioning", { cache: "no-store", signal });
      const entries = await marketPromise;
      if (seq !== loadSeq.current) return;
      setBooks(Object.fromEntries(entries));
      const [actionRes, signalRes] = await Promise.all([actionPromise, signalPromise]);
      if (seq !== loadSeq.current) return;
      if (actionRes.ok) setAction(await actionRes.json() as MarketAction);
      if (signalRes.ok) {
        const positioning = await signalRes.json() as { signals: SignalLight[]; asOf: string; disclaimer: string };
        setSignals(positioning.signals);
        setSignalAsOf(positioning.asOf);
        setSignalNote(positioning.disclaimer);
      }
    } catch (err) {
      if (seq !== loadSeq.current) return;
      const timedOut = err instanceof DOMException && err.name === "TimeoutError";
      setError(timedOut ? "行情讀取逾時，請再試一次。" : err instanceof Error ? err.message : "讀取失敗");
    } finally {
      if (seq === loadSeq.current) {
        loadBusy.current = false;
        setLoading(false);
      }
    }
  }, [session]);

  useEffect(() => {
    void load();
  }, [load]);

  useEffect(() => {
    setShowMa60Deduct(window.localStorage.getItem("tx-channel-deduct-60") !== "0");
    setShowMa20Deduct(window.localStorage.getItem("tx-channel-deduct-20") !== "0");
  }, []);

  useEffect(() => {
    const id = window.setInterval(() => {
      if (isTradingHours() && !loadBusy.current) void load();
    }, 20000);
    return () => window.clearInterval(id);
  }, [load]);

  const analyses = useMemo(() => {
    const out: Partial<Record<Timeframe, AnalysisResult>> = {};
    for (const frame of TIMEFRAMES) {
      const book = books[frame];
      if (book?.bars.length) out[frame] = analyze(book.bars, edge, params, frame, book.live, session !== "full");
    }
    return out;
  }, [books, edge, params, session]);
  const dailyScenario = useMemo(() => {
    const closed = closedDailyBars(books["1d"]?.bars ?? [], Math.floor(Date.now() / 1000));
    if (closed.length < 8) return null;
    return dailyScenarioView(closed, analyze(closed, edge, params, "1d", false, session !== "full", false), params.breakM);
  }, [books, edge, params, session]);
  const analysis = analyses[tf] ?? null;
  const overall = overallState(analyses["1d"]?.state, analyses["60m"]?.state, analyses["5m"]?.state);
  const situation = analysis?.situation;
  const lastBar = payload?.bars.at(-1);
  const latestPrice = lastBar?.close ?? dailyScenario?.close ?? null;
  const stale = payload && lastBar ? dataStale(payload, tf, session) : false;
  const [clock, setClock] = useState("");
  const [panelOpen, setPanelOpen] = useState(false);
  const [showMa60Deduct, setShowMa60Deduct] = useState(true);
  const [showMa20Deduct, setShowMa20Deduct] = useState(true);
  const [held, setHeld] = useState<HeldLong | null>(null);
  const [holdDraft, setHoldDraft] = useState({ entry: "", kind: "small" as ContractKind, lots: "1" });
  const [notifyOn, setNotifyOn] = useState(false);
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

  useEffect(() => {
    try {
      const raw = localStorage.getItem(HOLD_STORE);
      if (!raw) return;
      const saved = JSON.parse(raw) as HeldLong;
      if (saved && Number.isFinite(saved.entry) && saved.lots > 0) {
        setHeld(saved);
        setHoldDraft({ entry: String(saved.entry), kind: saved.kind, lots: String(saved.lots) });
      }
    } catch {
      /* ignore broken held-position settings */
    }
  }, []);

  const markedHeld = useMemo(() => {
    if (!held) return null;
    let next = held;
    for (const frame of ["60m", "1d"] as Timeframe[]) {
      const book = books[frame];
      const result = analyses[frame];
      if (book && result) next = markProfit(next, book.bars, result, frame);
    }
    return next;
  }, [held, books, analyses]);

  useEffect(() => {
    if (!markedHeld || !held) return;
    if (markedHeld.sawProfit && !held.sawProfit) {
      setHeld(markedHeld);
      localStorage.setItem(HOLD_STORE, JSON.stringify(markedHeld));
    }
  }, [markedHeld, held]);

  const alerts = useMemo(() => buildAlerts(books, analyses, markedHeld), [books, analyses, markedHeld]);

  useEffect(() => {
    if (!notifyOn || typeof Notification === "undefined" || Notification.permission !== "granted") return;
    const key = alerts.map((alert) => alert.id).join("|");
    if (!key || sessionStorage.getItem("tx-alert-key") === key) return;
    sessionStorage.setItem("tx-alert-key", key);
    for (const alert of alerts) new Notification("台指期軌道框型", { body: alert.text });
  }, [alerts, notifyOn]);

  function saveHeld() {
    const entry = Number(holdDraft.entry);
    const lots = Number(holdDraft.lots);
    if (!Number.isFinite(entry) || entry <= 0 || !Number.isFinite(lots) || lots <= 0) return;
    const next: HeldLong = { entry, kind: holdDraft.kind, lots, sawProfit: false };
    setHeld(next);
    localStorage.setItem(HOLD_STORE, JSON.stringify(next));
  }

  function clearHeld() {
    setHeld(null);
    localStorage.removeItem(HOLD_STORE);
  }

  async function enableNotify() {
    if (typeof Notification === "undefined") return;
    const permission = await Notification.requestPermission();
    setNotifyOn(permission === "granted");
  }

  const stats = analysis?.stats;
  const gap = payload?.gap;
  const night = payload?.night;
  const fallbackWarning = payload?.warnings?.find((warning) => isFallbackNotice(warning));

  return (
    <div className="app">
      <div className="action-row">
        <ActionPanel action={action} held={Boolean(markedHeld)} last={lastBar?.close ?? null} session={session === "day" ? "day" : "full"} entry={markedHeld?.entry ?? null} />
        <DailyScenarioPanel view={dailyScenario} latestPrice={latestPrice} />
      </div>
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
            <button className={session === "full" ? "on" : ""} onClick={() => chooseSession("full")}>全盤</button>
            <button className={session === "day" ? "on" : ""} onClick={() => chooseSession("day")}>日盤</button>
          </div>
          <div className="tf-controls">
            <div className="seg">
              <button className={tf === "5m" ? "on" : ""} onClick={() => setTf("5m")}>5分</button>
              <button className={tf === "60m" ? "on" : ""} onClick={() => setTf("60m")}>60分</button>
              <button className={tf === "1d" ? "on" : ""} onClick={() => setTf("1d")}>日K</button>
            </div>
            <p className="tf-hint">均線與扣抵值在日K</p>
          </div>
          <div className="seg">
            <button className={edge === "wick" ? "on" : ""} onClick={() => setEdge("wick")}>影線</button>
            <button className={edge === "body" ? "on" : ""} onClick={() => setEdge("body")}>實體</button>
          </div>
        </div>
      </header>

      <section className="now" aria-label="目前狀況">
        <SignalPanel signals={signals} disclaimer={signalNote} asOf={signalAsOf} />
        <div className="now-head">
          <div>
            <div className="now-kicker">目前狀況 · {session === "day" ? "日盤" : "全盤"} · {TF_LABEL[tf]}</div>
            <div className={`now-state ${stateClass(overall.label)}`}>{analyses["60m"] ? overall.label : "判斷中"}</div>
            <div className="now-reason">{overall.reason}</div>
          </div>
          <div className="now-price">
            <b>{lastBar ? lastBar.close.toFixed(0) : "—"}</b>
            <span>{lastBar ? `資料 ${formatBarLabel(lastBar, tf)}` : "尚無價格"}</span>
            <span>台北 {clock || "—"}</span>
            {stale ? <strong className="stale">資料可能延遲</strong> : <em>{sessionStatus(session)}</em>}
          </div>
        </div>
        {fallbackWarning ? <div className="alert warn" role="status">{fallbackWarning}</div> : null}
        <div className="alerts" aria-live="polite">
          {alerts.length ? alerts.map((alert) => (
            <div key={alert.id} className={`alert ${alert.level}`}>{alert.text}</div>
          )) : <div className="alert info">目前沒有下降軌道或持倉警示。</div>}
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
          {session === "day" ? <div><span>昨夜盤</span><b>{night ? `高 ${night.high}　低 ${night.low}　收 ${night.close}` : "—"}</b></div> : null}
          {session === "day" ? <div><span>今日缺口</span><b className={gap && gap.gap < 0 ? "down" : "up"}>{gap ? `${gap.gap >= 0 ? "+" : ""}${gap.gap.toFixed(0)} 點` : "—"}</b></div> : null}
        </div>
        <div className="hold-box">
          <div className="hold-title">持有多單（選填）</div>
          <div className="hold-form">
            <label>進場價<input inputMode="decimal" value={holdDraft.entry} onChange={(e) => setHoldDraft((prev) => ({ ...prev, entry: e.target.value }))} /></label>
            <label>契約
              <select value={holdDraft.kind} onChange={(e) => setHoldDraft((prev) => ({ ...prev, kind: e.target.value as ContractKind }))}>
                <option value="large">大台 200</option>
                <option value="small">小台 50</option>
                <option value="micro">微台 10</option>
              </select>
            </label>
            <label>口數<input inputMode="numeric" value={holdDraft.lots} onChange={(e) => setHoldDraft((prev) => ({ ...prev, lots: e.target.value }))} /></label>
            <div className="hold-actions">
              <button type="button" onClick={saveHeld}>儲存持倉</button>
              <button type="button" onClick={clearHeld}>清除</button>
            </div>
          </div>
          {markedHeld && lastBar ? (
            <p className={unrealizedNtd(markedHeld, lastBar.close) < 0 ? "down" : "up"}>
              未實現損益 {unrealizedNtd(markedHeld, lastBar.close).toFixed(0)} 元
              （{CONTRACT_LABEL[markedHeld.kind]} {markedHeld.lots} 口，進場 {markedHeld.entry}）
            </p>
          ) : <p className="hint">填入持有中的多單後，會用最新價計算未實現損益，並在接近中線、壓力或停損時提示。</p>}
          <button type="button" className="notify-btn" onClick={() => void enableNotify()}>
            {notifyOn ? "瀏覽器通知已開啟" : "開啟瀏覽器通知"}
          </button>
        </div>
      </section>

      {payload?.liveNote ? <div className="banner">{payload.liveNote}</div> : null}
      {error ? (
        <div className="error">
          {error}
          <button type="button" onClick={() => void load()}>重新讀取</button>
        </div>
      ) : null}
      {loading && !payload ? <div className="error">正在向期交所讀取台指期資料，第一次會比較久。</div> : null}

      <div className="layout">
        <div className="chart-col">
          {tf === "1d" ? (
            <div className="deduct-bar">
              <div className="seg">
                <button type="button" className={showMa60Deduct ? "on" : ""} onClick={() => {
                  setShowMa60Deduct((on) => {
                    window.localStorage.setItem("tx-channel-deduct-60", on ? "0" : "1");
                    return !on;
                  });
                }}>60日扣抵</button>
                <button type="button" className={showMa20Deduct ? "on" : ""} onClick={() => {
                  setShowMa20Deduct((on) => {
                    window.localStorage.setItem("tx-channel-deduct-20", on ? "0" : "1");
                    return !on;
                  });
                }}>20日扣抵</button>
              </div>
              <p className="hint">收盤高於扣抵值→均線往上；低於→往下。框是未來會扣掉的日K收盤範圍，較深的一段是規則用的未來5天。菱形是明天會扣掉的那一根。只用已收完的日K。</p>
              {deductLegend(books["1d"]?.bars ?? [], showMa60Deduct, showMa20Deduct).map((line) => <p key={line} className="deduct-line">{line}</p>)}
              <DailyScenarioPanel view={dailyScenario} latestPrice={latestPrice} compact />
            </div>
          ) : null}
          <CandleChart bars={payload?.bars ?? []} analysis={analysis} payload={payload} showNight={session === "day"} timeframe={tf} showMa60Deduct={showMa60Deduct} showMa20Deduct={showMa20Deduct} />
          <div className="legend">
            <span><i className="sw sw-solid" style={{ color: CHART.upRail }} />上升軌</span>
            <span><i className="sw sw-solid" style={{ color: CHART.downRail }} />下降軌</span>
            <span><i className="sw sw-solid" style={{ color: CHART.mid }} />中線</span>
            <span><i className="sw sw-solid" style={{ color: CHART.mid }} />框</span>
            <span><i className="sw sw-solid" style={{ color: CHART.projection }} />力道投影</span>
            {tf === "1d" ? <span><i className="sw sw-solid" style={{ color: CHART.ma20Line }} />MA20</span> : null}
            {tf === "1d" ? <span><i className="sw sw-solid" style={{ color: CHART.ma60 }} />MA60</span> : null}
            {tf === "1d" ? <span><i className="sw sw-solid" style={{ color: CHART.ma60 }} />60日扣抵區</span> : null}
            {tf === "1d" ? <span><i className="sw sw-solid" style={{ color: CHART.ma20Line }} />20日扣抵區</span> : null}
            <span><i className="sw sw-solid" style={{ color: CHART.dayLevel }} />日盤高低收</span>
            <span><i className="sw sw-solid" style={{ color: CHART.night }} />夜盤高低收</span>
            <span><i className="sw sw-solid" style={{ color: CHART.text }} />前收與現價</span>
            <span>紅漲綠跌。時間是台北時間，軸與十字線標這根 K 棒的收盤；十字線同時寫開盤。日 K 標交易日與 13:45 收盤。單指左右拖曳，雙指縮放。</span>
          </div>
          <button className="panel-toggle" type="button" aria-expanded={panelOpen} onClick={() => setPanelOpen((open) => !open)}>
            {panelOpen ? "收合設定與統計" : "設定與統計"}
          </button>
        </div>

        <aside className={panelOpen ? "side open" : "side"}>
          <section>
            <h2>盤前與位置</h2>
            {session === "day" ? (
              gap ? (
                <div className="kv">
                  <span>日盤缺口</span>
                  <b className={gap.gap >= 0 ? "up" : "down"}>{gap.gap >= 0 ? "+" : ""}{gap.gap.toFixed(0)} 點</b>
                  <span>今開</span><b>{gap.dayOpen}</b>
                  <span>前一日收</span><b>{gap.prevDayClose}</b>
                  <span>對夜盤收</span>
                  <b>{gap.gapVsNight == null ? "—" : `${gap.gapVsNight >= 0 ? "+" : ""}${gap.gapVsNight.toFixed(0)} 點`}</b>
                </div>
              ) : <p>尚無缺口資料。</p>
            ) : <p className="hint">全盤把夜盤與日盤接成一條連續走勢，不畫日盤缺口。</p>}
            {session === "day" && night ? (
              <p>
                夜盤 {night.tradeDate}：高 {night.high}、低 {night.low}、收 {night.close}。
                {night.retestedSupport ? " 夜盤曾回測支撐。" : " 夜盤未明確回測前段支撐。"}
                {night.note}
              </p>
            ) : null}
            {session === "day" ? <p className="hint">日盤缺口＝今日 08:45 開盤減前一日盤 13:45 收盤。夜盤異常價不當錨點。</p> : <p className="hint">夜盤異常價不當錨點。</p>}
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
              <button type="button" className={params.ruleSet !== "F" && params.ruleSet !== "swing" ? "on" : ""} onClick={() => setRuleSet("original")}>原始規則</button>
              <button type="button" className={params.ruleSet === "F" ? "on" : ""} onClick={() => setRuleSet("F")}>F 勝率優先</button>
              <button type="button" className={params.ruleSet === "swing" ? "on" : ""} onClick={() => setRuleSet("swing")}>日K做多短波段</button>
            </div>
            <p className="hint">目前統計規則：{RULE_LABEL[params.ruleSet] ?? "原始規則"}。日K做多短波段以日K為主，其他週期也能計算。</p>
            {stats ? (
              <>
                <div className="statgrid">
                  <div className="stat">筆數<b>{stats.trades}</b></div>
                  <div className="stat">勝率<b>{stats.winRate == null ? "—" : `${(stats.winRate * 100).toFixed(1)}%`}</b></div>
                  <div className="stat">平均損益<b>{fmt(stats.avgPnl)}</b></div>
                  <div className="stat">最大回撤<b>{stats.maxDrawdown.toFixed(1)} 點</b></div>
                  <div className="stat">平均獲利<b>{fmt(stats.avgWin)}</b></div>
                  <div className="stat">平均虧損<b>{fmt(stats.avgLoss)}</b></div>
                  {stats.ruleSet === "F" || stats.ruleSet === "swing" ? (
                    <>
                      <div className="stat">平均毛損益<b>{fmt(stats.avgGross)}</b></div>
                      <div className="stat">平均淨損益<b>{fmt(stats.avgNet)}</b></div>
                    </>
                  ) : null}
                </div>
                <p className="hint">
                  {stats.ruleSet === "F"
                    ? `勝 ${stats.wins}、敗 ${stats.losses}。淨損益已扣每筆 ${params.costPoints} 點。`
                    : stats.ruleSet === "swing"
                      ? `未平倉 ${stats.openTrades} 筆，不列入勝率。勝 ${stats.wins}、敗 ${stats.losses}。淨損益已扣每筆 ${params.costPoints} 點。`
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

function sessionStatus(session: MarketSession): string {
  if (session === "full" ? isTradingHours() : isSessionOpen(session)) return "交易中，自動更新";
  if (isTradingHours()) return "此時段已收盤";
  return "非交易時段";
}

const SCENARIO_TONE: Record<ScenarioKey, string> = { 偏多: "bull", 盤整: "range", 偏空: "bear" };

function DailyScenarioPanel({ view, latestPrice, compact = false }: { view: DailyScenarioView | null; latestPrice: number | null; compact?: boolean }) {
  if (!view) {
    if (compact) return null;
    return (
      <section className="scenario-panel" aria-label="日K情境">
        <div className="scenario-kicker">日K情境</div>
        <div className="scenario-state">判斷中</div>
      </section>
    );
  }
  const price = latestPrice ?? view.close;
  const priceNote = Math.round(price) === Math.round(view.close)
    ? `最新價 ${formatPoints(price)}`
    : `最新價 ${formatPoints(price)}，情境用已收完日K收盤 ${formatPoints(view.close)}`;
  return (
    <section className={compact ? "scenario-box compact" : "scenario-panel"} aria-label="日K情境">
      {compact ? null : <div className="scenario-kicker">日K情境</div>}
      <div className={`scenario-state ${view.current ? SCENARIO_TONE[view.current] : ""}`}>{view.current ?? "尚未歸類"}</div>
      <p className="hint">{priceNote}。距離是觸發價減最新價。</p>
      {view.rows.map((row) => (
        <div key={row.key} className={`scenario ${SCENARIO_TONE[row.key]}${row.active ? " on" : ""}`}>
          <b>{row.key}</b>
          <div>
            <span>{row.text}</span>
            {row.levels.length ? (
              <span className="scenario-levels">
                {row.levels.map((level) => `${level.name} ${formatPoints(level.price)}（${formatPointGap(level.price, price)}）`).join("　")}
              </span>
            ) : null}
          </div>
        </div>
      ))}
      <p className="hint">不是投資建議。</p>
    </section>
  );
}

function deductLegend(bars: Bar[], showMa60: boolean, showMa20: boolean): string[] {
  const closed = closedDailyBars(bars, Math.floor(Date.now() / 1000));
  const lines: string[] = [];
  const averages = maLegend(closed);
  if (averages) lines.push(averages);
  const projected = projectedMa60(closed);
  if (projected != null) lines.push(`若價格持平，20 天後 MA60 約 ${formatPoints(projected)}`);
  if (showMa60) {
    const zone = deductZone(closed, 60);
    if (zone) lines.push(zone.label);
  }
  if (showMa20) {
    const zone = deductZone(closed, 20);
    if (zone) lines.push(zone.label);
  }
  return lines;
}

function dataStale(payload: MarketPayload, tf: Timeframe, session: MarketSession): boolean {
  if (payload.bars.length && barsBehindCompletedSession(payload.bars, session)) return true;
  const open = session === "full" ? isTradingHours() : isSessionOpen(session);
  if (!open) return false;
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
