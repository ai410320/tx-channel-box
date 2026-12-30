import { readFileSync, writeFileSync } from "fs";
import { join } from "path";
import { gunzipSync, gzipSync } from "zlib";
import { refreshBarSnapshot } from "../lib/snapshotRefresh";
import type { BarSnapshot } from "../lib/server/snapshot";

async function main(): Promise<void> {
  const path = join(process.cwd(), "data", "tx-bars-snapshot.json.gz");
  const prior = JSON.parse(gunzipSync(readFileSync(path)).toString("utf8")) as BarSnapshot;
  const result = await refreshBarSnapshot(prior);
  for (const note of result.notes) console.log(note);
  if (!result.changed) {
    console.log(`snapshot unchanged through ${result.snapshot.savedThrough}`);
    return;
  }
  const packed = gzipSync(Buffer.from(JSON.stringify(result.snapshot)), { level: 9 });
  writeFileSync(path, packed);
  const dates = Object.keys(result.snapshot.days).sort();
  console.log(`wrote ${path} savedThrough ${result.snapshot.savedThrough} days ${dates[0]}..${dates.at(-1)} bytes ${packed.length}`);
}

main().catch((err: unknown) => {
  console.error(err instanceof Error ? err.message : err);
  process.exit(1);
});
