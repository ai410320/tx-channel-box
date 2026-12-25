"use client";

import type { SignalLight } from "@/lib/positioning";

export function SignalPanel({ signals, disclaimer, asOf }: { signals: SignalLight[] | null; disclaimer: string; asOf: string }) {
  return (
    <div className="signals" aria-label="籌碼燈號">
      <div className="signals-head">
        <b>籌碼燈號</b>
        <span>{asOf ? `資料 ${asOf}` : "讀取中"}</span>
        <a href="/flow">法人與散戶動向</a>
      </div>
      <div className="signal-grid">
        {(signals ?? []).map((signal) => (
          <div key={signal.id} className="signal">
            <i className={`light ${signal.light}`} aria-hidden="true" />
            <div>
              <b>{signal.title}</b>
              <span>{signal.value} · {signal.detail}</span>
              <em>{signal.explain}</em>
            </div>
          </div>
        ))}
      </div>
      <p className="hint">{disclaimer}</p>
    </div>
  );
}
