import { unzipSync } from "fflate";
import { completedBars } from "./action";
import { aggregate } from "./bars";
import { minutesFromChartHistory, sessionMinutes } from "./liveMinutes";
import { SNAPSHOT_INTRADAY_DAYS, trimSnapshotDays, validateSnapshot } from "./snapshotValidate";
import { addDays, isTradingDay, monthCode, taipeiParts, taipeiUnix } from "./time";
import type { BarSnapshot, SnapshotDailyRow, SnapshotDayBars } from "./server/snapshot";
import type { MinuteBar, SessionKind } from "./types";

const UA = "Mozilla/5.0 (compatible; TXChannelBox/1.0; research)";
const MIS_UA =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";
const DAILY_CSV = "https://www.taifex.com.tw/cht/3/futDataDown";
const TICK_ZIP = "https://www.taifex.com.tw/file/taifex/Dailydownload/DailydownloadCSV/Daily_";
const OPENAPI_DAILY = "https://openapi.taifex.com.tw/v1/DailyMarketReportFut";
const MIS_HOME = "https://mis.taifex.com.tw/futures/";
const MIS_CHART = "https://mis.taifex.com.tw/futures/api/getChartData1M";
const CHART_HISTORY = "https://ws.api.cnyes.com/ws/api/v1/charting/history";
const FETCH_MS = 45_000;

export interface RefreshResult {
  snapshot: BarSnapshot;
  changed: boolean;
  notes: string[];
}

function ymdSlash(ymd: string): string {
  return ymd.replaceAll("-", "/");
}

async function fetchBuf(url: string, init?: RequestInit): Promise<Uint8Array> {
  const res = await fetch(url, {
    ...init,
    headers: { "User-Agent": UA, ...(init?.headers ?? {}) },
    cache: "no-store",
    signal: AbortSignal.timeout(FETCH_MS),
  });
  if (!res.ok) throw new Error(`下載失敗 ${res.status} ${url}`);
  return new Uint8Array(await res.arrayBuffer());
}

function parseDailyCsv(text: string): SnapshotDailyRow[] {
  const lines = text.split(/\r?\n/).filter(Boolean);
  const out: SnapshotDailyRow[] = [];
  for (let i = 1; i < lines.length; i++) {
    const cols = lines[i].split(",").map((c) => c.trim());
    if (cols.length < 18 || cols[1] !== "TX") continue;
    const month = cols[2];
    if (!/^\d{6}$/.test(month)) continue;
    const session: SessionKind | null = cols[17] === "一般" ? "day" : cols[17] === "盤後" ? "night" : null;
    if (!session) continue;
    const open = Number(cols[3]);
    const high = Number(cols[4]);
    const low = Number(cols[5]);
    const close = Number(cols[6]);
    const volume = Number(cols[9]);
    if (![open, high, low, close].every((n) => Number.isFinite(n) && n > 0)) continue;
    out.push({
      date: cols[0].replaceAll("/", "-"),
      month,
      session,
      open,
      high,
      low,
      close,
      volume: Number.isFinite(volume) ? volume : 0,
    });
  }
  return out;
}

async function downloadDailyCsv(start: string, end: string): Promise<SnapshotDailyRow[]> {
  const rows: SnapshotDailyRow[] = [];
  let cursor = start;
  while (cursor <= end) {
    const chunkEnd = addDays(cursor, 27) < end ? addDays(cursor, 27) : end;
    const body = new URLSearchParams({
      down_type: "1",
      commodity_id: "TX",
      commodity_id2: "",
      queryStartDate: ymdSlash(cursor),
      queryEndDate: ymdSlash(chunkEnd),
    });
    const buf = await fetchBuf(DAILY_CSV, {
      method: "POST",
      headers: {
        "Content-Type": "application/x-www-form-urlencoded",
        Referer: "https://www.taifex.com.tw/cht/3/futDailyMarketView",
      },
      body,
    });
    const text = new TextDecoder("big5").decode(buf);
    if (!text.startsWith("交易日期")) throw new Error("期交所每日行情沒有回傳 CSV");
    rows.push(...parseDailyCsv(text));
    cursor = addDays(chunkEnd, 1);
  }
  return rows;
}

