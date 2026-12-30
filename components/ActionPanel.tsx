"use client";

import { tailorHeldAction, type MarketAction } from "@/lib/action";

function px(value: number | null): string {
  return value == null ? "—" : value.toFixed(0);
}

function signed(value: number | null): string {
  if (value == null) return "—";
  return `${value > 0 ? "+" : ""}${Math.round(value)}`;
}

function mark(ok: boolean, missing = false): string {
  if (missing) return "缺";
  return ok ? "✓" : "✗";
}

function actionTone(state: string): string {
  if (state === "可進場做多" || state.startsWith("準備做多") || state === "持有續抱") return "go";
  if (state === "出場/停損" || state === "不做新多單") return "stop";
  if (state === "到目標減碼") return "trim";
  return "wait";
}

export function ActionPanel({ action, held, last, session, entry }: { action: MarketAction | null; held: boolean; last: number | null; session: "full" | "day"; entry?: number | null }) {
  if (!action || action.session !== session) {
    return (
      <section className="action" aria-label="現在該做什麼">
        <div className="action-kicker">現在該做什麼</div>
        <div className="action-state">判斷中</div>
      </section>
    );
  }
  const shown = tailorHeldAction(action, last, held, entry);
  const chip = action.context.chip;
  const deduct = action.context.deduct;
  const chipMissing = !chip?.chipConfirmed && (!chip?.date || chip.foreignFuturesChg == null || chip.mtxRetailNet == null);
  return (
    <section className="action" aria-label="現在該做什麼">
      <div className="action-kicker">現在該做什麼</div>
      <div className={`action-state ${actionTone(shown.state)}`}>{shown.state}{action.size !== "none" && shown.state === "可進場做多" ? ` · ${action.size === "half" ? "半倉" : "全倉"}` : ""}</div>
      <p className="action-reason">{shown.reason}</p>
      {action.turning ? <p className="action-turn">{action.turning}</p> : null}
      <div className="action-prices">
        <span>支撐 {px(action.prices.support)}</span>
        <span>壓力 {px(action.prices.resistance)}</span>
        <span>停損 {held && shown.stop != null && shown.stop !== action.prices.stop ? `保本 ${px(shown.stop)}` : px(shown.stop ?? action.prices.stop)}</span>
        <span>目標一 中線 {px(action.prices.target1)}</span>
        <span>目標二 {action.direction.regime === "down" ? "中線" : "上軌"} {px(action.prices.target2)}</span>
      </div>
      <div className="action-rules">
        <div>
          <b>籌碼濾網 {mark(Boolean(chip?.chipConfirmed), chipMissing)}</b>
          <span>{chip?.date ? `用 ${chip.date} 收盤後資料，不含當天` : "籌碼資料缺"}</span>
          <span>外資臺指期淨部位變化 {signed(chip?.foreignFuturesChg ?? null)}</span>
          <span>小台散戶淨部位 {signed(chip?.mtxRetailNet ?? null)}</span>
        </div>
        <div>
          <b>20日扣抵 {mark(Boolean(deduct?.ma20Bullish), !deduct?.ma20Deducts?.length)}</b>
          <span>{deduct?.ma20Deducts?.length ? deduct.ma20Deducts.map((value) => Math.round(value)).join("、") : "日K不足"}</span>
        </div>
        <div>
          <b>60日扣抵 {mark(Boolean(deduct?.ma60Bullish), !deduct?.ma60Deducts?.length)}</b>
          <span>{deduct?.ma60Deducts?.length ? deduct.ma60Deducts.map((value) => Math.round(value)).join("、") : "日K不足"}</span>
        </div>
      </div>
      {deduct?.blockNote ? <p className="action-deduct-note">{deduct.blockNote}</p> : null}
      <p className="hint">{action.session === "day" ? "日盤" : "全盤"} · {action.context.sizeNote} 計算時間 {new Date(action.computedAt).toLocaleString("zh-TW", { timeZone: "Asia/Taipei" })}。{action.basedOnBarClose ? ` 收盤判斷用到 ${new Date(action.basedOnBarClose).toLocaleString("zh-TW", { timeZone: "Asia/Taipei" })} 已收完的 K 棒。` : ""}</p>
      {action.staleWarning ? <div className="alert warn" role="status">{action.staleWarning}</div> : null}
      <p className="hint">{action.disclaimer}</p>
    </section>
  );
}
