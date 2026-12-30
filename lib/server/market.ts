import { setDefaultResultOrder } from "dns";
import { createReadStream, createWriteStream } from "fs";
import { mkdir, readFile, unlink, writeFile } from "fs/promises";
import { tmpdir } from "os";
import { join } from "path";
import { Readable } from "stream";
import { pipeline } from "stream/promises";
import { Unzip, UnzipInflate } from "fflate";
import { foldSessionCloseBars, formatBarLabel } from "../barTime";
import { aggregate, fullDailyBars, mergeChronological } from "../bars";
import { fallbackNotice } from "../fallback";
import { barsBehindCompletedSession, behindSnapshotWarning, completedSessionLabel } from "../sessionFreshness";
import { minutesFromChartHistory, sessionMinutes, withRecentTradeDates } from "../liveMinutes";
import { addDays, isTradingDay, monthCode, nightBarCalendarDate, nightEveningDate, nightTradeDate, previousTradingDay, taipeiParts, taipeiUnix } from "../time";
import { sessionRangeFromDaily } from "../sessionRange";
import { loadSnapshot } from "./snapshot";
import type {
  Bar,
  GapInfo,
  MarketPayload,
  MarketSession,
  MinuteBar,
  NightSummary,
  SessionKind,
  Timeframe,
} from "../types";

const UA = "Mozilla/5.0 (compatible; TXChannelBox/1.0; research)";
const MIS_UA =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";
const MIS_HOME = "https://mis.taifex.com.tw/futures/";
const MIS_DETAIL = "https://mis.taifex.com.tw/futures/api/getQuoteDetail";
setDefaultResultOrder("ipv4first");
const TICK_LIST = "https://www.taifex.com.tw/cht/3/dlFutPrevious30DaysSalesData";
const TICK_ZIP = "https://www.taifex.com.tw/file/taifex/Dailydownload/DailydownloadCSV/Daily_";
const DAILY_CSV = "https://www.taifex.com.tw/cht/3/futDataDown";
const MIS_QUOTE = "https://mis.taifex.com.tw/futures/api/getQuoteList";
const MIS_CHART = "https://mis.taifex.com.tw/futures/api/getChartData1M";
const MIS_INFO = "https://mis.taifex.com.tw/futures/rt/info";
const OPENAPI_DAILY = "https://openapi.taifex.com.tw/v1/DailyMarketReportFut";
const CHART_HISTORY = "https://ws.api.cnyes.com/ws/api/v1/charting/history";
const FETCH_TIMEOUT_MS = 6_000;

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

interface DayBars {
  month: string;
  day5: Bar[];
  day60: Bar[];
  night5: Bar[];
  night60: Bar[];
}

interface Dataset {
  at: number;
  byDate: Record<string, string>;
  rolls: string[];
  dayDaily: Bar[];
  nightDaily: Bar[];
  day5: Bar[];
  day60: Bar[];
  night5: Bar[];
  night60: Bar[];
  liveDay: MinuteBar[];
  liveNight: MinuteBar[];
  liveContract: string;
  warnings: string[];
  fallback: boolean;
  savedThrough: string;
}

interface CacheState {
  daily?: { at: number; rows: DailyRow[] };
  tickDates?: { at: number; dates: string[] };
  days: Map<string, DayBars>;
  dayLoadedAt: Map<string, number>;
  live?: { at: number; day: MinuteBar[]; night: MinuteBar[]; contract: string; dayQuote: QuoteSnap | null; nightQuote: QuoteSnap | null };
  misCookie?: { at: number; value: string };
  misChain: Promise<void>;
  dataset?: Dataset;
  lastGood?: Dataset;
  snapshotBuilt?: Dataset;
  inflight?: Promise<Dataset>;
  payloads?: Map<string, MarketPayload>;
  payloadAt?: number;
  dailyFallback?: boolean;
  dailySavedThrough?: string;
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
  if (!g.__txCache) g.__txCache = { days: new Map(), dayLoadedAt: new Map(), misChain: Promise.resolve() };
  const c = g.__txCache;
  if (!c.days) c.days = new Map();
  if (!c.dayLoadedAt) c.dayLoadedAt = new Map();
  if (!c.misChain) c.misChain = Promise.resolve();
  return c;
}

function withTimeout<T>(work: Promise<T>, ms: number, label: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<T>((_, reject) => {
    timer = setTimeout(() => reject(new Error(`逾時 ${label}`)), ms);
  });
  return Promise.race([work, timeout]).finally(() => {
    if (timer) clearTimeout(timer);
  });
}

async function fetchText(url: string, init?: RequestInit): Promise<Response> {
  const res = await fetch(url, {
    ...init,
    headers: { "User-Agent": UA, ...(init?.headers ?? {}) },
    cache: "no-store",
    signal: init?.signal ?? AbortSignal.timeout(FETCH_TIMEOUT_MS),
  });
  if (!res.ok) throw new Error(`下載失敗 ${res.status} ${url}`);
  return res;
}

async function readBuffer(res: Response, label: string): Promise<ArrayBuffer> {
  return withTimeout(res.arrayBuffer(), FETCH_TIMEOUT_MS, label);
}

async function readText(res: Response, label: string): Promise<string> {
  return withTimeout(res.text(), FETCH_TIMEOUT_MS, label);
}

