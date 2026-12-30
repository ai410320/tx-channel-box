import { addDays, isTradingDay, previousTradingDay, taipeiParts, taipeiUnix } from "./time";
import type { Bar, SessionKind } from "./types";
import type { BarSnapshot, SnapshotDailyRow, SnapshotDayBars } from "./server/snapshot";

/** Same window the chart loader keeps for 5-minute and 60-minute history. */
export const SNAPSHOT_INTRADAY_DAYS = 20;

export interface SnapshotIssue {
  message: string;
}

function saneBar(bar: Bar, session: SessionKind, tradeDate: string, month: string): string | null {
  if (bar.session !== session || bar.tradeDate !== tradeDate) return `${tradeDate} ${session} 的交易日或時段不對`;
  if (month && bar.contract !== month) return `${tradeDate} ${session} 的契約 ${bar.contract} 與近月 ${month} 不同`;
  if (![bar.open, bar.high, bar.low, bar.close].every((n) => Number.isFinite(n) && n > 1000 && n < 200000)) {
    return `${tradeDate} ${session} 有不合理的價格`;
  }
  if (bar.high < Math.max(bar.open, bar.close) || bar.low > Math.min(bar.open, bar.close) || bar.high < bar.low) {
    return `${tradeDate} ${session} 的高低價不合理`;
  }
  if (!Number.isFinite(bar.volume) || bar.volume < 0) return `${tradeDate} ${session} 的成交量不合理`;
  const parts = taipeiParts(new Date(bar.time * 1000));
  const hm = parts.hour * 100 + parts.minute;
  if (session === "day" && !(hm >= 845 && hm <= 1345)) return `${tradeDate} 日盤 K 棒時間 ${hm} 不在盤中`;
  if (session === "night" && !(hm >= 1500 || hm <= 500)) return `${tradeDate} 夜盤 K 棒時間 ${hm} 不在盤中`;
  return null;
}

function checkSeries(bars: Bar[], session: SessionKind, tradeDate: string, month: string, label: string): SnapshotIssue[] {
  const issues: SnapshotIssue[] = [];
  const seen = new Set<number>();
  let prev = 0;
  for (const bar of bars) {
    const bad = saneBar(bar, session, tradeDate, month);
    if (bad) issues.push({ message: `${label}: ${bad}` });
    if (seen.has(bar.time)) issues.push({ message: `${label}: ${tradeDate} 有重複的 K 棒` });
    seen.add(bar.time);
    if (prev && bar.time < prev) issues.push({ message: `${label}: ${tradeDate} 的 K 棒時間沒有照順序` });
    prev = bar.time;
  }
  return issues;
}

function lastClock(bars: Bar[]): number {
  const last = bars.at(-1);
  if (!last) return 0;
  const parts = taipeiParts(new Date(last.time * 1000));
  return parts.hour * 100 + parts.minute;
}

function sessionClosed(tradeDate: string, session: SessionKind, now: Date): boolean {
  const parts = taipeiParts(now);
  const hm = parts.hour * 100 + parts.minute;
  if (session === "day") {
    if (tradeDate < parts.ymd) return true;
    return tradeDate === parts.ymd && hm >= 1345;
  }
  // Night session for a trade date closes at 05:00 on the morning after the evening it opened.
  const closeMorning = addDays(previousTradingDay(tradeDate), 1);
  const closeAt = taipeiUnix(closeMorning, "050000");
  return Math.floor(now.getTime() / 1000) >= closeAt;
}

export function trimSnapshotDays(days: Record<string, SnapshotDayBars>, keep = SNAPSHOT_INTRADAY_DAYS): Record<string, SnapshotDayBars> {
  const dates = Object.keys(days).sort();
  const kept = dates.slice(-keep);
  const out: Record<string, SnapshotDayBars> = {};
  for (const date of kept) out[date] = days[date];
  return out;
}

