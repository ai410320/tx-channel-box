"use client";

import { tailorHeldAction, type MarketAction } from "@/lib/action";

function px(value: number | null): string {
  return value == null ? "—" : value.toFixed(0);
}

export function ActionPanel({ action, held, last, session }: { action: MarketAction | null; held: boolean; last: number | null; session: "full" | "day" }) {
  if (!action || action.session !== session) {
    return (
      <section className="action" aria-label="現在該做什麼">
        <div className="action-kicker">現在該做什麼</div>
        <div className="action-state">判斷中</div>
      </section>
    );
  }
  const shown = tailorHeldAction(action, last, held);
  return (
    <section className="action" aria-label="現在該做什麼">
      <div className="action-kicker">現在該做什麼</div>
      <div className="action-state">{shown.state}{action.size !== "none" && shown.state === "可進場做多" ? ` · ${action.size === "half" ? "半倉" : "全倉"}` : ""}</div>
      <p className="action-reason">{shown.reason}</p>
      {action.turning ? <p className="action-turn">{action.turning}</p> : null}
      <div className="action-prices">
        <span>支撐 {px(action.prices.support)}</span>
        <span>壓力 {px(action.prices.resistance)}</span>
        <span>停損 {px(action.prices.stop)}</span>
        <span>目標一 中線 {px(action.prices.target1)}</span>
        <span>目標二 {action.direction.regime === "down" ? "中線" : "上軌"} {px(action.prices.target2)}</span>
      </div>
      <p className="hint">{action.session === "day" ? "日盤" : "全盤"} · {action.context.sizeNote} 計算時間 {new Date(action.computedAt).toLocaleString("zh-TW", { timeZone: "Asia/Taipei" })}。{action.basedOnBarClose ? ` 收盤判斷用到 ${new Date(action.basedOnBarClose).toLocaleString("zh-TW", { timeZone: "Asia/Taipei" })} 已收完的 K 棒。` : ""}</p>
      {action.staleWarning ? <div className="alert warn" role="status">{action.staleWarning}</div> : null}
      <p className="hint">{action.disclaimer}</p>
    </section>
  );
}