async function fetchOpenApiDaily(): Promise<SnapshotDailyRow[]> {
  const res = await fetch(OPENAPI_DAILY, {
    headers: { "User-Agent": UA, Accept: "application/json" },
    cache: "no-store",
    signal: AbortSignal.timeout(FETCH_MS),
  });
  if (!res.ok) throw new Error(`OpenAPI ${res.status}`);
  const data = (await res.json()) as Array<Record<string, string>>;
  if (!Array.isArray(data)) throw new Error("期交所 OpenAPI 沒有回傳每日行情");
  const out: SnapshotDailyRow[] = [];
  for (const item of data) {
    if (item.Contract !== "TX") continue;
    const month = item["ContractMonth(Week)"] || "";
    if (!/^\d{6}$/.test(month)) continue;
    const session: SessionKind | null = item.TradingSession === "一般" ? "day" : item.TradingSession === "盤後" ? "night" : null;
    if (!session) continue;
    const dateRaw = item.Date || "";
    if (!/^\d{8}$/.test(dateRaw)) continue;
    const open = Number(item.Open);
    const high = Number(item.High);
    const low = Number(item.Low);
    const close = Number(item.Last);
    const volume = Number(item.Volume);
    if (![open, high, low, close].every((n) => Number.isFinite(n) && n > 0)) continue;
    out.push({
      date: `${dateRaw.slice(0, 4)}-${dateRaw.slice(4, 6)}-${dateRaw.slice(6, 8)}`,
      month,
      session,
      open,
      high,
      low,
      close,
      volume: Number.isFinite(volume) ? volume : 0,
    });
  }
  return out;
}

function mergeDaily(base: SnapshotDailyRow[], extra: SnapshotDailyRow[]): SnapshotDailyRow[] {
  const map = new Map<string, SnapshotDailyRow>();
  for (const row of base) map.set(`${row.date}|${row.month}|${row.session}`, row);
  for (const row of extra) map.set(`${row.date}|${row.month}|${row.session}`, row);
  return [...map.values()].sort((a, b) => a.date.localeCompare(b.date) || a.month.localeCompare(b.month) || a.session.localeCompare(b.session));
}

function pickMonth(rows: SnapshotDailyRow[], date: string, fallback: string): string {
  const dayRows = rows.filter((row) => row.date === date && row.session === "day");
  const pool = dayRows.length ? dayRows : rows.filter((row) => row.date === date);
  pool.sort((a, b) => b.volume - a.volume);
  return pool[0]?.month || fallback;
}

function sessionOfClock(hhmmss: string): SessionKind | null {
  const n = Number(hhmmss.padStart(6, "0").slice(0, 4));
  if (n >= 845 && n <= 1345) return "day";
  if (n >= 1500 || n <= 500) return "night";
  return null;
}

type Acc = { o: number; h: number; l: number; c: number; v: number; cal: string; sess: SessionKind; hhmm: string };

function minutesFromTickCsv(text: string, tradeDate: string, month: string): MinuteBar[] {
  const buckets = new Map<string, Acc>();
  const lines = text.split(/\r?\n/);
  for (let i = 1; i < lines.length; i++) {
    const cols = lines[i].split(",");
    if (cols.length < 6 || cols[1].trim() !== "TX" || cols[2].trim() !== month) continue;
    const calRaw = cols[0].trim();
    const clock = cols[3].trim().padStart(6, "0");
    const sess = sessionOfClock(clock);
    const price = Number(cols[4]);
    const qty = Number(cols[5]) / 2;
    if (calRaw.length !== 8 || !sess || !Number.isFinite(price) || price <= 0) continue;
    const cal = `${calRaw.slice(0, 4)}-${calRaw.slice(4, 6)}-${calRaw.slice(6, 8)}`;
    const hhmm = clock.slice(0, 4);
    const key = `${cal}|${hhmm}|${sess}`;
    const acc = buckets.get(key);
    if (!acc) buckets.set(key, { o: price, h: price, l: price, c: price, v: qty, cal, sess, hhmm });
    else {
      acc.h = Math.max(acc.h, price);
      acc.l = Math.min(acc.l, price);
      acc.c = price;
      acc.v += qty;
    }
  }
  const out: MinuteBar[] = [];
  for (const acc of buckets.values()) {
    out.push({
      time: taipeiUnix(acc.cal, `${acc.hhmm}00`),
      calendarDate: acc.cal,
      tradeDate,
      session: acc.sess,
      contract: month,
      open: acc.o,
      high: acc.h,
      low: acc.l,
      close: acc.c,
      volume: acc.v,
    });
  }
  out.sort((a, b) => a.time - b.time);
  return out;
}

