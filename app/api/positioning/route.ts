import { loadPositioning } from "@/lib/server/positioning";

export const dynamic = "force-dynamic";

export async function GET() {
  try {
    const payload = await loadPositioning();
    return Response.json(payload, { headers: { "Cache-Control": "no-store" } });
  } catch (err) {
    const message = err instanceof Error ? err.message : "籌碼資料讀取失敗";
    return Response.json({ error: message }, { status: 502 });
  }
}
