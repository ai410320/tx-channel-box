import { loadAction } from "@/lib/server/action";
import type { MarketSession } from "@/lib/types";

export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  const url = new URL(request.url);
  const session = url.searchParams.get("session") ?? "full";
  if (session !== "full" && session !== "day") {
    return Response.json({ error: "時段不正確" }, { status: 400 });
  }
  try {
    const action = await loadAction(session as MarketSession);
    return Response.json(action, { headers: { "Cache-Control": "no-store" } });
  } catch (err) {
    const message = err instanceof Error ? err.message : "動作判斷失敗";
    return Response.json({ error: message }, { status: 502 });
  }
}
