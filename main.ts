// main.ts — Token launch radar entrypoint.
//
// Reads the sealed snapshot, fits the model, writes the board, the
// dashboard's data, and the dossier. Standard library only, deterministic:
// the same snapshot bytes always produce the same output bytes.
//
//   mkdir -p out && MAKEFUN_OUTPUT_DIR=out node main.ts --input ../input/snapshot.json
//
// In the grader the snapshot is /input/snapshot.json and the output is /output.

import { copyFileSync, existsSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { buildDossier } from "./vendor/makefun-board.ts";
import { buildBoard } from "./lib/model.ts";
import type { Snapshot } from "./lib/model.ts";

const TEXT_MAX_BYTES = 65536;

function arg(name: string): string | null {
  const at = process.argv.indexOf(`--${name}`);
  if (at >= 0 && at + 1 < process.argv.length) return process.argv[at + 1]!;
  const withEquals = process.argv.find((a) => a.startsWith(`--${name}=`));
  if (withEquals) return withEquals.slice(name.length + 3);
  return null;
}

const inputFile = arg("input") ?? "/input/snapshot.json";
const out = arg("output") ?? process.env.MAKEFUN_OUTPUT_DIR ?? "/output";

const raw = readFileSync(inputFile, "utf8");
const parsed = JSON.parse(raw) as {
  as_of: string;
  floor_usd: number;
  protocols: Snapshot["protocols"];
  watchlist: string[];
};
const snap: Snapshot = {
  asOf: parsed.as_of,
  floorUsd: parsed.floor_usd,
  protocols: parsed.protocols,
  watchlist: parsed.watchlist,
};

if (!Array.isArray(snap.protocols) || snap.protocols.length === 0) throw new Error("snapshot holds no protocols");
if (!Array.isArray(snap.watchlist) || snap.watchlist.length === 0) throw new Error("snapshot holds no watchlist");

const { rows, meta } = buildBoard(snap);

// Gate shape, checked here so a bad build fails loudly instead of at the gate.
if (rows.length < 100) throw new Error(`board holds ${rows.length} rows, under the 100 minimum`);
if (meta.watchlistCovered !== meta.watchlistSize) {
  throw new Error(`watchlist coverage ${meta.watchlistCovered}/${meta.watchlistSize}`);
}
for (let i = 0; i < rows.length; i++) {
  const r = rows[i]!;
  if (r.rank !== i + 1) throw new Error(`rank break at ${r.slug}`);
  if (i > 0 && r.implied_value_usd > rows[i - 1]!.implied_value_usd) {
    throw new Error(`implied value rises at rank ${r.rank}`);
  }
  if (r.farm_steps.length < 3 || r.farm_steps.length > 12) {
    throw new Error(`farm_steps count ${r.farm_steps.length} at ${r.slug}`);
  }
  for (const s of r.farm_steps) {
    const t = s.trim();
    if (t.length < 20 || t.length > 600) throw new Error(`farm step length ${t.length} at ${r.slug}`);
  }
}

mkdirSync(out, { recursive: true });
writeFileSync(join(out, "board.json"), `${JSON.stringify({ meta, rows })}\n`);
writeFileSync(join(out, "data.js"), `window.RADAR = ${JSON.stringify({ meta, rows })};\n`);

function copyDir(src: string, dest: string): void {
  mkdirSync(dest, { recursive: true });
  for (const name of readdirSync(src).sort()) {
    const from = join(src, name);
    if (!statSync(from).isFile()) continue;
    copyFileSync(from, join(dest, name));
  }
}

const root = new URL(".", import.meta.url).pathname;
const dashSrc = join(root, "dashboard");
const shotsSrc = join(root, "screenshots");
if (!existsSync(join(dashSrc, "index.html"))) throw new Error("dashboard/index.html missing");
if (!existsSync(shotsSrc)) throw new Error("screenshots/ missing");
copyDir(dashSrc, join(out, "dashboard"));
copyDir(shotsSrc, join(out, "screenshots"));

writeFileSync(
  join(out, "dossier.json"),
  buildDossier(out, {
    text_max_bytes: TEXT_MAX_BYTES,
    screenshots: { max: 4, max_bytes: 524288 },
    dashboard: { max_files: 400, max_bytes: 4194304 },
  }),
);

console.log(
  JSON.stringify(
    {
      rows: rows.length,
      watchlist: `${meta.watchlistCovered}/${meta.watchlistSize}`,
      huber: `log10(mcap) = ${meta.huberA} + ${meta.huberB} log10(tvl), n=${meta.huberN}, residSd=${meta.residSdDex} dex`,
      catBlendKept: meta.catBlendKept,
      growthInValueKept: meta.growthInValueKept,
      growthInOddsKept: meta.growthInOddsKept,
      oddsAucRandom: meta.oddsAucRandom,
      oddsBrierRandom: meta.oddsBrierRandom,
      oddsAucTime: meta.oddsAucTime,
      oddsBrierTime: meta.oddsBrierTime,
      placeboAucRandom: meta.placeboAucRandom,
      verdicts: meta.verdictCounts,
      top: rows.slice(0, 3).map((r) => `${r.slug} $${r.implied_value_usd.toLocaleString("en-US")}`),
    },
    null,
    2,
  ),
);
