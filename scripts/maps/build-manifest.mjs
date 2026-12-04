#!/usr/bin/env node
/**
 * Builds the central map manifest consumed by the site (src/data/generated/maps-manifest.json).
 *
 * Inputs (all local, read-only):
 *   - ProceduralMaps DataTable export (map list, realm, display order, DLC/licence flags)
 *   - localized names (.data/maps/raw/_names.<lang>.json, from `dbd-extractor localize`)
 *   - map icons (.data/maps/raw/_icons, from `dbd-extractor export-assets`)
 *   - built variants (.data/maps/web/<mapId>/seed-<n>/scene.json, from build-map.mjs)
 *   - published 2D plans (public/map-plans/<mapId>/plan.json, from build-plan.mjs + publish-plans.mjs)
 *
 * The manifest only holds metadata and measured statistics. Proprietary files (geometry, textures, icons) stay
 * in .data/maps/web and are served by the dev server or by an asset host configured with VITE_MAP_ASSETS_URL.
 */
import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdir, readdir, readFile, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import sharp from "sharp";
import { parseArgs } from "../game-data/lib/cli.mjs";

export const MANIFEST_SCHEMA_VERSION = 1;

export async function buildManifest({ root, out, webRoot, gameVersion, docs = join(root, "docs/maps/MAPS.md") }) {
  const proceduralMaps = JSON.parse(await readFile(join(root, ".data/game-extract", gameVersion, "json/DeadByDaylight/Content/Data/ProceduralMaps.json"), "utf8"));
  const rows = Object.values(proceduralMaps.find((entry) => entry.Rows).Rows);
  const names = { fr: await readJson(join(root, ".data/maps/raw/_names.fr.json")), en: await readJson(join(root, ".data/maps/raw/_names.en.json")) };
  const files = (await readFile(join(root, ".data/game-extract", gameVersion, "all-files.txt"), "utf8")).split(/\r?\n/);
  const levelPackages = new Map(files.filter((file) => /\/ProceduralLevelGeneration\/TiledMaps\/Completed\/[^/]+\/[^/]+\.uasset$/i.test(file)).map((file) => [file.split("/").pop().replace(".uasset", "").toLowerCase(), file.replace(".uasset", "")]));
  const icons = await listFiles(join(root, ".data/maps/raw/_icons"), ".webp");
  await mkdir(join(webRoot, "_thumbnails"), { recursive: true });

  const text = (field, lang) => names[lang]?.[`${field.Namespace}::${field.Key}`] ?? null;
  const maps = [];
  for (const row of rows) {
    const id = row.MapId;
    const thumbnailName = row.ThumbnailPath.split("/").pop().replace(/\.png$/i, "").toLowerCase();
    const icon = icons.find((file) => file.split(/[\\/]/).pop().replace(/\.webp$/i, "").toLowerCase() === thumbnailName);
    let thumbnail = null;
    if (icon) {
      thumbnail = `_thumbnails/${id}.webp`;
      const target = join(webRoot, thumbnail);
      if (!existsSync(target)) await sharp(icon).resize({ width: 384, withoutEnlargement: true }).webp({ quality: 80 }).toFile(target);
    }
    // Icon published with the site (scripts/maps/publish-plans.mjs): path relative to the site root.
    if (existsSync(join(root, "public/map-thumbnails", `${id}.webp`))) thumbnail = `map-thumbnails/${id}.webp`;
    const variants = await readVariants(join(webRoot, id));
    const coverage = Math.max(0, ...variants.map((variant) => variant.stats.coverage?.ratio ?? 0));
    maps.push({
      id,
      name: { fr: text(row.Name, "fr"), en: text(row.Name, "en") },
      realm: { fr: text(row.ThemeName, "fr"), en: text(row.ThemeName, "en") },
      sortingIndex: row.SortingIndex,
      dlc: row.DlcIDString !== "0" ? row.DlcIDString : null,
      licensed: row.IsLicensed === true,
      package: levelPackages.get(id.toLowerCase()) ?? null,
      thumbnail,
      // Raw ProceduralMaps limits (the meaning of "BookShelves" is not documented by the game: kept under its own name).
      generationLimits: { hooks: [row.HookMinCount, row.HookMaxCount], bookShelves: [row.BookShelvesMinCount, row.BookShelvesMaxCount] },
      layout: variants.length ? (coverage >= 0.6 ? "interior" : coverage >= 0.3 ? "mixed" : "exterior") : null,
      multiFloor: variants.some((variant) => variant.levels.filter((level) => level.id !== "basement" && level.objects >= 3).length > 1),
      hasBasement: variants.some((variant) => variant.levels.some((level) => level.id === "basement")),
      status: variants.length ? "available" : levelPackages.has(id.toLowerCase()) ? "not-exported" : "no-level-package",
      variants,
      plan: await readPlan(join(root, "public/map-plans", id)),
    });
  }
  maps.sort((a, b) => (a.realm.fr ?? "").localeCompare(b.realm.fr ?? "", "fr") || a.sortingIndex - b.sortingIndex || a.id.localeCompare(b.id));
  const manifest = {
    schemaVersion: MANIFEST_SCHEMA_VERSION,
    gameVersion,
    generatedAt: new Date().toISOString().slice(0, 10),
    assetsNotice: "Les illustrations des maps proviennent de Dead by Daylight (© Behaviour Interactive). Les modèles et textures 3D ne sont pas publiés avec le site.",
    maps,
  };
  await mkdir(resolve(out, ".."), { recursive: true });
  await writeFile(out, `${JSON.stringify(manifest, null, 2)}\n`);
  if (docs) await writeFile(docs, renderMapList(manifest));
  return manifest;
}

