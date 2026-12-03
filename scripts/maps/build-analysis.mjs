/**
 * Strategic statistics of every converted variant (map comparison): runs the analysis engine in Node on each variant
 * that has navigation data, writes analysis.json next to it, then refreshes the manifest (numbers only).
 *
 *   npm run maps:analysis                                 all variants (up-to-date ones are skipped)
 *   npm run maps:analysis -- --maps Ind_CoalTower --force
 *
 * Requires `npm run build:data` and the navigation files (npm run maps:build).
 */
import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { readdir, readFile, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { parseArgs } from "../game-data/lib/cli.mjs";
import { buildManifest } from "./build-manifest.mjs";
import { loadVariantSession } from "./analysis-session.mjs";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const args = parseArgs(process.argv.slice(2));
const webRoot = join(root, ".data/maps/web");
const selected = args.maps ? new Set(String(args.maps).split(",").map((id) => id.toLowerCase())) : null;
const engineDir = join(root, "dist/src/services/map-analysis");
const engineHash = createHash("sha1");
for (const file of (await readdir(engineDir)).filter((name) => name.endsWith(".js")).sort()) engineHash.update(await readFile(join(engineDir, file)));
const engineKey = engineHash.digest("hex").slice(0, 16);
const { mapStatistics } = await import(pathToFileURL(join(engineDir, "map-stats.js")).href);
const manifest = JSON.parse(await readFile(join(root, "src/data/generated/maps-manifest.json"), "utf8"));

let done = 0, skipped = 0, failed = 0;
for (const map of manifest.maps) {
  if (selected && !selected.has(map.id.toLowerCase())) continue;
  for (const variant of map.variants) {
    const dir = join(webRoot, variant.path);
    if (!existsSync(join(dir, "nav.json"))) continue;
    const out = join(dir, "analysis.json");
    const navKey = JSON.parse(await readFile(join(dir, "nav.json"), "utf8")).source?.navKey ?? null;
    const previous = existsSync(out) ? JSON.parse(await readFile(out, "utf8")) : null;
    if (!args.force && previous?.engineKey === engineKey && previous?.navKey === navKey) { skipped += 1; continue; }
    try {
      const { session } = await loadVariantSession(root, dir);
      const dimensions = variant.stats?.dimensions ?? {};
      const stats = mapStatistics(session, { tilesArea: dimensions.area ?? null, perimeter: dimensions.perimeter ?? null, width: dimensions.width ?? null, depth: dimensions.depth ?? null });
      await writeFile(out, JSON.stringify({ engineKey, navKey, generatedAt: new Date().toISOString(), ...stats }));
      done += 1;
      console.error(`${map.id} graine ${variant.seed} : ${stats.seconds.toFixed(1)} s`);
    } catch (error) {
      failed += 1;
      console.error(`${map.id} graine ${variant.seed} : ÉCHEC ${error.message}`);
    }
  }
}
await buildManifest({ root, out: join(root, "src/data/generated/maps-manifest.json"), webRoot, gameVersion: manifest.gameVersion ?? "10.3.0" });
console.error(`${done} variante(s) analysée(s), ${skipped} à jour, ${failed} échec(s).`);
process.exitCode = failed ? 1 : 0;
