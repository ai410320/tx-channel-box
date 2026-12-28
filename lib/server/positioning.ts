import { readFileSync } from "fs";
import { join } from "path";
import { gunzipSync } from "zlib";
import {
  futuresLight,
  optionsLight,
  percentileBelow,
  settlementLight,
  settlementOnOrBefore,
  tradingDaysAfter,
  type NightQuote,
  type PositioningDay,
  type SignalLight,
} from "../positioning";
import { isTradingDay, nextTradingDay, taipeiParts } from "../time";
import { loadSnapshot } from "./snapshot";

const OPENAPI = "https://openapi.taifex.com.tw/v1";
const UA = "Mozilla/5.0 (compatible; TXChannelBox/1.0; research)";

interface NightRow {
  date: string;
  nightEvening: string;
  nightForeignTx: number;
  nightForeignMtx: number;
  nightForeignTmf: number;
  nightTrustEq: number;
  nightDealerEq: number;
  nightForeignCall: number;
  nightForeignPut: number;
  nightClose: number | null;
  prevDayClose: number | null;
  dayForeignEq: number;
  dayClose: number | null;
}

interface SeedFile {
  source: string;
  from: string;
  through: string;
  days: PositioningDay[];
  night?: NightRow[];
}

interface ArchiveFile {
  updatedAt: string | null;
  days: PositioningDay[];
  night?: NightRow[];
  nightAsOf?: string | null;
}

export interface PositioningPayload {
  asOf: string;
  sessionDate: string;
  stale: boolean;
  source: string;
  signals: SignalLight[];
  disclaimer: string;
  latest: PositioningDay;
  previous: PositioningDay | null;
  history: PositioningDay[];
  nightAsOf: string | null;
  nightStale: boolean;
  nightNote: string;
  nightHistory: NightRow[];
  closes: { date: string; close: number }[];
  nightVolumes: { date: string; volume: number }[];
  warnings: string[];
}

let seedCache: SeedFile | null = null;
let payloadCache: { at: number; payload: PositioningPayload } | null = null;
let positioningInflight: Promise<PositioningPayload> | null = null;

function loadSeed(): SeedFile {
  if (seedCache) return seedCache;
  const raw = gunzipSync(readFileSync(join(process.cwd(), "data", "positioning-seed.json.gz")));
  seedCache = JSON.parse(raw.toString("utf8")) as SeedFile;
  return seedCache;
}

function loadArchive(): ArchiveFile {
  try {
    return JSON.parse(readFileSync(join(process.cwd(), "data", "positioning-archive.json"), "utf8")) as ArchiveFile;
  } catch {
    return { updatedAt: null, days: [] };
  }
}

function num(value: unknown): number | null {
  if (value == null || value === "" || value === "-" || value === "NULL") return null;
  const n = Number(String(value).replaceAll(",", ""));
  return Number.isFinite(n) ? n : null;
}

function ymd(raw: string): string {
  if (/^\d{8}$/.test(raw)) return `${raw.slice(0, 4)}-${raw.slice(4, 6)}-${raw.slice(6, 8)}`;
  return raw.slice(0, 10);
}