export function validateSnapshot(next: BarSnapshot, prior: BarSnapshot | null, now = new Date()): SnapshotIssue[] {
  const issues: SnapshotIssue[] = [];
  if (!next.savedThrough || !Array.isArray(next.dailyRows) || next.dailyRows.length < 100 || !next.days) {
    return [{ message: "存檔格式不完整" }];
  }
  const dailyDates = [...new Set(next.dailyRows.map((row) => row.date))].sort();
  if (dailyDates[0] !== next.dailyFrom) issues.push({ message: `日 K 起始日應為 ${next.dailyFrom}` });
  if (prior && next.savedThrough < prior.savedThrough) issues.push({ message: "存檔日期不可往回退" });

  const dayKeys = Object.keys(next.days).sort();
  if (dayKeys.length > SNAPSHOT_INTRADAY_DAYS) issues.push({ message: `5 分與 60 分只保留最近 ${SNAPSHOT_INTRADAY_DAYS} 個交易日` });
  if (dayKeys.length < 10) issues.push({ message: "5 分與 60 分交易日太少" });

  for (const date of dayKeys) {
    const day = next.days[date];
    if (!day?.month) issues.push({ message: `${date} 缺少近月契約` });
    issues.push(...checkSeries(day.day5, "day", date, day.month, "5分日盤"));
    issues.push(...checkSeries(day.day60, "day", date, day.month, "60分日盤"));
    issues.push(...checkSeries(day.night5, "night", date, day.month, "5分夜盤"));
    issues.push(...checkSeries(day.night60, "night", date, day.month, "60分夜盤"));
    if (sessionClosed(date, "day", now) && day.day5.length) {
      const clock = lastClock(day.day5);
      if (day.day5.length < 48 || (clock !== 1340 && clock !== 1345)) {
        issues.push({ message: `${date} 日盤 5 分 K 不完整` });
      }
    }
    if (sessionClosed(date, "night", now) && day.night5.length) {
      const clock = lastClock(day.night5);
      if (day.night5.length < 120 || (clock !== 455 && clock !== 500)) {
        issues.push({ message: `${date} 夜盤 5 分 K 不完整` });
      }
    }
    if (sessionClosed(date, "day", now) && !day.day5.length && dayKeys.at(-1) === date && next.savedThrough === date) {
      // A night-only trade date can be the saved-through date before the day session closes.
    } else if (sessionClosed(date, "day", now) && date < (dayKeys.at(-1) ?? date) && !day.day5.length) {
      issues.push({ message: `${date} 缺少已收盤的日盤 K 棒` });
    }
  }

  if (prior) {
    const priorKeys = Object.keys(prior.days).sort();
    const windowStart = dayKeys[0] ?? "";
    for (const date of priorKeys) {
      if (date < windowStart) continue;
      if (!next.days[date]) issues.push({ message: `相對上一份存檔缺少 ${date}` });
      const before = prior.days[date];
      const after = next.days[date];
      if (!before || !after) continue;
      if (before.day5.length && after.day5.length < before.day5.length) issues.push({ message: `${date} 日盤 5 分 K 比上一份存檔少` });
      if (before.night5.length && after.night5.length < before.night5.length) issues.push({ message: `${date} 夜盤 5 分 K 比上一份存檔少` });
    }
    let cursor = addDays(prior.savedThrough, 1);
    const end = next.savedThrough;
    while (cursor <= end) {
      if (isTradingDay(cursor) && !next.days[cursor] && cursor <= (dayKeys.at(-1) ?? "")) {
        // Trading dates inside the intraday window must be present. Older dates live only in daily rows.
        if (!windowStart || cursor >= windowStart) issues.push({ message: `交易日 ${cursor} 沒有補進存檔` });
      }
      if (isTradingDay(cursor) && !dailyDates.includes(cursor) && cursor < taipeiParts(now).ymd) {
        issues.push({ message: `日 K 缺少交易日 ${cursor}` });
      }
      cursor = addDays(cursor, 1);
    }
  }

  for (const row of next.dailyRows.slice(-8)) {
    if (!saneDaily(row)) issues.push({ message: `日 K ${row.date} ${row.session} 價格不合理` });
  }
  return issues;
}

function saneDaily(row: SnapshotDailyRow): boolean {
  return [row.open, row.high, row.low, row.close].every((n) => Number.isFinite(n) && n > 1000 && n < 200000)
    && row.high >= Math.max(row.open, row.close)
    && row.low <= Math.min(row.open, row.close)
    && row.high >= row.low;
}