async function downloadTickMinutes(tradeDate: string, month: string): Promise<MinuteBar[]> {
  const stamp = tradeDate.replaceAll("-", "_");
  const zip = await fetchBuf(`${TICK_ZIP}${stamp}.zip`);
  const files = unzipSync(zip);
  const name = Object.keys(files)[0];
  if (!name) throw new Error(`逐筆檔是空的 ${tradeDate}`);
  const text = new TextDecoder("big5").decode(files[name]);
  const minutes = minutesFromTickCsv(text, tradeDate, month);
  if (!minutes.length) throw new Error(`逐筆檔沒有 ${month} ${tradeDate}`);
  return minutes;
}

async function misCookie(): Promise<string> {
  const res = await fetch(MIS_HOME, {
    headers: { "User-Agent": MIS_UA, Accept: "text/html" },
    cache: "no-store",
    redirect: "follow",
    signal: AbortSignal.timeout(FETCH_MS),
  });
  if (!res.ok) throw new Error(`MIS ${res.status}`);
  const cookies = typeof res.headers.getSetCookie === "function" ? res.headers.getSetCookie() : [];
  return cookies.map((item) => item.split(";")[0]).filter(Boolean).join("; ");
}

async function misMinutes(month: string, session: SessionKind, tradeDate: string): Promise<MinuteBar[]> {
  const cookie = await misCookie().catch(() => "");
  const symbol = `${monthCode(month)}-${session === "day" ? "F" : "M"}`;
  const res = await fetch(MIS_CHART, {
    method: "POST",
    headers: {
      "User-Agent": MIS_UA,
      Accept: "application/json",
      "Content-Type": "application/json",
      Origin: "https://mis.taifex.com.tw",
      Referer: MIS_HOME,
      ...(cookie ? { Cookie: cookie } : {}),
    },
    body: JSON.stringify({ SymbolID: symbol }),
    cache: "no-store",
    signal: AbortSignal.timeout(FETCH_MS),
  });
  if (!res.ok) throw new Error(`MIS chart ${res.status}`);
  const json = (await res.json()) as { RtData?: { Ticks?: string[][]; Quote?: { CDate?: string } } };
  const ticks = json.RtData?.Ticks ?? [];
  const endDate = json.RtData?.Quote?.CDate
    ? `${json.RtData.Quote.CDate.slice(0, 4)}-${json.RtData.Quote.CDate.slice(4, 6)}-${json.RtData.Quote.CDate.slice(6, 8)}`
    : tradeDate;
  const out: MinuteBar[] = [];
  for (const tick of ticks) {
    const endClock = String(tick[0] ?? "").padStart(6, "0");
    const endMin = Number(endClock.slice(0, 2)) * 60 + Number(endClock.slice(2, 4));
    const startMin = (endMin + 24 * 60 - 1) % (24 * 60);
    const hh = String(Math.floor(startMin / 60)).padStart(2, "0");
    const mm = String(startMin % 60).padStart(2, "0");
    const clock = `${hh}${mm}`;
    let cal = endDate;
    if (session === "night") {
      const endHm = Number(endClock.slice(0, 4));
      cal = endHm <= 500 ? endDate : addDays(endDate, -1);
    }
    const open = Number(tick[1]);
    const high = Number(tick[2]);
    const low = Number(tick[3]);
    const close = Number(tick[4]);
    if (!(open > 0 && high > 0 && low > 0 && close > 0)) continue;
    out.push({
      time: taipeiUnix(cal, `${clock}00`),
      calendarDate: cal,
      tradeDate,
      session,
      contract: month,
      open,
      high,
      low,
      close,
      volume: Number(tick[5]) || 0,
    });
  }
  return out.filter((bar) => bar.session === session);
}