const STATUS = { available: "Convertie", "not-exported": "Non convertie", "no-level-package": "Sans niveau procédural" };
const LAYOUT = { interior: "Intérieur", mixed: "Mixte", exterior: "Extérieur" };

const pair = (stats, id) => (stats ? `${stats.counts[id] ?? 0}${stats.potential ? ` / ${stats.potential.counts[id] ?? 0}` : ""}` : "—");

/** Markdown list of every map with its status and the key statistics of its first variant. */
export function renderMapList(manifest) {
  const metres = (value) => (value === null || value === undefined ? "—" : `${String(value).replace(".", ",")} m`);
  const lines = [
    `# Liste des maps · Dead by Daylight ${manifest.gameVersion}`,
    "",
    "Fichier généré par `scripts/maps/build-manifest.mjs`. Statistiques de la première variante convertie ; le détail de chaque variante est dans l'onglet « Map ».",
    "",
    `${manifest.maps.length} maps · ${manifest.maps.filter((map) => map.status === "available").length} converties · ${manifest.maps.reduce((sum, map) => sum + map.variants.length, 0)} variantes.`,
    "",
    "Colonnes Gén. / Casiers / Palettes / Fenêtres : présents / emplacements possibles. ⚠️ : l'export n'a pas placé 7 générateurs (distances entre générateurs non représentatives) ; ◐ : moins de 90 % des objets reliés à un emplacement.",
    "",
    "| Royaume | Map | Identifiant | État | Graines | Type | Niveaux | Gén. | Casiers | Palettes | Fenêtres | Périmètre | Dist. moy. gén. | Alertes |",
    "| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |",
  ];
  for (const map of manifest.maps) {
    const variant = map.variants[0];
    const stats = variant?.stats;
    const name = (map.name.fr ?? map.id).startsWith("@") ? map.id : map.name.fr ?? map.id;
    const cells = [
      map.realm.fr ?? "—", name, `\`${map.id}\``, STATUS[map.status], map.variants.map((item) => item.seed).join(", ") || "—",
      map.layout ? LAYOUT[map.layout] : "—", variant ? variant.levels.map((level) => level.label).join(", ") : "—",
      pair(stats, "generator"), pair(stats, "locker"), pair(stats, "pallet"), pair(stats, "vault"),
      metres(stats?.dimensions?.perimeter), metres(stats?.generators?.meanPairwise),
      map.variants.map((item) => `${item.stats.counts.generator === 7 ? "" : "⚠️"}${item.stats.potential && item.stats.potential.linkedObjects / Math.max(1, item.stats.potential.totalObjects) < 0.9 ? "◐" : ""}`).filter(Boolean).join(" ") || "—",
    ];
    lines.push(`| ${cells.join(" | ")} |`);
  }
  return `${lines.join("\n")}\n`;
}

