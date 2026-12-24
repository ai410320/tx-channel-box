import { unzipSync } from "fflate";
import { aggregate } from "../bars";
import { addDays, monthCode, taipeiParts, taipeiUnix } from "../time";
import type {
  Bar,
  GapInfo,
  MarketPayload,
  MinuteBar,
  NightSummary,
  SessionKind,
  Timeframe,
} from "../types";

const UA = "Mozilla/5.0 (compatible; TXChannelBox/1.0; research)";
const TICK_LIST = "https://www.taifex.com.tw/cht/3/dlFutPrevious30DaysSalesData";
const TICK_ZIP = "https://www.taifex.com.tw/file/taifex/Dailydownload/DailydownloadCSV/Daily_";
const DAILY_CSV = "https://www.taifex.com.tw/cht/3/futDataDown";
const MIS_QUOTE = "https://mis.taifex.com.tw/futures/api/getQuoteList";
const MIS_CHART = "https://mis.taifex.com.tw/futures/api/getChartData1M";

interface DailyRow {
  date: string;
  month: string;
  session: SessionKind;
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
}

interface CacheState {
  daily?: { at: number; rows: DailyRow[] };
  tickDates?: { at: number; dates: string[] };
  minutes: Map<string, MinuteBar[]>;
  live?: { at: number; day: MinuteBar[]; night: MinuteBar[]; contract: string; dayQuote: QuoteSnap | null; nightQuote: QuoteSnap | null };
  inflight?: Promise<void>;
}

interface QuoteSnap {
  contractMonth: string;
  symbol: string;
  date: string;
  time: string;
  open: number;
  high: number;
  low: number;
  last: number;
  volume: number;
}

const g = globalThis as typeof globalThis & { __txCache?: CacheState };
function cache(): CacheState {
  if (!g.__txCache) g.__txCache = { minutes: new Map() };
  return g.__txCache;
}

async function fetchText(url: string, init?: RequestInit): Promise<Response> {
  const res = await fetch(url, {
    ...init,
    headers: { "User-Agent": UA, ...(init?.headers ?? {}) },
    cache: "no-store",
  });
  if (!res.ok) throw new Error(`下載失敗 ${res.status} ${url}`);
  return res;
}

function decodeBig5(buf: ArrayBuffer | Uint8Array): string {
  return new TextDecoder("big5").decode(buf);
}

function ymdSlash(ymd: string): string {
  return ymd.replaceAll("-", "/");
}