async function readJson(res: Response, label: string): Promise<unknown> {
  return withTimeout(res.json(), FETCH_TIMEOUT_MS, label);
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

const DAILY_HISTORY_START = "2024-01-01";

async function fetchDailyChunk(start: string, end: string): Promise<DailyRow[]> {
  const body = new URLSearchParams({
    down_type: "1",
    commodity_id: "TX",
    commodity_id2: "",
    queryStartDate: ymdSlash(start),
    queryEndDate: ymdSlash(end),
  });
  const res = await fetchText(DAILY_CSV, {
    method: "POST",
    headers: {
      "Content-Type": "application/x-www-form-urlencoded",
      Referer: "https://www.taifex.com.tw/cht/3/futDailyMarketView",
    },
    body,
  });
  const buf = new Uint8Array(await readBuffer(res, DAILY_CSV));
  const text = decodeBig5(buf);
  if (!text.startsWith("交易日期")) throw new Error("期交所每日行情沒有回傳 CSV");
  return parseDailyCsv(text);
}

function mergeDailyRows(base: DailyRow[], extra: DailyRow[]): DailyRow[] {
  const map = new Map<string, DailyRow>();
  for (const row of base) map.set(`${row.date}|${row.month}|${row.session}`, row);
  for (const row of extra) map.set(`${row.date}|${row.month}|${row.session}`, row);
  return [...map.values()];
}

function lastDailyDate(rows: DailyRow[]): string {
  return rows.reduce((latest, row) => (row.date > latest ? row.date : latest), "");
}

async function downloadDailyCsv(end: string): Promise<DailyRow[]> {
  const start = end < DAILY_HISTORY_START ? addDays(end, -200) : DAILY_HISTORY_START;
  const chunks: Array<{ start: string; end: string }> = [];
  let cursor = start;
  while (cursor <= end) {
    const chunkEnd = addDays(cursor, 27) < end ? addDays(cursor, 27) : end;
    chunks.push({ start: cursor, end: chunkEnd });
    cursor = addDays(chunkEnd, 1);
  }
  const rows: DailyRow[] = [];
  for (let i = 0; i < chunks.length; i += 2) {
    const batch = chunks.slice(i, i + 2);
    const parts = await Promise.all(batch.map((chunk) => fetchDailyChunk(chunk.start, chunk.end)));
    for (const part of parts) rows.push(...part);
    await yieldLoop();
  }
  if (rows.length < 100) throw new Error("期交所每日行情沒有回傳足夠的資料");
  return rows;
}

async function fetchOpenApiDaily(): Promise<DailyRow[]> {
  const res = await fetchText(OPENAPI_DAILY, { headers: { Accept: "application/json" } });
  const data = (await readJson(res, OPENAPI_DAILY)) as Array<Record<string, string>>;
  if (!Array.isArray(data)) throw new Error("期交所 OpenAPI 沒有回傳每日行情");
  const out: DailyRow[] = [];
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

async function loadDailyRows(): Promise<{ rows: DailyRow[]; fallback: boolean; savedThrough: string }> {
  const c = cache();
  if (c.daily && Date.now() - c.daily.at < 10 * 60 * 1000) {
    return { rows: c.daily.rows, fallback: !!c.dailyFallback, savedThrough: c.dailySavedThrough || lastDailyDate(c.daily.rows) };
  }
  const end = taipeiParts().ymd;
  const disk = join(CACHE_DIR, "daily-rows.json");
  let diskRows: DailyRow[] | null = null;
  let diskSavedOn = "";
  try {
    const cached = JSON.parse(await readFile(disk, "utf8")) as { savedOn: string; rows: DailyRow[] };
    if (cached.rows.length > 100) {
      diskRows = cached.rows;
      diskSavedOn = cached.savedOn;
    }
    if (cached.savedOn === end && cached.rows.length > 100) {
      c.daily = { at: Date.now(), rows: cached.rows };
      c.dailyFallback = false;
      c.dailySavedThrough = lastDailyDate(cached.rows);
      return { rows: cached.rows, fallback: false, savedThrough: c.dailySavedThrough };
    }
  } catch {
    /* first load, or the cache file is missing */
  }
  const snapshot = loadSnapshot();
  const savedRows = diskRows ?? snapshot?.dailyRows ?? [];
  if (savedRows.length > 100) {
    const savedThrough = snapshot?.savedThrough || diskSavedOn || lastDailyDate(savedRows);
    c.daily = { at: Date.now(), rows: savedRows };
    c.dailyFallback = true;
    c.dailySavedThrough = savedThrough;
    scheduleDailyRefresh(end);
    return { rows: savedRows, fallback: true, savedThrough };
  }
  const rows = await downloadDailyCsv(end);
  c.daily = { at: Date.now(), rows };
  c.dailyFallback = false;
  c.dailySavedThrough = lastDailyDate(rows);
  await mkdir(CACHE_DIR, { recursive: true });
  await writeFile(disk, JSON.stringify({ savedOn: end, rows }));
  return { rows, fallback: false, savedThrough: c.dailySavedThrough };
}

let dailyRefresh: Promise<void> | null = null;

function scheduleDailyRefresh(end: string): void {
  if (dailyRefresh) return;
  dailyRefresh = refreshDailyRows(end).finally(() => {
    dailyRefresh = null;
  });
}

async function refreshDailyRows(end: string): Promise<void> {
  const c = cache();
  try {
    const rows = await downloadDailyCsv(end);
    c.daily = { at: Date.now(), rows };
    c.dailyFallback = false;
    c.dailySavedThrough = lastDailyDate(rows);
    await mkdir(CACHE_DIR, { recursive: true });
    await writeFile(join(CACHE_DIR, "daily-rows.json"), JSON.stringify({ savedOn: end, rows }));
    return;
  } catch {
    /* Saved rows already stand. Try the OpenAPI daily report next. */
  }
  try {
    const open = await fetchOpenApiDaily();
    if (!open.length || !c.daily) return;
    const rows = mergeDailyRows(c.daily.rows, open);
    c.daily = { at: Date.now(), rows };
    c.dailySavedThrough = lastDailyDate(rows);
  } catch {
    /* Keep the saved daily rows. */
  }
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
  const html = await readText(res, TICK_LIST);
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

const CACHE_DIR = join(tmpdir(), "tx-channel-box-bars-v1");
const HISTORY_DAYS = 20;
const DATASET_TTL_MS = 12_000;

type Acc = { o: number; h: number; l: number; c: number; v: number; cal: string; sess: SessionKind; hhmm: string };

function yieldLoop(): Promise<void> {
  return new Promise((resolve) => setImmediate(resolve));
}

async function removeQuiet(path: string): Promise<void> {
  await unlink(path).catch(() => undefined);
}

function ingestTickLine(line: string, month: string, buckets: Map<string, Acc>): void {
  const cols = line.split(",");
  if (cols.length < 6 || cols[1].trim() !== "TX" || cols[2].trim() !== month) return;
  const calRaw = cols[0].trim();
  const clock = cols[3].trim().padStart(6, "0");
  const sess = sessionOfClock(clock);
  const price = Number(cols[4]);
  const qty = Number(cols[5]) / 2;
  if (calRaw.length !== 8 || !sess || !Number.isFinite(price) || price <= 0) return;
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

function minutesFromBuckets(buckets: Map<string, Acc>, tradeDate: string, month: string): MinuteBar[] {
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

async function parseTickFile(path: string, tradeDate: string, month: string): Promise<MinuteBar[]> {
  const decoder = new TextDecoder("big5");
  const buckets = new Map<string, Acc>();
  let pending = Buffer.alloc(0);
  let lineNo = 0;
  let sinceYield = 0;
  const stream = createReadStream(path, { highWaterMark: 64 * 1024 });
  const takeLine = (buf: Buffer, start: number, end: number) => {
    if (lineNo > 0 && end > start) ingestTickLine(decoder.decode(buf.subarray(start, end)), month, buckets);
    lineNo += 1;
  };
  for await (const chunk of stream) {
    const piece = chunk as Buffer;
    const buf = pending.length ? Buffer.concat([pending, piece]) : piece;
    let start = 0;
    for (let i = 0; i < buf.length; i++) {
      if (buf[i] !== 10) continue;
      let end = i;
      if (end > start && buf[end - 1] === 13) end -= 1;
      takeLine(buf, start, end);
      start = i + 1;
      sinceYield += 1;
      if (sinceYield >= 1500) {
        sinceYield = 0;
        await yieldLoop();
      }
    }
    pending = start < buf.length ? Buffer.from(buf.subarray(start)) : Buffer.alloc(0);
  }
  if (pending.length) takeLine(pending, 0, pending.length);
  return minutesFromBuckets(buckets, tradeDate, month);
}

async function downloadZip(tradeDate: string, dest: string): Promise<void> {
  const stamp = tradeDate.replaceAll("-", "_");
  const signal = AbortSignal.timeout(FETCH_TIMEOUT_MS);
  const res = await fetch(`${TICK_ZIP}${stamp}.zip`, { headers: { "User-Agent": UA }, cache: "no-store", signal });
  if (!res.ok || !res.body) throw new Error(`逐筆檔不存在 ${tradeDate}`);
  await withTimeout(
    pipeline(Readable.fromWeb(res.body as import("stream/web").ReadableStream), createWriteStream(dest), { signal }),
    FETCH_TIMEOUT_MS,
    tradeDate,
  );
}

async function unzipFirstCsv(zipPath: string, csvPath: string): Promise<void> {
  await new Promise<void>((resolve, reject) => {
    let settled = false;
    const fail = (err: unknown) => {
      if (settled) return;
      settled = true;
      reject(err instanceof Error ? err : new Error(String(err)));
    };
    const output = createWriteStream(csvPath);
    output.on("error", fail);
    output.on("finish", () => {
      if (settled) return;
      settled = true;
      resolve();
    });
    let saw = false;
    const unzip = new Unzip((file) => {
      if (saw) return;
      saw = true;
      file.ondata = (err, data, final) => {
        if (err) {
          fail(err);
          return;
        }
        if (data?.length) output.write(Buffer.from(data));
        if (final) output.end();
      };
      file.start();
    });
    unzip.register(UnzipInflate);
    const input = createReadStream(zipPath, { highWaterMark: 64 * 1024 });
    input.on("data", (chunk) => {
      try {
        const bytes = typeof chunk === "string" ? Buffer.from(chunk) : chunk;
        unzip.push(bytes, false);
      } catch (err) {
        fail(err);
      }
    });
    input.on("error", fail);
    input.on("end", () => {
      try {
        unzip.push(new Uint8Array(0), true);
        if (!saw) fail(new Error("逐筆檔是空的"));
      } catch (err) {
        fail(err);
      }
    });
  });
}

function dayCachePath(tradeDate: string, month: string): string {
  return join(CACHE_DIR, `${tradeDate}-${month}.json`);
}

function sortBars(bars: Bar[]): Bar[] {
  bars.sort((a, b) => a.time - b.time);
  return bars;
}

function daySessionStillOpen(tradeDate: string): boolean {
  const now = taipeiParts();
  if (tradeDate !== now.ymd) return false;
  // Today's zip is often night-only until the day session is published after 13:45.
  return now.hour * 100 + now.minute < 1346;
}

function incompleteToday(tradeDate: string, bars: DayBars): boolean {
  return tradeDate === taipeiParts().ymd && bars.day5.length === 0;
}

async function loadDayBars(tradeDate: string, month: string): Promise<DayBars> {
  const c = cache();
  const key = `${tradeDate}|${month}`;
  const hit = c.days.get(key);
  const loadedAt = c.dayLoadedAt.get(key) ?? 0;
  const stalePartial =
    !!hit &&
    incompleteToday(tradeDate, hit) &&
    !daySessionStillOpen(tradeDate) &&
    Date.now() - loadedAt > 5 * 60 * 1000;
  if (hit && !stalePartial) return hit;
  const cached = dayCachePath(tradeDate, month);
  if (!stalePartial) {
    try {
      const parsed = JSON.parse(await readFile(cached, "utf8")) as DayBars;
      if (
        parsed?.month === month &&
        Array.isArray(parsed.day5) &&
        Array.isArray(parsed.night5) &&
        !incompleteToday(tradeDate, parsed)
      ) {
        c.days.set(key, parsed);
        c.dayLoadedAt.set(key, Date.now());
        return parsed;
      }
    } catch {
      // Cache miss or a partial write. Rebuild from the tick file.
    }
  }

  const saved = loadSnapshot()?.days[tradeDate];
  if (!stalePartial && saved && saved.month === month && (saved.day5.length || saved.night5.length)) {
    c.days.set(key, saved);
    c.dayLoadedAt.set(key, Date.now());
    return saved;
  }
  return downloadDayBars(tradeDate, month);
}

async function downloadDayBars(tradeDate: string, month: string): Promise<DayBars> {
  const c = cache();
  const key = `${tradeDate}|${month}`;
  const cached = dayCachePath(tradeDate, month);
  await mkdir(CACHE_DIR, { recursive: true });
  const zipPath = join(CACHE_DIR, `${tradeDate}.zip`);
  const csvPath = join(CACHE_DIR, `${tradeDate}.csv`);
  try {
    await downloadZip(tradeDate, zipPath);
    await unzipFirstCsv(zipPath, csvPath);
    await removeQuiet(zipPath);
    const minutes = await parseTickFile(csvPath, tradeDate, month);
    await removeQuiet(csvPath);
    const bars: DayBars = {
      month,
      day5: aggregate(minutes, "5m", "day"),
      day60: aggregate(minutes, "60m", "day"),
      night5: aggregate(minutes, "5m", "night"),
      night60: aggregate(minutes, "60m", "night"),
    };
    if (!incompleteToday(tradeDate, bars)) await writeFile(cached, JSON.stringify(bars));
    c.days.set(key, bars);
    c.dayLoadedAt.set(key, Date.now());
    return bars;
  } catch (err) {
    const saved = loadSnapshot()?.days[tradeDate];
    if (saved && (saved.day5.length || saved.night5.length)) {
      c.days.set(key, saved);
      c.dayLoadedAt.set(key, Date.now());
      return saved;
    }
    throw err;
  } finally {
    await removeQuiet(zipPath);
    await removeQuiet(csvPath);
  }
}

function num(v: unknown): number {
  const n = Number(v);
  return Number.isFinite(n) ? n : 0;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function misHeaders(cookie: string): Record<string, string> {
  const headers: Record<string, string> = {
    "User-Agent": MIS_UA,
    Accept: "application/json, text/plain, */*",
    "Accept-Language": "zh-TW,zh;q=0.9,en;q=0.8",
    "Content-Type": "application/json",
    Origin: "https://mis.taifex.com.tw",
    Referer: MIS_HOME,
  };
  if (cookie) headers.Cookie = cookie;
  return headers;
}

async function withMisLock<T>(fn: () => Promise<T>): Promise<T> {
  const c = cache();
  let release!: () => void;
  const previous = c.misChain;
  c.misChain = new Promise<void>((resolve) => {
    release = resolve;
  });
  await previous;
  try {
    return await fn();
  } finally {
    release();
  }
}

function cookieHeader(res: Response): string {
  const cookies = typeof res.headers.getSetCookie === "function" ? res.headers.getSetCookie() : [];
  return cookies.map((item) => item.split(";")[0]).filter(Boolean).join("; ");
}

async function refreshMisCookie(): Promise<string> {
  const c = cache();
  if (c.misCookie && Date.now() - c.misCookie.at < 10 * 60 * 1000) return c.misCookie.value;
  const headers = {
    "User-Agent": MIS_UA,
    Accept: "text/html,application/xhtml+xml,application/json",
    "Accept-Language": "zh-TW,zh;q=0.9,en;q=0.8",
  };
  let last = "未知錯誤";
  for (const url of [MIS_HOME, MIS_INFO]) {
    try {
      const res = await fetch(url, {
        headers,
        cache: "no-store",
        redirect: "follow",
        signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
      });
      if (!res.ok) {
        last = `${res.status} ${url}`;
        continue;
      }
      const value = cookieHeader(res);
      c.misCookie = { at: Date.now(), value };
      return value;
    } catch (err) {
      last = err instanceof Error ? err.message : "連線失敗";
    }
  }
  throw new Error(`下載失敗 ${last}`);
}

async function misPost(url: string, body: unknown): Promise<Response> {
  return withMisLock(async () => {
    let last = "未知錯誤";
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        const cookie = await refreshMisCookie().catch(() => "");
        const res = await fetch(url, {
          method: "POST",
          headers: misHeaders(cookie),
          body: JSON.stringify(body),
          cache: "no-store",
          signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
        });
        if (res.ok) return res;
        last = String(res.status);
        const ray = res.headers.get("cf-ray");
        console.error(`MIS ${res.status} ${url}${ray ? ` cf-ray ${ray}` : ""}`);
        // 520 is Cloudflare's unknown-origin error. Retry it, and the other transient gateway codes.
        if (![403, 429, 500, 502, 503, 520, 521, 522, 523, 524].includes(res.status)) break;
      } catch (err) {
        last = err instanceof Error ? err.message : "連線失敗";
      }
      cache().misCookie = undefined;
      if (attempt < 1) await sleep(250);
    }
    throw new Error(`下載失敗 ${last} ${url}`);
  });
}

function quoteFromRow(top: Record<string, string> | undefined): QuoteSnap | null {
  if (!top || !top.SymbolID) return null;
  const symbol = top.SymbolID;
  return {
    contractMonth: symbolToMonth(symbol),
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

async function misQuote(marketType: "0" | "1"): Promise<QuoteSnap | null> {
  const res = await misPost(MIS_QUOTE, {
    MarketType: marketType,
    SymbolType: "F",
    KindID: "1",
    CID: "TXF",
    ExpireMonth: "",
    RowSize: "全部",
    PageNo: "",
    SortColumn: "",
    AscDesc: "A",
  });
  const json = (await readJson(res, MIS_QUOTE)) as { RtData?: { QuoteList?: Record<string, string>[] } };
  const rows = (json.RtData?.QuoteList ?? []).filter((r) => /^TXF/.test(r.SymbolID || "") && r.SymbolID !== "TXF-S" && r.SymbolID !== "TXF-P");
  rows.sort((a, b) => num(b.CTotalVolume) - num(a.CTotalVolume));
  return quoteFromRow(rows[0]);
}

async function misQuoteDetail(symbol: string): Promise<QuoteSnap | null> {
  const res = await misPost(MIS_DETAIL, { SymbolID: [symbol] });
  const json = (await readJson(res, MIS_DETAIL)) as { RtData?: { QuoteList?: Record<string, string>[] } };
  const row = (json.RtData?.QuoteList ?? []).find((item) => item.SymbolID === symbol) ?? json.RtData?.QuoteList?.[0];
  return quoteFromRow(row);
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
  const res = await misPost(MIS_CHART, { SymbolID: symbol });
  const json = (await readJson(res, MIS_CHART)) as {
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

async function loadChartHistory(contract: string): Promise<MinuteBar[]> {
  const now = Math.floor(Date.now() / 1000);
  const params = new URLSearchParams({
    resolution: "1",
    symbol: "TWF:TXF:FUTURES",
    from: String(now - 20 * 3600),
    to: String(now),
  });
  const res = await fetch(`${CHART_HISTORY}?${params}`, {
    headers: {
      "User-Agent": MIS_UA,
      Accept: "application/json",
      Referer: "https://www.cnyes.com/",
    },
    cache: "no-store",
    signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
  });
  if (!res.ok) throw new Error(`下載失敗 ${res.status} ${CHART_HISTORY}`);
  const json = (await readJson(res, CHART_HISTORY)) as { data?: { t?: unknown; o?: unknown; h?: unknown; l?: unknown; c?: unknown; v?: unknown } };
  return minutesFromChartHistory(json.data ?? {}, contract);
}

async function loadLive(tradeDateGuess: string, fallbackContract: string): Promise<NonNullable<CacheState["live"]> & { warnings: string[] }> {
  const c = cache();
  if (c.live && Date.now() - c.live.at < 12_000) return { ...c.live, warnings: [] };
  const warnings: string[] = [];
  // MIS is the first source. Start the matching 1-minute history now so a 520 does not leave the day session empty.
  let historyError = "";
  const historyPromise = loadChartHistory(fallbackContract).catch((err: unknown) => {
    historyError = err instanceof Error ? err.message : "未知錯誤";
    return [] as MinuteBar[];
  });
  const dayQ = await misQuote("0").catch((err: unknown) => {
    warnings.push(`日盤報價暫時讀不到：${err instanceof Error ? err.message : "未知錯誤"}`);
    return null;
  });
  const nightQ = await misQuote("1").catch((err: unknown) => {
    warnings.push(`夜盤報價暫時讀不到：${err instanceof Error ? err.message : "未知錯誤"}`);
    return null;
  });
  const contract = dayQ?.contractMonth || nightQ?.contractMonth || fallbackContract;
  const daySymbol = dayQ?.symbol || (contract ? `${monthCode(contract)}-F` : "");
  const nightSymbol = nightQ?.symbol || (contract ? `${monthCode(contract)}-M` : "");
  const dayDetail = !dayQ && daySymbol ? await misQuoteDetail(daySymbol).catch(() => null) : dayQ;
  const nightDetail = !nightQ && nightSymbol ? await misQuoteDetail(nightSymbol).catch(() => null) : nightQ;
  const dayQuote = dayQ ?? dayDetail;
  const nightQuote = nightQ ?? nightDetail;
  const dayDate = dayQuote?.date
    ? `${dayQuote.date.slice(0, 4)}-${dayQuote.date.slice(4, 6)}-${dayQuote.date.slice(6, 8)}`
    : tradeDateGuess;
  // MIS night CDate is the calendar evening, not the TAIFEX trade date. A night session belongs to the next open trade date.
  const nightTrade = nightTradeDate();
  const nightEvening = nightEveningDate();
  // Chart data is independent of the quote list. A quote failure must not drop today's bars.
  const day = daySymbol
    ? await misMinutes(daySymbol, "day", dayDate, contract).catch((err: unknown) => {
        warnings.push(`日盤 1 分 K 暫時讀不到：${err instanceof Error ? err.message : "未知錯誤"}`);
        return [] as MinuteBar[];
      })
    : [];
  const nightRaw = nightSymbol
    ? await misMinutes(nightSymbol, "night", nightTrade, contract).catch((err: unknown) => {
        warnings.push(`夜盤 1 分 K 暫時讀不到：${err instanceof Error ? err.message : "未知錯誤"}`);
        return [] as MinuteBar[];
      })
    : [];
  const nightClock = new Intl.DateTimeFormat("en-GB", {
    timeZone: "Asia/Taipei",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  });
  let night: MinuteBar[] = nightRaw.flatMap((bar) => {
    const clock = nightClock.format(new Date(bar.time * 1000)).replace(":", "");
    const hm = Number(clock);
    if (!(hm >= 1500 || hm < 500)) return [];
    const cal = nightBarCalendarDate(nightEvening, clock);
    return [{ ...bar, calendarDate: cal, time: taipeiUnix(cal, `${clock}00`), tradeDate: nightTrade, session: "night" as const }];
  });
  let dayBars = day;
  if (!dayBars.length || !night.length) {
    const history = await historyPromise;
    if (!history.length && historyError) warnings.push(`盤中 1 分 K 備援暫時讀不到：${historyError}`);
    const historyContract = contract || fallbackContract;
    const stamped = historyContract === fallbackContract ? history : history.map((bar) => ({ ...bar, contract: historyContract }));
    if (!dayBars.length) {
      const filled = sessionMinutes(stamped, "day", tradeDateGuess);
      if (filled.length) {
        dayBars = filled;
        warnings.push("日盤行情資訊網暫時讀不到，改用同一時段的 1 分 K。");
      }
    }
    if (!night.length) {
      const filled = sessionMinutes(stamped, "night", nightTrade);
      if (filled.length) {
        night = filled;
        warnings.push("夜盤行情資訊網暫時讀不到，改用同一時段的 1 分 K。");
      }
    }
  }
  const snap = { at: Date.now(), day: dayBars, night, contract, dayQuote, nightQuote };
  if (dayBars.length || night.length) c.live = snap;
  return { ...snap, warnings };
}

function appendDailyFromBars(daily: Bar[], bars: Bar[], session: SessionKind): void {
  if (!bars.length) return;
  const tradeDate = bars[bars.length - 1].tradeDate;
  if (daily.some((bar) => bar.tradeDate === tradeDate)) return;
  const slice = bars.filter((bar) => bar.tradeDate === tradeDate);
  if (!slice.length) return;
  daily.push({
    time: session === "day" ? taipeiUnix(tradeDate, "084500") : slice[0].time,
    tradeDate,
    session,
    contract: slice[0].contract,
    open: slice[0].open,
    high: Math.max(...slice.map((bar) => bar.high)),
    low: Math.min(...slice.map((bar) => bar.low)),
    close: slice[slice.length - 1].close,
    volume: slice.reduce((sum, bar) => sum + bar.volume, 0),
  });
  daily.sort((a, b) => a.time - b.time);
}

function dailyBarsFromRows(rows: DailyRow[], byDate: Record<string, string>, session: SessionKind): Bar[] {
  const out: Bar[] = [];
  const dates = Object.keys(byDate).sort();
  for (let i = 0; i < dates.length; i++) {
    const date = dates[i];
    const month = byDate[date];
    const row = rows.find((r) => r.date === date && r.month === month && r.session === session);
    if (!row) continue;
    const stamp = session === "day" ? "084500" : "150000";
    // Night session opens on the previous trade date evening, including Friday and the evening before a holiday.
    const ymd = session === "day" ? date : i > 0 ? dates[i - 1] : previousTradingDay(date);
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

function nightReference(nightBars: Bar[], dayBars: Bar[]): NightSummary | null {
  if (!nightBars.length) return null;
  const latestDay = dayBars.reduce((latest, bar) => (bar.tradeDate > latest ? bar.tradeDate : latest), dayBars[0]?.tradeDate ?? "");
  // The day chart reference is the night session that belongs to the latest day trade date.
  // A later night session that is still trading must not replace that completed reference.
  const matched = latestDay ? nightBars.filter((bar) => bar.tradeDate === latestDay) : [];
  if (matched.length) {
    const summary = summarizeNight(matched, dayBars);
    const newer = nightBars.some((bar) => latestDay && bar.tradeDate > latestDay);
    if (summary && newer) {
      return { ...summary, note: `${summary.note} 今晚夜盤尚在進行，這裡仍用已結束的夜盤。` };
    }
    return summary;
  }
  const completed = latestDay ? nightBars.filter((bar) => bar.tradeDate <= latestDay) : nightBars;
  return summarizeNight(completed.length ? completed : nightBars, dayBars);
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
  const latestDate = dayBars.reduce((latest, bar) => (bar.tradeDate > latest ? bar.tradeDate : latest), dayBars[0].tradeDate);
  const today = [...dayBars].reverse().find((bar) => bar.tradeDate === latestDate);
  if (!today) return null;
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

export async function loadMarket(session: MarketSession, timeframe: Timeframe): Promise<MarketPayload> {
  const dataset = await ensureDataset();
  const c = cache();
  if (c.payloadAt !== dataset.at || !c.payloads) {
    c.payloads = new Map();
    c.payloadAt = dataset.at;
  }
  const key = `${session}|${timeframe}`;
  const hit = c.payloads.get(key);
  if (hit) return hit;
  const payload = payloadFrom(dataset, session, timeframe);
  c.payloads.set(key, payload);
  return payload;
}

function mergeBarSeries(primary: Bar[], extra: Bar[]): Bar[] {
  const map = new Map<string, Bar>();
  for (const bar of extra) map.set(`${bar.session}|${bar.tradeDate}|${bar.time}`, bar);
  for (const bar of primary) map.set(`${bar.session}|${bar.tradeDate}|${bar.time}`, bar);
  return [...map.values()].sort((a, b) => a.time - b.time);
}

function snapshotDataset(): Dataset | null {
  const snapshot = loadSnapshot();
  if (!snapshot) return null;
  const picked = pickContracts(snapshot.dailyRows);
  const day5: Bar[] = [];
  const day60: Bar[] = [];
  const night5: Bar[] = [];
  const night60: Bar[] = [];
  for (const date of Object.keys(snapshot.days).sort()) {
    const day = snapshot.days[date];
    day5.push(...day.day5);
    day60.push(...day.day60);
    night5.push(...day.night5);
    night60.push(...day.night60);
  }
  const dayDaily = dailyBarsFromRows(snapshot.dailyRows, picked.byDate, "day");
  const nightDaily = dailyBarsFromRows(snapshot.dailyRows, picked.byDate, "night");
  return {
    at: Date.now(),
    byDate: picked.byDate,
    rolls: picked.rolls,
    dayDaily,
    nightDaily,
    day5: sortBars(day5),
    day60: sortBars(day60),
    night5: sortBars(night5),
    night60: sortBars(night60),
    liveDay: [],
    liveNight: [],
    liveContract: "",
    warnings: [],
    fallback: true,
    savedThrough: snapshot.savedThrough,
  };
}

function publishDataset(dataset: Dataset): void {
  const c = cache();
  c.dataset = dataset;
  c.lastGood = dataset;
  c.payloads = undefined;
  c.payloadAt = undefined;
}

function replaceSessionBars(bars: Bar[], tradeDate: string, next: Bar[]): Bar[] {
  if (!next.length) return bars;
  return sortBars([...bars.filter((bar) => bar.tradeDate !== tradeDate), ...next]);
}

/** Show the current session as soon as live minutes arrive. The snapshot alone ends on the saved day. */
function withLiveBars(base: Dataset, live: NonNullable<CacheState["live"]>, warnings: string[]): Dataset {
  const dayDate = live.day[0]?.tradeDate;
  const nightDate = live.night[0]?.tradeDate;
  let day5 = base.day5;
  let day60 = base.day60;
  let night5 = base.night5;
  let night60 = base.night60;
  if (dayDate && live.day.length) {
    day5 = replaceSessionBars(day5, dayDate, aggregate(live.day, "5m", "day"));
    day60 = replaceSessionBars(day60, dayDate, aggregate(live.day, "60m", "day"));
  }
  if (nightDate && live.night.length) {
    night5 = replaceSessionBars(night5, nightDate, aggregate(live.night, "5m", "night"));
    night60 = replaceSessionBars(night60, nightDate, aggregate(live.night, "60m", "night"));
  }
  const dayDaily = [...base.dayDaily];
  const nightDaily = [...base.nightDaily];
  appendDailyFromBars(dayDaily, day5, "day");
  appendDailyFromBars(nightDaily, night5, "night");
  return {
    ...base,
    at: Date.now(),
    dayDaily,
    nightDaily,
    day5,
    day60,
    night5,
    night60,
    liveDay: live.day,
    liveNight: live.night,
    liveContract: live.contract || base.liveContract,
    warnings: [...base.warnings, ...warnings],
  };
}

function savedDataset(c: CacheState): Dataset | null {
  if (c.lastGood) return c.lastGood;
  if (c.snapshotBuilt) return c.snapshotBuilt;
  const snapshot = snapshotDataset();
  if (!snapshot) return null;
  c.snapshotBuilt = snapshot;
  c.lastGood = snapshot;
  return snapshot;
}

function startRefresh(c: CacheState): Promise<Dataset> {
  if (c.inflight) return c.inflight;
  c.inflight = buildDataset()
    .then((dataset) => {
      c.dataset = dataset;
      c.lastGood = dataset;
      c.payloads = undefined;
      c.payloadAt = undefined;
      return dataset;
    })
    .catch((err: unknown) => {
      const saved = savedDataset(c);
      if (!saved) throw err;
      const kept = { ...saved, at: Date.now(), fallback: true, warnings: [...saved.warnings] };
      c.dataset = kept;
      c.lastGood = kept;
      c.payloads = undefined;
      c.payloadAt = undefined;
      return kept;
    })
    .finally(() => {
      c.inflight = undefined;
    });
  return c.inflight;
}

async function ensureDataset(): Promise<Dataset> {
  const c = cache();
  const live = c.dataset && c.dataset !== c.snapshotBuilt ? c.dataset : null;
  if (live && Date.now() - live.at < DATASET_TTL_MS) return live;
  void startRefresh(c);
  // A stale live dataset, or the saved snapshot, is enough for the chart.
  // Do not make the request wait on TAIFEX or MIS.
  if (live) return live;
  const saved = savedDataset(c);
  if (saved) return saved;
  return startRefresh(c);
}

async function buildDataset(): Promise<Dataset> {
  const warnings: string[] = [];
  const daily = await loadDailyRows();
  const dailyRows = daily.rows;
  let fallback = daily.fallback;
  const savedThrough = daily.savedThrough || loadSnapshot()?.savedThrough || lastDailyDate(dailyRows);
  const picked = pickContracts(dailyRows);
  const latestContract = Object.keys(picked.byDate).sort().at(-1);
  const fallbackContract = latestContract ? picked.byDate[latestContract] : "";
  // Live quotes do not depend on the tick listing. Fetch them before any history download.
  const live = await loadLive(taipeiParts().ymd, fallbackContract).catch((err: unknown) => {
    warnings.push(`盤中行情暫時讀不到：${err instanceof Error ? err.message : "未知錯誤"}`);
    return null;
  });
  if (live?.warnings.length) warnings.push(...live.warnings);
  const saved = savedDataset(cache());
  if (saved && live && (live.day.length || live.night.length)) {
    publishDataset(withLiveBars(saved, live, warnings));
  }
  let tickDates: string[] = [];
  try {
    tickDates = await listTickDates();
  } catch {
    fallback = true;
    tickDates = Object.keys(loadSnapshot()?.days ?? {}).sort();
  }
  tickDates = withRecentTradeDates(tickDates, loadSnapshot()?.savedThrough || savedThrough, taipeiParts().ymd, isTradingDay);

  if (live?.contract && !picked.byDate[live.dayQuote?.date ? `${live.dayQuote.date.slice(0, 4)}-${live.dayQuote.date.slice(4, 6)}-${live.dayQuote.date.slice(6, 8)}` : ""]) {
    const liveDate = live.dayQuote?.date
      ? `${live.dayQuote.date.slice(0, 4)}-${live.dayQuote.date.slice(4, 6)}-${live.dayQuote.date.slice(6, 8)}`
      : taipeiParts().ymd;
    if (live.contract) picked.byDate[liveDate] = live.contract;
  }

  const day5: Bar[] = [];
  const day60: Bar[] = [];
  const night5: Bar[] = [];
  const night60: Bar[] = [];
  const haveDates = new Set<string>();

  // One trading day at a time. Each zip is streamed to disk, reduced to 5m/60m bars, then dropped.
  for (const date of tickDates.slice(-HISTORY_DAYS)) {
    const month = picked.byDate[date];
    if (!month) continue;
    try {
      const day = await loadDayBars(date, month);
      if (loadSnapshot()?.days[date] === day) fallback = true;
      if (day.day5.length) haveDates.add(`${date}|day`);
      if (day.night5.length) haveDates.add(`${date}|night`);
      day5.push(...day.day5);
      day60.push(...day.day60);
      night5.push(...day.night5);
      night60.push(...day.night60);
    } catch {
      fallback = true;
      warnings.push(`${date} 逐筆資料讀取失敗`);
    }
    await yieldLoop();
  }

  // The listing cache can lag, and today's zip may appear after the day session closes.
  const today = taipeiParts().ymd;
  if (!haveDates.has(`${today}|day`)) {
    const month = picked.byDate[today] || fallbackContract;
    if (month) {
      try {
        const day = await loadDayBars(today, month);
        if (day.day5.length && !day5.some((bar) => bar.tradeDate === today)) {
          haveDates.add(`${today}|day`);
          day5.push(...day.day5);
          day60.push(...day.day60);
        }
        if (day.night5.length && !haveDates.has(`${today}|night`)) {
          haveDates.add(`${today}|night`);
          night5.push(...day.night5);
          night60.push(...day.night60);
        }
      } catch {
        // Today's tick file is often unpublished until after the session. Live bars cover that gap.
      }
    }
  }

  let liveDay = false;
  let liveNight = false;
  if (live) {
    const dayDate = live.day[0]?.tradeDate;
    const nightDate = live.night[0]?.tradeDate;
    if (dayDate && live.day.length && !haveDates.has(`${dayDate}|day`)) {
      day5.push(...aggregate(live.day, "5m", "day"));
      day60.push(...aggregate(live.day, "60m", "day"));
      liveDay = true;
    }
    if (nightDate && live.night.length && !haveDates.has(`${nightDate}|night`)) {
      night5.push(...aggregate(live.night, "5m", "night"));
      night60.push(...aggregate(live.night, "60m", "night"));
      liveNight = true;
    }
  }

  const previous = cache().lastGood;
  if (previous) {
    day5.splice(0, day5.length, ...mergeBarSeries(day5, previous.day5));
    day60.splice(0, day60.length, ...mergeBarSeries(day60, previous.day60));
    night5.splice(0, night5.length, ...mergeBarSeries(night5, previous.night5));
    night60.splice(0, night60.length, ...mergeBarSeries(night60, previous.night60));
    if (!live && previous.liveDay.length) liveDay = true;
    if (!live && previous.liveNight.length) liveNight = true;
  }

  const dayDaily = dailyBarsFromRows(dailyRows, picked.byDate, "day");
  const nightDaily = dailyBarsFromRows(dailyRows, picked.byDate, "night");
  // Daily CSV often lags the session. Once today's 5-minute bars exist, the gap must use that session.
  appendDailyFromBars(dayDaily, day5, "day");
  appendDailyFromBars(nightDaily, night5, "night");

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

  const nightTrade = nightTradeDate();
  const keptWarnings = warnings.filter((warning) => {
    if (day5.some((bar) => bar.tradeDate === today) && (warning.startsWith("日盤") || warning.startsWith("盤中行情") || warning.startsWith("盤中 1 分 K"))) return false;
    if (liveNight && night5.some((bar) => bar.tradeDate === nightTrade) && warning.startsWith("夜盤")) return false;
    return true;
  });

  return {
    at: Date.now(),
    byDate: picked.byDate,
    rolls: picked.rolls,
    dayDaily,
    nightDaily,
    day5: sortBars(day5),
    day60: sortBars(day60),
    night5: sortBars(night5),
    night60: sortBars(night60),
    liveDay: liveDay ? (live?.day.length ? live.day : previous?.liveDay ?? []) : [],
    liveNight: liveNight ? (live?.night.length ? live.night : previous?.liveNight ?? []) : [],
    liveContract: live?.contract || previous?.liveContract || "",
    warnings: keptWarnings,
    fallback,
    savedThrough,
  };
}

function lastBarStamp(bar: Bar, timeframe: Timeframe): string {
  return formatBarLabel(bar, timeframe);
}

function payloadFrom(dataset: Dataset, session: MarketSession, timeframe: Timeframe): MarketPayload {
  let bars: Bar[];
  const warnings = [...dataset.warnings];
  if (session === "full") {
    if (timeframe === "1d") {
      const merged = fullDailyBars(dataset.dayDaily, dataset.nightDaily);
      bars = merged.bars;
      if (merged.missingNight.length) {
        warnings.push(`全盤日 K 有 ${merged.missingNight.length} 個交易日沒有夜盤資料，這些日子先只用日盤。`);
      }
    } else if (timeframe === "5m") bars = mergeChronological(dataset.day5, dataset.night5);
    else bars = mergeChronological(dataset.day60, dataset.night60);
  } else if (timeframe === "1d") bars = session === "day" ? dataset.dayDaily : dataset.nightDaily;
  else if (session === "day") bars = timeframe === "5m" ? dataset.day5 : dataset.day60;
  else bars = timeframe === "5m" ? dataset.night5 : dataset.night60;
  bars = foldSessionCloseBars(bars, timeframe);

  const liveUsed =
    session === "full"
      ? dataset.liveDay.length > 0 || dataset.liveNight.length > 0
      : session === "day"
        ? dataset.liveDay.length > 0
        : dataset.liveNight.length > 0;
  const night = session === "day" ? nightReference(dataset.nightDaily, dataset.dayDaily) : null;
  const gap = session === "day" ? gapInfo(dataset.dayDaily, night) : null;
  const sessionRange = sessionRangeFromDaily(dataset.dayDaily, dataset.nightDaily);
  const contract = bars.at(-1)?.contract || dataset.liveContract;
  if (dataset.fallback) {
    const last = bars.at(-1);
    const stamp = last ? lastBarStamp(last, timeframe) : dataset.savedThrough;
    warnings.unshift(fallbackNotice(dataset.savedThrough || last?.tradeDate || "", stamp));
  }
  if (barsBehindCompletedSession(bars, session, new Date())) {
    const last = bars.at(-1);
    const stamp = last ? lastBarStamp(last, timeframe) : dataset.savedThrough;
    warnings.unshift(behindSnapshotWarning(stamp, completedSessionLabel(session)));
  }

  return {
    session,
    timeframe,
    bars,
    contract,
    contractsByDate: dataset.byDate,
    rollDates: dataset.rolls,
    night,
    gap,
    sessionRange,
    source: "臺灣期貨交易所：日 K 用 2024-01 起的每日行情 CSV，近月依日盤成交量、不做換月回補；5 分與 60 分用前段逐筆成交；盤中與尚未入檔的時段用行情資訊網 1 分 K",
    live: liveUsed,
    liveNote: liveUsed
      ? "目前這一時段的逐筆檔還沒公布，K 棒來自期交所行情資訊網的 1 分 K，收盤後會改回逐筆成交。"
      : "歷史 K 棒由期交所逐筆成交合成；日 K 用每日行情。",
    updatedAt: new Date().toISOString(),
    warnings,
  };
}