async function cnyesMinutes(month: string): Promise<MinuteBar[]> {
  const now = Math.floor(Date.now() / 1000);
  const params = new URLSearchParams({
    resolution: "1",
    symbol: "TWF:TXF:FUTURES",
    from: String(now - 36 * 3600),
    to: String(now),
  });
  const res = await fetch(`${CHART_HISTORY}?${params}`, {
    headers: { "User-Agent": MIS_UA, Accept: "application/json", Referer: "https://www.cnyes.com/" },
    cache: "no-store",
    signal: AbortSignal.timeout(FETCH_MS),
  });
  if (!res.ok) throw new Error(`cnyes ${res.status}`);
  const json = (await res.json()) as { data?: { t?: unknown; o?: unknown; h?: unknown; l?: unknown; c?: unknown; v?: unknown } };
  return minutesFromChartHistory(json.data ?? {}, month);
}

function closedDayBars(minutes: MinuteBar[], month: string, tradeDate: string, nowSec: number): SnapshotDayBars {
  const day = minutes.filter((bar) => bar.session === "day" && bar.tradeDate === tradeDate);
  const night = minutes.filter((bar) => bar.session === "night" && bar.tradeDate === tradeDate);
  return {
    month,
    day5: completedBars(aggregate(day, "5m", "day"), "5m", nowSec),
    day60: completedBars(aggregate(day, "60m", "day"), "60m", nowSec),
    night5: completedBars(aggregate(night, "5m", "night"), "5m", nowSec),
    night60: completedBars(aggregate(night, "60m", "night"), "60m", nowSec),
  };
}

function dailyFromBars(bars: SnapshotDayBars, tradeDate: string): SnapshotDailyRow[] {
  const rows: SnapshotDailyRow[] = [];
  const add = (session: SessionKind, series: SnapshotDayBars["day5"]) => {
    if (!series.length) return;
    rows.push({
      date: tradeDate,
      month: bars.month,
      session,
      open: series[0].open,
      high: Math.max(...series.map((bar) => bar.high)),
      low: Math.min(...series.map((bar) => bar.low)),
      close: series[series.length - 1].close,
      volume: series.reduce((sum, bar) => sum + bar.volume, 0),
    });
  };
  add("day", bars.day5);
  add("night", bars.night5);
  return rows;
}

function tradingDatesAfter(startExclusive: string, endInclusive: string): string[] {
  const out: string[] = [];
  let cursor = addDays(startExclusive, 1);
  while (cursor <= endInclusive) {
    if (isTradingDay(cursor)) out.push(cursor);
    cursor = addDays(cursor, 1);
  }
  return out;
}

function latestCoveredDate(days: Record<string, SnapshotDayBars>, dailyRows: SnapshotDailyRow[]): string {
  const dayDates = Object.keys(days).sort();
  const daily = dailyRows.reduce((latest, row) => (row.date > latest ? row.date : latest), "");
  return [dayDates.at(-1) ?? "", daily].sort().at(-1) ?? "";
}