function parseDailyCsv(text: string): DailyRow[] {
  const lines = text.split(/\r?\n/).filter(Boolean);
  const out: DailyRow[] = [];
  for (let i = 1; i < lines.length; i++) {
    const cols = lines[i].split(",").map((c) => c.trim());
    if (cols.length < 18) continue;
    if (cols[1] !== "TX") continue;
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

async function loadDailyRows(): Promise<DailyRow[]> {
  const c = cache();
  if (c.daily && Date.now() - c.daily.at < 10 * 60 * 1000) return c.daily.rows;
  const end = taipeiParts().ymd;
  const start = addDays(end, -200);
  const rows: DailyRow[] = [];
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
    const res = await fetchText(DAILY_CSV, {
      method: "POST",
      headers: {
        "Content-Type": "application/x-www-form-urlencoded",
        Referer: "https://www.taifex.com.tw/cht/3/futDailyMarketView",
      },
      body,
    });
    const buf = new Uint8Array(await res.arrayBuffer());
    const text = decodeBig5(buf);
    if (!text.startsWith("交易日期")) throw new Error("期交所每日行情沒有回傳 CSV");
    rows.push(...parseDailyCsv(text));
    cursor = addDays(chunkEnd, 1);
  }
  c.daily = { at: Date.now(), rows };
  return rows;
}

function pickContracts(rows: DailyRow[]): { byDate: Record<string, string>; rolls: string[] } {
  const dates = [...new Set(rows.map((r) => r.date))].sort();
  const byDate: Record<string, string> = {};
  for (const date of dates) {
    const dayRows = rows.filter((r) => r.date === date && r.session === "day");
    const pool = dayRows.length ? dayRows : rows.filter((r) => r.date === date);
    pool.sort((a, b) => b.volume - a.volume);
    if (pool[0]) byDate[date] = pool[0].month;
  }
  const rolls: string[] = [];
  let prev = "";
  for (const date of dates) {
    const month = byDate[date];
    if (prev && month && month !== prev) rolls.push(date);
    if (month) prev = month;
  }
  return { byDate, rolls };
}

async function listTickDates(): Promise<string[]> {
  const c = cache();
  if (c.tickDates && Date.now() - c.tickDates.at < 30 * 60 * 1000) return c.tickDates.dates;
  const res = await fetchText(TICK_LIST);
  const html = await res.text();
  const dates = [...html.matchAll(/Daily_(\d{4})_(\d{2})_(\d{2})\.zip/g)].map(
    (m) => `${m[1]}-${m[2]}-${m[3]}`,
  );
  const uniq = [...new Set(dates)].sort();
  if (!uniq.length) {
    // The listing page links by date text even when the zip name is not in the HTML.
    const loose = [...html.matchAll(/20\d{2}\/\d{2}\/\d{2}/g)].map((m) => m[0].replaceAll("/", "-"));
    c.tickDates = { at: Date.now(), dates: [...new Set(loose)].sort() };
    return c.tickDates.dates;
  }
  c.tickDates = { at: Date.now(), dates: uniq };
  return uniq;
}

function sessionOfClock(hhmmss: string): SessionKind | null {
  const n = Number(hhmmss.padStart(6, "0").slice(0, 4));
  if (n >= 845 && n <= 1345) return "day";
  if (n >= 1500 || n <= 500) return "night";
  return null;
}

function parseTickCsv(text: string, tradeDate: string, month: string): MinuteBar[] {
  const lines = text.split(/\r?\n/);
  type Acc = { o: number; h: number; l: number; c: number; v: number; cal: string; sess: SessionKind; hhmm: string };
  const buckets = new Map<string, Acc>();
  for (let i = 1; i < lines.length; i++) {
    const line = lines[i];
    if (!line) continue;
    const cols = line.split(",");
    if (cols.length < 6) continue;
    if (cols[1].trim() !== "TX") continue;
    if (cols[2].trim() !== month) continue;
    const calRaw = cols[0].trim();
    if (calRaw.length !== 8) continue;
    const cal = `${calRaw.slice(0, 4)}-${calRaw.slice(4, 6)}-${calRaw.slice(6, 8)}`;
    const clock = cols[3].trim().padStart(6, "0");
    const sess = sessionOfClock(clock);
    if (!sess) continue;
    const price = Number(cols[4]);
    const qty = Number(cols[5]) / 2;
    if (!Number.isFinite(price) || price <= 0) continue;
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

async function loadTickMinutes(tradeDate: string, month: string): Promise<MinuteBar[]> {
  const c = cache();
  const key = `${tradeDate}|${month}`;
  const hit = c.minutes.get(key);
  if (hit) return hit;
  const stamp = tradeDate.replaceAll("-", "_");
  const res = await fetch(`${TICK_ZIP}${stamp}.zip`, { headers: { "User-Agent": UA }, cache: "no-store" });
  if (!res.ok) throw new Error(`逐筆檔不存在 ${tradeDate}`);
  const zip = new Uint8Array(await res.arrayBuffer());
  const files = unzipSync(zip);
  const name = Object.keys(files)[0];
  if (!name) throw new Error(`逐筆檔是空的 ${tradeDate}`);
  const text = decodeBig5(files[name]);
  const bars = parseTickCsv(text, tradeDate, month);
  c.minutes.set(key, bars);
  return bars;
}

async function mapPool<T, R>(items: T[], limit: number, fn: (item: T) => Promise<R>): Promise<R[]> {
  const out: R[] = new Array(items.length);
  let next = 0;
  async function worker() {
    while (next < items.length) {
      const i = next++;
      out[i] = await fn(items[i]);
    }
  }
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, () => worker()));
  return out;
}

function num(v: unknown): number {
  const n = Number(v);
  return Number.isFinite(n) ? n : 0;
}

async function misQuote(marketType: "0" | "1"): Promise<QuoteSnap | null> {
  const res = await fetchText(MIS_QUOTE, {
    method: "POST",
    headers: { "Content-Type": "application/json", Referer: "https://mis.taifex.com.tw/futures/" },
    body: JSON.stringify({
      MarketType: marketType,
      SymbolType: "F",
      KindID: "1",
      CID: "TXF",
      ExpireMonth: "",
      RowSize: "全部",
      PageNo: "",
      SortColumn: "",
      AscDesc: "A",
    }),
  });
  const json = (await res.json()) as { RtData?: { QuoteList?: Record<string, string>[] } };
  const rows = (json.RtData?.QuoteList ?? []).filter((r) => /^TXF/.test(r.SymbolID || "") && r.SymbolID !== "TXF-S" && r.SymbolID !== "TXF-P");
  rows.sort((a, b) => num(b.CTotalVolume) - num(a.CTotalVolume));
  const top = rows[0];
  if (!top || !top.SymbolID) return null;
  const symbol = top.SymbolID;
  const month = symbolToMonth(symbol);
  return {
    contractMonth: month,
    symbol,
    date: top.CDate || "",
    time: top.CTime || "",
    open: num(top.COpenPrice),
    high: num(top.CHighPrice),
    low: num(top.CLowPrice),
    last: num(top.CLastPrice),
    volume: num(top.CTotalVolume),
  };
}

function symbolToMonth(symbol: string): string {
  // TXFA7-F => January, year digit 7. Resolve against the current Taipei year.
  const m = symbol.match(/^TXF([A-L])(\d)-/);
  if (!m) return "";
  // MIS symbols use A=Jan … L=Dec, for example TXFA7 = 2027/01.
  const codes = "ABCDEFGHIJKL";
  const month = codes.indexOf(m[1]) + 1;
  const digit = Number(m[2]);
  const nowYear = Number(taipeiParts().ymd.slice(0, 4));
  let year = Math.floor(nowYear / 10) * 10 + digit;
  if (year < nowYear - 1) year += 10;
  if (year > nowYear + 2) year -= 10;
  return `${year}${String(month).padStart(2, "0")}`;
}

async function misMinutes(symbol: string, session: SessionKind, tradeDate: string, contract: string): Promise<MinuteBar[]> {
  const res = await fetchText(MIS_CHART, {
    method: "POST",
    headers: { "Content-Type": "application/json", Referer: "https://mis.taifex.com.tw/futures/" },
    body: JSON.stringify({ SymbolID: symbol }),
  });
  const json = (await res.json()) as {
    RtCode?: string;
    RtData?: { Ticks?: string[][]; Quote?: { CDate?: string } };
  };
  const ticks = json.RtData?.Ticks ?? [];
  const endDate = json.RtData?.Quote?.CDate
    ? `${json.RtData.Quote.CDate.slice(0, 4)}-${json.RtData.Quote.CDate.slice(4, 6)}-${json.RtData.Quote.CDate.slice(6, 8)}`
    : tradeDate;
  const out: MinuteBar[] = [];
  for (const tick of ticks) {
    const endClock = String(tick[0] ?? "").padStart(6, "0");
    // MIS stamps each 1-minute bar with its ending minute.
    const endMin = Number(endClock.slice(0, 2)) * 60 + Number(endClock.slice(2, 4));
    const startMin = (endMin + 24 * 60 - 1) % (24 * 60);
    const hh = String(Math.floor(startMin / 60)).padStart(2, "0");
    const mm = String(startMin % 60).padStart(2, "0");
    let cal = endDate;
    if (session === "night") {
      // Night bars ending at or before 05:00 belong to the morning date; earlier evening bars are the previous calendar day.
      const endHm = Number(endClock.slice(0, 4));
      cal = endHm <= 500 ? endDate : addDays(endDate, -1);
      if (endHm >= 1500) cal = endDate === tradeDate ? addDays(tradeDate, -1) : endDate;
      // If the night session is the one attributed to tradeDate, it opened the previous trading evening.
      // Using endDate from the quote is safer: after midnight quote date is the morning date.
    }
    if (session === "day") cal = endDate;
    const open = num(tick[1]);
    const high = num(tick[2]);
    const low = num(tick[3]);
    const close = num(tick[4]);
    if (!(open > 0 && high > 0 && low > 0 && close > 0)) continue;
    out.push({
      time: taipeiUnix(cal, `${hh}${mm}00`),
      calendarDate: cal,
      tradeDate,
      session,
      contract,
      open,
      high,
      low,
      close,
      volume: num(tick[5]),
    });
  }
  out.sort((a, b) => a.time - b.time);
  return out;
}

function nightCalendar(endDate: string, startClockHHMM: string): string {
  const hm = Number(startClockHHMM);
  return hm >= 1500 ? addDays(endDate, -1) : endDate;
}

async function loadLive(tradeDateGuess: string): Promise<NonNullable<CacheState["live"]>> {
  const c = cache();
  if (c.live && Date.now() - c.live.at < 12_000) return c.live;
  const [dayQ, nightQ] = await Promise.all([misQuote("0"), misQuote("1")]);
  const contract = dayQ?.contractMonth || nightQ?.contractMonth || "";
  const daySymbol = dayQ?.symbol || (contract ? `${monthCode(contract)}-F` : "");
  const nightSymbol = nightQ?.symbol || (contract ? `${monthCode(contract)}-M` : "");
  const dayDate = dayQ?.date
    ? `${dayQ.date.slice(0, 4)}-${dayQ.date.slice(4, 6)}-${dayQ.date.slice(6, 8)}`
    : tradeDateGuess;
  const nightEnd = nightQ?.date
    ? `${nightQ.date.slice(0, 4)}-${nightQ.date.slice(4, 6)}-${nightQ.date.slice(6, 8)}`
    : tradeDateGuess;
  const [day, nightRaw] = await Promise.all([
    daySymbol ? misMinutes(daySymbol, "day", dayDate, contract) : Promise.resolve([]),
    nightSymbol ? misMinutes(nightSymbol, "night", nightEnd, contract) : Promise.resolve([]),
  ]);
  const night = nightRaw.map((bar) => {
    const clock = new Intl.DateTimeFormat("en-GB", {
      timeZone: "Asia/Taipei",
      hour: "2-digit",
      minute: "2-digit",
      hourCycle: "h23",
    }).format(new Date(bar.time * 1000)).replace(":", "");
    const cal = nightCalendar(nightEnd, clock);
    return { ...bar, calendarDate: cal, time: taipeiUnix(cal, `${clock}00`), tradeDate: nightEnd };
  });
  c.live = { at: Date.now(), day, night, contract, dayQuote: dayQ, nightQuote: nightQ };
  return c.live;
}

function dailyBarsFromRows(rows: DailyRow[], byDate: Record<string, string>, session: SessionKind): Bar[] {
  const out: Bar[] = [];
  for (const date of Object.keys(byDate).sort()) {
    const month = byDate[date];
    const row = rows.find((r) => r.date === date && r.month === month && r.session === session);
    if (!row) continue;
    const stamp = session === "day" ? "084500" : "150000";
    const ymd = session === "day" ? date : addDays(date, -1);
    out.push({
      time: taipeiUnix(ymd, stamp),
      tradeDate: date,
      session,
      contract: month,
      open: row.open,
      high: row.high,
      low: row.low,
      close: row.close,
      volume: row.volume,
    });
  }
  return out;
}

function summarizeNight(nightBars: Bar[], dayBars: Bar[]): NightSummary | null {
  if (!nightBars.length) return null;
  const lastDate = nightBars[nightBars.length - 1].tradeDate;
  const slice = nightBars.filter((b) => b.tradeDate === lastDate);
  if (!slice.length) return null;
  const open = slice[0].open;
  const close = slice[slice.length - 1].close;
  const high = Math.max(...slice.map((b) => b.high));
  const low = Math.min(...slice.map((b) => b.low));
  const volume = slice.reduce((s, b) => s + b.volume, 0);
  const priorDays = dayBars.filter((b) => b.tradeDate < lastDate);
  const support = priorDays.length ? Math.min(...priorDays.slice(-5).map((b) => b.low)) : null;
  const retested = support != null && low <= support + 15 && close >= support;
  let note = "夜盤高低收只作日盤參考，不拿來當日盤軌道錨點。";
  if (support != null) {
    note = retested
      ? `夜盤低點 ${low} 曾回到前段日盤支撐 ${support} 附近，收在 ${close}。`
      : `夜盤低點 ${low}，前段日盤近端低點約 ${support}，收在 ${close}。`;
  }
  return {
    tradeDate: lastDate,
    contract: slice[0].contract,
    open,
    high,
    low,
    close,
    volume,
    retestedSupport: retested,
    supportPrice: support,
    note,
  };
}

function gapInfo(dayBars: Bar[], night: NightSummary | null): GapInfo | null {
  if (dayBars.length < 2) return null;
  const today = dayBars[dayBars.length - 1];
  const prev = [...dayBars].reverse().find((b) => b.tradeDate < today.tradeDate);
  if (!prev) return null;
  const nightClose = night && night.tradeDate === today.tradeDate ? night.close : night?.close ?? null;
  return {
    tradeDate: today.tradeDate,
    dayOpen: today.open,
    prevDayClose: prev.close,
    gap: today.open - prev.close,
    nightClose,
    gapVsNight: nightClose == null ? null : today.open - nightClose,
  };
}

export async function loadMarket(session: SessionKind, timeframe: Timeframe): Promise<MarketPayload> {
  const warnings: string[] = [];
  const dailyRows = await loadDailyRows();
  const picked = pickContracts(dailyRows);
  const tickDates = await listTickDates();
  const live = await loadLive(taipeiParts().ymd).catch((err: unknown) => {
    warnings.push(`盤中行情暫時讀不到：${err instanceof Error ? err.message : "未知錯誤"}`);
    return null;
  });

  if (live?.contract && !picked.byDate[live.dayQuote?.date ? `${live.dayQuote.date.slice(0, 4)}-${live.dayQuote.date.slice(4, 6)}-${live.dayQuote.date.slice(6, 8)}` : ""]) {
    const liveDate = live.dayQuote?.date
      ? `${live.dayQuote.date.slice(0, 4)}-${live.dayQuote.date.slice(4, 6)}-${live.dayQuote.date.slice(6, 8)}`
      : taipeiParts().ymd;
    if (live.contract) picked.byDate[liveDate] = live.contract;
  }

  const recent = tickDates.slice(-20);
  // One trading day at a time: each tick file expands to tens of MB, and a small host cannot hold several at once.
  const minuteChunks = await mapPool(recent, 1, async (date) => {
    const month = picked.byDate[date];
    if (!month) return [] as MinuteBar[];
    try {
      return await loadTickMinutes(date, month);
    } catch (err) {
      warnings.push(`${date} 逐筆資料讀取失敗`);
      return [] as MinuteBar[];
    }
  });
  let minutes = minuteChunks.flat();

  const haveDates = new Set(minutes.map((m) => `${m.tradeDate}|${m.session}`));
  let liveUsed = false;
  if (live) {
    const dayDate = live.day[0]?.tradeDate;
    const nightDate = live.night[0]?.tradeDate;
    if (dayDate && live.day.length && !haveDates.has(`${dayDate}|day`)) {
      minutes = minutes.concat(live.day);
      if (session === "day") liveUsed = true;
    }
    if (nightDate && live.night.length && !haveDates.has(`${nightDate}|night`)) {
      minutes = minutes.concat(live.night);
      if (session === "night") liveUsed = true;
    }
    // Refresh the latest session even when a partial file is absent: replace same trade date if live is newer and file missing.
  }

  const dayDaily = dailyBarsFromRows(dailyRows, picked.byDate, "day");
  const nightDaily = dailyBarsFromRows(dailyRows, picked.byDate, "night");

  // If today's day session is live and not yet in the daily CSV, append a daily bar from MIS minutes.
  if (live?.day.length) {
    const d = live.day[0].tradeDate;
    if (!dayDaily.some((b) => b.tradeDate === d)) {
      dayDaily.push({
        time: taipeiUnix(d, "084500"),
        tradeDate: d,
        session: "day",
        contract: live.day[0].contract,
        open: live.day[0].open,
        high: Math.max(...live.day.map((b) => b.high)),
        low: Math.min(...live.day.map((b) => b.low)),
        close: live.day[live.day.length - 1].close,
        volume: live.day.reduce((s, b) => s + b.volume, 0),
      });
    }
  }
  if (live?.night.length) {
    const d = live.night[0].tradeDate;
    if (!nightDaily.some((b) => b.tradeDate === d)) {
      nightDaily.push({
        time: live.night[0].time,
        tradeDate: d,
        session: "night",
        contract: live.night[0].contract,
        open: live.night[0].open,
        high: Math.max(...live.night.map((b) => b.high)),
        low: Math.min(...live.night.map((b) => b.low)),
        close: live.night[live.night.length - 1].close,
        volume: live.night.reduce((s, b) => s + b.volume, 0),
      });
    }
  }

  const sessionMinutes = minutes.filter((m) => m.session === session);
  let bars: Bar[];
  if (timeframe === "1d") {
    bars = session === "day" ? dayDaily : nightDaily;
  } else {
    bars = aggregate(sessionMinutes, timeframe, session);
  }

  const night = summarizeNight(nightDaily, dayDaily);
  const gap = gapInfo(dayDaily, night);
  const contract = bars.at(-1)?.contract || live?.contract || "";

  return {
    session,
    timeframe,
    bars,
    contract,
    contractsByDate: picked.byDate,
    rollDates: picked.rolls,
    night,
    gap,
    source: "臺灣期貨交易所：每日行情 CSV、前 30 個交易日逐筆成交；盤中與尚未入檔的時段用行情資訊網 1 分 K",
    live: liveUsed,
    liveNote: liveUsed
      ? "目前這一時段的逐筆檔還沒公布，K 棒來自期交所行情資訊網的 1 分 K，收盤後會改回逐筆成交。"
      : "歷史 K 棒由期交所逐筆成交合成；日 K 用每日行情。",
    updatedAt: new Date().toISOString(),
    warnings,
  };
}
