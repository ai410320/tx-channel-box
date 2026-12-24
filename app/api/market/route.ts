import { loadMarket } from "@/lib/server/market";
import type { MarketSession, Timeframe } from "@/lib/types";

export const dynamic = "force-dynamic";

const SESSIONS = new Set(["day", "night", "full"]);
const TIMEFRAMES = new Set(["5m", "60m", "1d"]);

export async function GET(request: Request) {
  const url = new URL(request.url);
  const session = url.searchParams.get("session") ?? "day";
  const timeframe = url.searchParams.get("tf") ?? "5m";
  if (!SESSIONS.has(session) || !TIMEFRAMES.has(timeframe)) {
    return Response.json({ error: "時段或週期不正確" }, { status: 400 });
  }
  try {
    const payload = await loadMarket(session as MarketSession, timeframe as Timeframe);
    return Response.json(payload, { headers: { "Cache-Control": "no-store" } });
  } catch (err) {
    const message = err instanceof Error ? err.message : "資料讀取失敗";
    return Response.json({ error: message }, { status: 502 });
  }
}
