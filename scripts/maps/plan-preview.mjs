/**
 * PNG preview of a seed's 2D plan (same composition and colours as the viewer), for checking a built plan.
 *
 *   node scripts/maps/plan-preview.mjs <mapId> <seed> <out.png> [--schematic]
 *
 * Requires `npm run build:data` and a plan built by scripts/maps/build-plan.mjs. Local file only (game-derived).
 */
import { existsSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import sharp from "sharp";
const root = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const m = await import(pathToFileURL(join(root, "dist/src/services/map-plan/plan.js")).href);
const [mapId, seedNumber, out] = process.argv.slice(2);
const plan = JSON.parse(readFileSync(join(root, ".data/maps/web", mapId, "plan/plan.json"), "utf8"));
const atlasImage = await sharp(join(root, ".data/maps/web", mapId, "plan/atlas.png")).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
const colorFile = plan.atlas.colors ? join(root, ".data/maps/web", mapId, "plan", plan.atlas.colors) : null;
const colorImage = colorFile && existsSync(colorFile) && !process.argv.includes("--schematic") ? await sharp(colorFile).ensureAlpha().raw().toBuffer() : null;
const seed = plan.seeds.find((s) => s.seed === Number(seedNumber));
const started = performance.now();
const composed = m.composeData(plan, { data: atlasImage.data, width: atlasImage.info.width, colors: colorImage }, seed);
const colored = m.colorizePlan(composed.data, composed.width, composed.height, { ...m.DEFAULT_PLAN_STYLE, focus: m.gridRect(plan) }, composed.colors);
// Objects as coloured dots.
const colors = { generator: [255, 210, 63], hook: [217, 217, 217], pallet: [255, 59, 59], vault: [34, 227, 255], exitGate: [76, 255, 161], hatch: [163, 92, 255], chest: [255, 140, 26], totem: [139, 220, 90], locker: [61, 139, 255], basement: [255, 59, 213], breakable: [192, 132, 87] };
for (const object of m.seedObjects(plan, seed, { playable: true })) {
  const c = colors[object.category]; if (!c) continue;
  const u = Math.round((object.position[0] - plan.bounds.minX) / plan.resolution), v = Math.round((plan.bounds.maxY - object.position[1]) / plan.resolution);
  const radius = object.category === "generator" ? 6 : 4;
  for (let dy = -radius; dy <= radius; dy++) for (let dx = -radius; dx <= radius; dx++) {
    if (dx * dx + dy * dy > radius * radius) continue;
    if (object.added && dx * dx + dy * dy < (radius - 2) ** 2) continue;
    const x = u + dx, y = v + dy; if (x < 0 || y < 0 || x >= composed.width || y >= composed.height) continue;
    const p = (y * composed.width + x) * 4; colored[p] = c[0]; colored[p + 1] = c[1]; colored[p + 2] = c[2]; colored[p + 3] = 255;
  }
}
console.log(`compose+colorize ${Math.round(performance.now() - started)} ms, ${composed.width}×${composed.height}`);
await sharp(Buffer.from(colored), { raw: { width: composed.width, height: composed.height, channels: 4 } }).png().toFile(out);