async function readVariants(mapDirectory) {
  if (!existsSync(mapDirectory)) return [];
  const variants = [];
  for (const entry of (await readdir(mapDirectory, { withFileTypes: true })).filter((item) => item.isDirectory() && /^seed-\d+$/.test(item.name))) {
    const scenePath = join(mapDirectory, entry.name, "scene.json");
    if (!existsSync(scenePath)) continue;
    const scene = JSON.parse(await readFile(scenePath, "utf8"));
    // Strategic statistics (scripts/maps/build-analysis.mjs): numbers only, no proprietary geometry.
    const analysisPath = join(mapDirectory, entry.name, "analysis.json");
    const analysis = existsSync(analysisPath) ? JSON.parse(await readFile(analysisPath, "utf8")) : null;
    variants.push({
      seed: scene.seed,
      path: `${scene.mapId}/${entry.name}/`,
      levels: scene.stats.levels,
      stats: scene.stats,
      counts: scene.counts,
      sizes: scene.sizes,
      ...(existsSync(join(mapDirectory, entry.name, "nav.json")) ? { navigation: true } : {}),
      ...(analysis ? { strategy: Object.fromEntries(analysis.entries.map((item) => [item.id, item.value === null ? null : Math.round(item.value * 100) / 100])) } : {}),
    });
  }
  return variants.sort((a, b) => a.seed - b.seed);
}

/** Summary of a published 2D plan; `version` (content hash) is appended to its URLs so caches never mix two builds. */
async function readPlan(directory) {
  const planPath = join(directory, "plan.json");
  const atlasPath = join(directory, "atlas.png");
  if (!existsSync(planPath) || !existsSync(atlasPath)) return null;
  const [planText, atlas] = await Promise.all([readFile(planPath), readFile(atlasPath)]);
  const plan = JSON.parse(planText.toString("utf8"));
  // Colours of the map (optional): part of the version too, so that a colour-only change refreshes the caches.
  const colorsPath = plan.atlas.colors ? join(directory, plan.atlas.colors) : null;
  const colors = colorsPath && existsSync(colorsPath) ? await readFile(colorsPath) : Buffer.alloc(0);
  return {
    version: createHash("sha256").update(planText).update(atlas).update(colors).digest("hex").slice(0, 12),
    seeds: plan.summary.seeds,
    playableBefore: plan.summary.playableBefore,
    playableAfter: plan.summary.playableAfter,
    potential: Object.fromEntries(Object.entries(plan.summary.potential).map(([category, points]) => [category, points.length])),
    bytes: planText.length + atlas.length + colors.length,
  };
}

async function readJson(file) {
  return existsSync(file) ? JSON.parse(await readFile(file, "utf8")) : {};
}

async function listFiles(directory, extension) {
  if (!existsSync(directory)) return [];
  const entries = await readdir(directory, { withFileTypes: true, recursive: true });
  return entries.filter((entry) => entry.isFile() && entry.name.endsWith(extension)).map((entry) => join(entry.parentPath ?? entry.path, entry.name));
}

if (process.argv[1]?.endsWith("build-manifest.mjs")) {
  const args = parseArgs(process.argv.slice(2));
  const root = resolve(args.root ?? ".");
  const manifest = await buildManifest({
    root,
    out: resolve(args.out ?? join(root, "src/data/generated/maps-manifest.json")),
    webRoot: resolve(args.web ?? join(root, ".data/maps/web")),
    gameVersion: args.version ?? "10.3.0",
  });
  const available = manifest.maps.filter((map) => map.status === "available").length;
  console.error(`${manifest.maps.length} maps, ${available} with variants -> ${args.out ?? "src/data/generated/maps-manifest.json"}`);
}
