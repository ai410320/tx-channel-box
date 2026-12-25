import { readFileSync, writeFileSync } from "fs";

const OPENAPI = "https://openapi.taifex.com.tw/v1";
const UA = "Mozilla/5.0 (compatible; TXChannelBox/1.0; research)";

function num(value) {
  if (value == null || value === "" || value === "-" || value === "NULL") return null;
  const n = Number(String(value).replaceAll(",", ""));
  return Number.isFinite(n) ? n : null;
}

function ymd(raw) {
  const text = String(raw || "");
  if (/^\d{8}$/.test(text)) return `${text.slice(0, 4)}-${text.slice(4, 6)}-${text.slice(6, 8)}`;
  return text.slice(0, 10);
}

async function fetchJson(path) {
  const res = await fetch(`${OPENAPI}${path}`, { headers: { "User-Agent": UA, Accept: "application/json" } });
  if (!res.ok) throw new Error(`${path} ${res.status}`);
  return res.json();
}

function institution(rows, contract, item) {
  return rows.find((row) => row.ContractCode === contract && row.Item === item);
}

function optionNet(rows, item, callPut) {
  const row = rows.find((entry) => entry.ContractCode === "臺指選擇權" && entry.Item === item && entry.CallPut === callPut);
  return row ? num(row["ContractValueofOpenInterest(Net)(Thousands)"]) : null;
}

function sumOi(rows, contract) {
  return rows
    .filter((row) => row.Contract === contract && row.TradingSession === "一般")
    .reduce((sum, row) => sum + (num(row.OpenInterest) ?? 0), 0);
}

function strikes(rows, tradeDate) {
  const txo = rows.filter((row) => row.Contract === "TXO" && row.TradingSession === "一般");
  const monthly = [...new Set(txo.map((row) => row["ContractMonth(Week)"]).filter((month) => /^\d{6}$/.test(month)))].sort();
  const weekly = [...new Set(txo.map((row) => row["ContractMonth(Week)"]).filter((month) => /W|F/.test(month)))].sort();
  const monthKey = tradeDate.slice(0, 7).replace("-", "");
  const wanted = new Set([monthly.find((month) => month >= monthKey) ?? monthly[0], weekly[0]].filter(Boolean));
  return txo
    .filter((row) => wanted.has(row["ContractMonth(Week)"]) && (num(row.OpenInterest) ?? 0) > 0)
    .map((row) => ({
      month: row["ContractMonth(Week)"],
      strike: num(row.StrikePrice),
      callPut: row.CallPut,
      oi: num(row.OpenInterest),
      close: num(row.Close),
    }));
}

function parseNight(html) {
  const match = html.match(/data-ngt="([^"]+)"/);
  if (!match) throw new Error("night table missing");
  const decoded = match[1].replaceAll("&quot;", '"');
  const parsed = JSON.parse(decoded);
  return (parsed.days || []).map((row) => ({
    date: ymd(row[0]),
    nightEvening: ymd(row[1]),
    nightForeignTx: row[2],
    nightForeignMtx: row[3],
    nightForeignTmf: row[4],
    nightTrustEq: row[5],
    nightDealerEq: row[6],
    nightForeignCall: row[7],
    nightForeignPut: row[8],
    nightClose: row[9],
    prevDayClose: row[10],
    dayForeignEq: row[11],
    dayClose: row[12],
  }));
}

const archive = JSON.parse(readFileSync("data/positioning-archive.json", "utf8"));
const [futures, calls, daily, pcr, options] = await Promise.all([
  fetchJson("/MarketDataOfMajorInstitutionalTradersDetailsOfFuturesContractsBytheDate"),
  fetchJson("/MarketDataOfMajorInstitutionalTradersDetailsOfCallsAndPutsBytheDate"),
  fetchJson("/DailyMarketReportFut"),
  fetchJson("/PutCallRatio"),
  fetchJson("/DailyMarketReportOpt"),
]);
const date = ymd(futures[0]?.Date || daily[0]?.Date);
const net = (contract, item) => num(institution(futures, contract, item)?.["OpenInterest(Net)"]);
const foreignTx = net("臺股期貨", "外資及陸資");
const foreignMtx = net("小型臺指期貨", "外資及陸資");
const foreignTmf = net("微型臺指期貨", "外資及陸資");
const callNetAmt = optionNet(calls, "外資及陸資", "CALL");
const putNetAmt = optionNet(calls, "外資及陸資", "PUT");
const latestPcr = [...pcr].sort((a, b) => String(a.Date).localeCompare(String(b.Date))).at(-1);
const day = {
  date,
  foreignEq: foreignTx + foreignMtx / 4 + foreignTmf / 20,
  callNetAmt,
  putNetAmt,
  bias: callNetAmt - putNetAmt,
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
  trustCallAmt: optionNet(calls, "投信", "CALL"),
  trustPutAmt: optionNet(calls, "投信", "PUT"),
  dealerCallAmt: optionNet(calls, "自營商", "CALL"),
  dealerPutAmt: optionNet(calls, "自營商", "PUT"),
  pcrOi: num(latestPcr?.["PutCallOIRatio%"]),
  pcrVol: num(latestPcr?.["PutCallVolumeRatio%"]),
  mtxOi: sumOi(daily, "MTX"),
  tmfOi: sumOi(daily, "TMF"),
  txOi: sumOi(daily, "TX"),
  strikes: strikes(options, date),
};
const days = [...(archive.days || []).filter((row) => row.date !== date), day].sort((a, b) => a.date.localeCompare(b.date));
let night = archive.night || [];
let nightAsOf = archive.nightAsOf || null;
let nightNote = "night source unchanged";
try {
  const res = await fetch("https://opop.tw/txf-day-night-session/", { headers: { "User-Agent": UA } });
  if (!res.ok) throw new Error(`night page ${res.status}`);
  night = parseNight(await res.text());
  nightAsOf = night.at(-1)?.date ?? nightAsOf;
  nightNote = `night rows ${night.length}`;
} catch (err) {
  nightNote = `night fetch failed: ${err instanceof Error ? err.message : "unknown"}`;
}
writeFileSync("data/positioning-archive.json", `${JSON.stringify({ updatedAt: new Date().toISOString(), days, night, nightAsOf, nightNote }, null, 2)}\n`);
console.log(date, nightNote);