async function fetchJson(path: string): Promise<unknown> {
  const res = await fetch(`${OPENAPI}${path}`, {
    headers: { "User-Agent": UA, Accept: "application/json" },
    cache: "no-store",
    signal: AbortSignal.timeout(5000),
  });
  if (!res.ok) throw new Error(`下載失敗 ${res.status} ${path}`);
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      res.json(),
      new Promise((_, reject) => {
        timer = setTimeout(() => reject(new Error(`逾時 ${path}`)), 5000);
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

function mergeDays(base: PositioningDay[], extra: PositioningDay[]): PositioningDay[] {
  const map = new Map(base.map((day) => [day.date, { ...day }]));
  for (const day of extra) {
    const prev = map.get(day.date) ?? { date: day.date, foreignEq: null, callNetAmt: null, putNetAmt: null, bias: null };
    const next = { ...prev };
    for (const [key, value] of Object.entries(day)) {
      if (value !== undefined) (next as Record<string, unknown>)[key] = value;
    }
    map.set(day.date, next);
  }
  return [...map.values()].sort((a, b) => a.date.localeCompare(b.date));
}

function institution(rows: Array<Record<string, string>>, contract: string, item: string) {
  return rows.find((row) => row.ContractCode === contract && row.Item === item);
}

function optionNet(rows: Array<Record<string, string>>, item: string, callPut: string): number | null {
  const row = rows.find((entry) => entry.ContractCode === "臺指選擇權" && entry.Item === item && entry.CallPut === callPut);
  return row ? num(row["ContractValueofOpenInterest(Net)(Thousands)"]) : null;
}

function nearMonth(rows: Array<Record<string, string>>, contract: string): string {
  const months = rows
    .filter((row) => row.Contract === contract && row.TradingSession === "一般" && /^\d{6}$/.test(row["ContractMonth(Week)"] || ""))
    .map((row) => ({ month: row["ContractMonth(Week)"], volume: num(row.Volume) ?? 0 }))
    .sort((a, b) => b.volume - a.volume);
  return months[0]?.month ?? "";
}

function nightQuotes(rows: Array<Record<string, string>>): NightQuote[] {
  const out: NightQuote[] = [];
  for (const contract of ["TX", "MTX", "TMF"]) {
    const month = nearMonth(rows, contract);
    const night = rows.find((row) => row.Contract === contract && row["ContractMonth(Week)"] === month && row.TradingSession === "盤後");
    if (!night) continue;
    const open = num(night.Open);
    const close = num(night.Last);
    out.push({
      contract,
      month,
      open,
      high: num(night.High),
      low: num(night.Low),
      close,
      volume: num(night.Volume),
      change: open != null && close != null ? close - open : null,
    });
  }
  return out;
}

function sumOi(rows: Array<Record<string, string>>, contract: string): number | null {
  let total = 0;
  let seen = false;
  for (const row of rows) {
    if (row.Contract !== contract || row.TradingSession !== "一般") continue;
    const oi = num(row.OpenInterest);
    if (oi == null) continue;
    total += oi;
    seen = true;
  }
  return seen ? total : null;
}

async function fetchLiveDay(): Promise<{ day: PositioningDay; warnings: string[] }> {
  const [futures, calls, daily, pcr] = await Promise.all([
    fetchJson("/MarketDataOfMajorInstitutionalTradersDetailsOfFuturesContractsBytheDate"),
    fetchJson("/MarketDataOfMajorInstitutionalTradersDetailsOfCallsAndPutsBytheDate"),
    fetchJson("/DailyMarketReportFut"),
    fetchJson("/PutCallRatio"),
  ]);
  if (!Array.isArray(futures) || !Array.isArray(calls) || !Array.isArray(daily) || !Array.isArray(pcr)) {
    throw new Error("期交所 OpenAPI 格式不符");
  }
  const fut = futures as Array<Record<string, string>>;
  const opt = calls as Array<Record<string, string>>;
  const quotes = daily as Array<Record<string, string>>;
  const ratios = pcr as Array<Record<string, string>>;
  const date = ymd(fut[0]?.Date || quotes[0]?.Date || "");
  if (!date) throw new Error("期交所 OpenAPI 沒有日期");

  const net = (contract: string, item: string) => num(institution(fut, contract, item)?.["OpenInterest(Net)"]);
  const trade = (contract: string, item: string) => num(institution(fut, contract, item)?.["TradingVolume(Net)"]);
  const foreignTx = net("臺股期貨", "外資及陸資");
  const foreignMtx = net("小型臺指期貨", "外資及陸資");
  const foreignTmf = net("微型臺指期貨", "外資及陸資");
  const callNetAmt = optionNet(opt, "外資及陸資", "CALL");
  const putNetAmt = optionNet(opt, "外資及陸資", "PUT");
  const mtxOi = sumOi(quotes, "MTX");
  const tmfOi = sumOi(quotes, "TMF");
  const inst = (contract: string, side: "Long" | "Short") =>
    ["自營商", "投信", "外資及陸資"].reduce((sum, item) => sum + (num(institution(fut, contract, item)?.[`OpenInterest(${side})`]) ?? 0), 0);
  const retailMtxLong = mtxOi == null ? null : mtxOi - inst("小型臺指期貨", "Long");
  const retailMtxShort = mtxOi == null ? null : mtxOi - inst("小型臺指期貨", "Short");
  const retailTmfLong = tmfOi == null ? null : tmfOi - inst("微型臺指期貨", "Long");
  const retailTmfShort = tmfOi == null ? null : tmfOi - inst("微型臺指期貨", "Short");
  const latestPcr = [...ratios].sort((a, b) => String(a.Date).localeCompare(String(b.Date))).at(-1);

  return {
    warnings: [],
    day: {
      date,
      foreignEq: foreignTx != null && foreignMtx != null && foreignTmf != null ? foreignTx + foreignMtx / 4 + foreignTmf / 20 : null,
      callNetAmt,
      putNetAmt,
      bias: callNetAmt != null && putNetAmt != null ? callNetAmt - putNetAmt : null,
      foreignTx,
      foreignMtx,
      foreignTmf,
      trustTx: net("臺股期貨", "投信"),
      trustMtx: net("小型臺指期貨", "投信"),
      trustTmf: net("微型臺指期貨", "投信"),
      dealerTx: net("臺股期貨", "自營商"),
      dealerMtx: net("小型臺指期貨", "自營商"),
      dealerTmf: net("微型臺指期貨", "自營商"),
      foreignCallAmt: callNetAmt,
      foreignPutAmt: putNetAmt,
      trustCallAmt: optionNet(opt, "投信", "CALL"),
      trustPutAmt: optionNet(opt, "投信", "PUT"),
      dealerCallAmt: optionNet(opt, "自營商", "CALL"),
      dealerPutAmt: optionNet(opt, "自營商", "PUT"),
      foreignTxTrade: trade("臺股期貨", "外資及陸資"),
      foreignMtxTrade: trade("小型臺指期貨", "外資及陸資"),
      foreignTmfTrade: trade("微型臺指期貨", "外資及陸資"),
      retailMtxLong,
      retailMtxShort,
      retailMtxNet: retailMtxLong != null && retailMtxShort != null ? retailMtxLong - retailMtxShort : null,
      retailTmfLong,
      retailTmfShort,
      retailTmfRatio: tmfOi && retailTmfLong != null && retailTmfShort != null ? ((retailTmfLong - retailTmfShort) / tmfOi) * 100 : null,
      pcrOi: num(latestPcr?.["PutCallOIRatio%"]),
      pcrVol: num(latestPcr?.["PutCallVolumeRatio%"]),
      mtxOi,
      tmfOi,
      txOi: sumOi(quotes, "TX"),
      night: nightQuotes(quotes),
    },
  };
}

function fmt(n: number | null | undefined, digits = 0): string {
  if (n == null || !Number.isFinite(n)) return "—";
  return n.toLocaleString("zh-TW", { maximumFractionDigits: digits, minimumFractionDigits: digits });
}

function signed(n: number | null | undefined, digits = 0): string {
  if (n == null || !Number.isFinite(n)) return "—";
  return `${n > 0 ? "+" : ""}${fmt(n, digits)}`;
}

function buildSignals(days: PositioningDay[], sessionDate: string): SignalLight[] {
  const latest = days.at(-1);
  const bias = latest?.bias ?? null;
  const prev5 = days.length >= 6 ? days[days.length - 6]?.bias ?? null : null;
  const change5 = bias != null && prev5 != null ? bias - prev5 : null;
  const history = days.slice(0, -1).map((day) => day.foreignEq).filter((value): value is number => value != null);
  const percentile = latest?.foreignEq != null ? percentileBelow(history, latest.foreignEq) : null;
  const settle = settlementOnOrBefore(sessionDate);
  const daysAfter = tradingDaysAfter(settle, sessionDate);
  const inWindow = daysAfter >= 1 && daysAfter <= 5;
  return [
    {
      id: "options",
      title: "外資選擇權偏多",
      light: optionsLight(bias, change5),
      value: `${signed(bias)} 千元`,
      detail: `5 日變化 ${signed(change5)} 千元`,
      explain: bias != null && bias > 0
        ? "買權淨額減賣權淨額為正。研究裡這種日子其後 5 日上漲約 65.9%，其餘約 54.8%。"
        : "買權淨額減賣權淨額未翻正。綠燈也會在 5 日變化為正時亮起。",
    },
    {
      id: "futures",
      title: "外資期貨淨部位水位",
      light: futuresLight(percentile),
      value: percentile == null ? "—" : `${fmt(percentile * 100, 1)}%`,
      detail: `大小台淨部位 ${fmt(latest?.foreignEq ?? null, 0)} 口`,
      explain: "近 250 個交易日百分位，只描述背景，50% 以上為綠燈。",
    },
    {
      id: "settlement",
      title: "月結算後一週",
      light: settlementLight(daysAfter),
      value: inWindow ? `結算後第 ${daysAfter} 日` : "不在警示區間",
      detail: `本次結算 ${settle}，觀察日 ${sessionDate}`,
      explain: inWindow
        ? "月結算後 1 至 5 個交易日，回測裡做多勝率偏低，建議減碼或多等確認。"
        : "目前不在月結算後 1 至 5 個交易日。結算日為每月第三個星期三，休市則順延。",
    },
  ];
}

function sessionDateFor(now = taipeiParts()): string {
  if (isTradingDay(now.ymd)) return now.ymd;
  return nextTradingDay(now.ymd);
}

function mergeNight(seed: NightRow[], extra: NightRow[] | undefined): NightRow[] {
  const map = new Map(seed.map((row) => [row.date, row]));
  for (const row of extra ?? []) map.set(row.date, row);
  return [...map.values()].sort((a, b) => a.date.localeCompare(b.date));
}

function withoutStrikes(day: PositioningDay): PositioningDay {
  if (!day.strikes) return day;
  const { strikes: _strikes, ...rest } = day;
  return rest;
}

function priceContext(nightRows: NightRow[], live: PositioningDay | null): {
  closes: { date: string; close: number }[];
  nightVolumes: { date: string; volume: number }[];
} {
  const closes = new Map<string, number>();
  const volumes = new Map<string, number>();
  const snapshot = loadSnapshot();
  if (snapshot) {
    const bestDay = new Map<string, { volume: number; close: number }>();
    const bestNight = new Map<string, number>();
    for (const row of snapshot.dailyRows) {
      if (row.session === "day") {
        const prev = bestDay.get(row.date);
        if (!prev || row.volume > prev.volume) bestDay.set(row.date, { volume: row.volume, close: row.close });
      } else if (row.session === "night") {
        const prev = bestNight.get(row.date) ?? -1;
        if (row.volume > prev) bestNight.set(row.date, row.volume);
      }
    }
    for (const [date, row] of bestDay) closes.set(date, row.close);
    for (const [date, volume] of bestNight) volumes.set(date, volume);
  }
  for (const row of nightRows) {
    if (row.dayClose != null) closes.set(row.date, row.dayClose);
  }
  const quote = live?.night?.find((item) => item.contract === "TX");
  if (live?.date && quote?.volume != null) volumes.set(live.date, quote.volume);
  return {
    closes: [...closes.entries()].sort((a, b) => a[0].localeCompare(b[0])).map(([date, close]) => ({ date, close })),
    nightVolumes: [...volumes.entries()].sort((a, b) => a[0].localeCompare(b[0])).map(([date, volume]) => ({ date, volume })),
  };
}

function buildPositioningPayload(liveDay: PositioningDay | null, warnings: string[], stale: boolean, source: string): PositioningPayload {
  const seed = loadSeed();
  const archive = loadArchive();
  let days = mergeDays(seed.days, archive.days);
  if (liveDay) days = mergeDays(days, [liveDay]);
  const nightRows = mergeNight(seed.night ?? [], archive.night);
  const latest = days.at(-1);
  if (!latest) throw new Error("沒有籌碼存檔");
  const nightAsOf = nightRows.at(-1)?.date ?? null;
  const nightStale = !nightAsOf || nightAsOf < latest.date;
  const notes = [...warnings];
  if (nightStale) {
    notes.push(`夜盤法人交易只到 ${nightAsOf ?? "尚無資料"}。官網夜盤頁目前讀不到，沒有補估。`);
  }
  const sessionDate = sessionDateFor();
  const prices = priceContext(nightRows, liveDay);
  return {
    asOf: latest.date,
    sessionDate,
    stale,
    source,
    signals: buildSignals(days, sessionDate),
    disclaimer: "樣本小，燈號只供參考，不是投資建議，也不改變進出場規則。",
    latest: withoutStrikes(latest),
    previous: days.at(-2) ? withoutStrikes(days.at(-2)!) : null,
    history: days.map(withoutStrikes),
    nightAsOf,
    nightStale,
    nightNote: "期交所的法人與散戶未平倉只在日盤收盤後公布一次，而且含夜盤，沒有拆成日盤與夜盤。夜盤另外公布三大法人交易口數，但不公布夜盤未平倉，所以散戶多空比只能看日盤收盤後的數字。夜盤法人交易來自已存下的公開整理；讀不到新資料時，顯示最後一天與日期。",
    nightHistory: nightRows,
    closes: prices.closes,
    nightVolumes: prices.nightVolumes,
    warnings: notes,
  };
}

function savedPositioning(): PositioningPayload {
  const seed = loadSeed();
  const archive = loadArchive();
  const days = mergeDays(seed.days, archive.days);
  return buildPositioningPayload(
    null,
    [`籌碼資料暫時讀不到，改用 ${days.at(-1)?.date ?? seed.through} 的存檔。`],
    true,
    `存檔 ${seed.through}`,
  );
}

async function refreshPositioning(): Promise<PositioningPayload> {
  const seed = loadSeed();
  try {
    const live = await fetchLiveDay();
    const payload = buildPositioningPayload(live.day, live.warnings, false, `期交所 OpenAPI ${live.day.date}`);
    payloadCache = { at: Date.now(), payload };
    return payload;
  } catch (err) {
    const days = mergeDays(seed.days, loadArchive().days);
    const payload = buildPositioningPayload(
      null,
      [`籌碼資料暫時讀不到，改用 ${days.at(-1)?.date ?? seed.through} 的存檔。${err instanceof Error ? ` ${err.message}` : ""}`],
      true,
      `存檔 ${seed.through}`,
    );
    payloadCache = { at: Date.now(), payload };
    return payload;
  }
}

function startPositioningRefresh(): void {
  if (positioningInflight) return;
  positioningInflight = new Promise<PositioningPayload>((resolve, reject) => {
    setImmediate(() => {
      refreshPositioning().then(resolve, reject);
    });
  }).finally(() => {
    positioningInflight = null;
  });
}

export async function loadPositioning(waitMs = 1500): Promise<PositioningPayload> {
  if (payloadCache && Date.now() - payloadCache.at < 10 * 60 * 1000) return payloadCache.payload;
  startPositioningRefresh();
  if (waitMs <= 0) return payloadCache?.payload ?? savedPositioning();
  const refreshed = await Promise.race([
    positioningInflight!.then((payload) => payload, () => null),
    new Promise<null>((resolve) => setTimeout(() => resolve(null), waitMs)),
  ]);
  if (refreshed) return refreshed;
  return payloadCache?.payload ?? savedPositioning();
}