export async function refreshBarSnapshot(prior: BarSnapshot, now = new Date()): Promise<RefreshResult> {
  const notes: string[] = [];
  const nowSec = Math.floor(now.getTime() / 1000);
  const today = taipeiParts(now).ymd;
  let dailyRows = prior.dailyRows;
  const dailyStart = addDays(prior.savedThrough, -3);
  try {
    const fresh = await downloadDailyCsv(dailyStart, today);
    if (fresh.length) dailyRows = mergeDaily(dailyRows, fresh);
    notes.push(`每日行情補到 ${dailyRows.reduce((latest, row) => (row.date > latest ? row.date : latest), "")}`);
  } catch (err) {
    notes.push(`每日行情 CSV 讀不到：${err instanceof Error ? err.message : "未知錯誤"}`);
    try {
      const open = await fetchOpenApiDaily();
      if (open.length) dailyRows = mergeDaily(dailyRows, open);
      notes.push("每日行情改用 OpenAPI 補最近資料");
    } catch (openErr) {
      notes.push(`OpenAPI 每日行情讀不到：${openErr instanceof Error ? openErr.message : "未知錯誤"}`);
    }
  }

  const lastPriorDay = Object.keys(prior.days).sort().at(-1) ?? prior.savedThrough;
  const priorLast = prior.days[lastPriorDay];
  const priorIncomplete = !priorLast || priorLast.day5.length < 48 || priorLast.night5.length < 120;
  const wanted = [
    ...(priorIncomplete ? [lastPriorDay] : []),
    ...tradingDatesAfter(lastPriorDay, today),
  ];
  const days: Record<string, SnapshotDayBars> = { ...prior.days };
  let fallbackMonth = prior.days[lastPriorDay]?.month || "";
  let cnyesCache: MinuteBar[] | null = null;

  for (const date of wanted) {
    const month = pickMonth(dailyRows, date, days[date]?.month || fallbackMonth);
    if (!month) throw new Error(`${date} 找不到近月契約`);
    fallbackMonth = month;
    let minutes: MinuteBar[] = [];
    try {
      minutes = await downloadTickMinutes(date, month);
      notes.push(`${date} 用逐筆檔`);
    } catch (err) {
      notes.push(`${date} 逐筆檔讀不到：${err instanceof Error ? err.message : "未知錯誤"}`);
      const recovered: MinuteBar[] = [];
      for (const session of ["night", "day"] as SessionKind[]) {
        try {
          const mis = await misMinutes(month, session, date);
          recovered.push(...mis.filter((bar) => bar.tradeDate === date && bar.session === session));
        } catch {
          /* Try the public 1-minute history next. */
        }
      }
      if (!recovered.length) {
        cnyesCache ??= await cnyesMinutes(month).catch(() => []);
        recovered.push(...sessionMinutes(cnyesCache, "night", date), ...sessionMinutes(cnyesCache, "day", date));
      }
      if (!recovered.length) {
        if (days[date]) {
          notes.push(`${date} 沿用上一份存檔`);
          continue;
        }
        throw new Error(`${date} 沒有可用的 K 棒來源`);
      }
      minutes = recovered;
      notes.push(`${date} 改用 1 分 K`);
    }
    const built = closedDayBars(minutes, month, date, nowSec);
    const previous = days[date];
    days[date] = {
      month,
      day5: built.day5.length ? built.day5 : previous?.day5 ?? [],
      day60: built.day60.length ? built.day60 : previous?.day60 ?? [],
      night5: built.night5.length ? built.night5 : previous?.night5 ?? [],
      night60: built.night60.length ? built.night60 : previous?.night60 ?? [],
    };
    const haveDaily = (session: SessionKind) => dailyRows.some((row) => row.date === date && row.month === month && row.session === session);
    for (const row of dailyFromBars(days[date], date)) {
      if (!haveDaily(row.session)) dailyRows = mergeDaily(dailyRows, [row]);
    }
  }

  const trimmed = trimSnapshotDays(days, SNAPSHOT_INTRADAY_DAYS);
  const savedThrough = latestCoveredDate(trimmed, dailyRows);
  const snapshot: BarSnapshot = {
    savedThrough,
    dailyFrom: prior.dailyFrom,
    dailyRows,
    days: trimmed,
  };
  const issues = validateSnapshot(snapshot, prior, now);
  if (issues.length) {
    const detail = issues.slice(0, 8).map((issue) => issue.message).join("；");
    throw new Error(`存檔驗證失敗：${detail}`);
  }
  const changed = JSON.stringify(snapshot) !== JSON.stringify(prior);
  return { snapshot, changed, notes };
}
