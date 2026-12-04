#!/usr/bin/env node
/**
 * Copies the built 2D plans (.data/maps/web/<Map>/plan/) into public/map-plans/<Map>/ and the map icons
 * (.data/maps/web/_thumbnails/<Map>.webp, 384 px) into public/map-thumbnails/: the only map files published with
 * the site. Then refresh the manifest.
 *
 *   node scripts/maps/publish-plans.mjs [--maps Mtr_Level_1,…]
 *
 * A plan holds no texture, no model and no game illustration: schematic sprites drawn by the tool from the
 * collision used for movement, one flat average colour per material (colors.png), and the placements of
 * pre-generated seeds (docs/maps/HOSTING.md). The 3D files (geometry, textures) stay in .data/maps/web (local only).
 */
import { existsSync } from "node:fs";
import { copyFile, mkdir, readdir, readFile, rm } from "node:fs/promises";
import { join, resolve } from "node:path";
import { parseArgs } from "../game-data/lib/cli.mjs";

const FILES = ["plan.json", "atlas.png"];

export async function publishPlans({ root, maps = null }) {
  const webRoot = join(root, ".data/maps/web");
  const target = join(root, "public/map-plans");
  const ids = maps ?? (existsSync(webRoot) ? (await readdir(webRoot, { withFileTypes: true })).filter((entry) => entry.isDirectory() && existsSync(join(webRoot, entry.name, "plan/plan.json"))).map((entry) => entry.name) : []);
  const published = [];
  for (const id of ids) {
    const source = join(webRoot, id, "plan");
    if (!FILES.every((file) => existsSync(join(source, file)))) throw new Error(`Plan incomplet pour ${id} (lancez scripts/maps/build-plan.mjs).`);
    const plan = JSON.parse(await readFile(join(source, "plan.json"), "utf8"));
    if (plan.mapId !== id) throw new Error(`Plan de ${plan.mapId} trouvé dans le dossier de ${id}.`);
    await rm(join(target, id), { recursive: true, force: true });
    await mkdir(join(target, id), { recursive: true });
    for (const file of FILES) await copyFile(join(source, file), join(target, id, file));
    if (plan.atlas.colors) {
      if (!existsSync(join(source, plan.atlas.colors))) throw new Error(`Couleurs du plan absentes pour ${id}.`);
      await copyFile(join(source, plan.atlas.colors), join(target, id, plan.atlas.colors));
    }
    published.push(id);
  }
  // Map icons, published like the perk and killer icons of the site (validated by the project owner, 2026-12-04).
  const thumbnails = join(webRoot, "_thumbnails");
  if (existsSync(thumbnails)) {
    await mkdir(join(root, "public/map-thumbnails"), { recursive: true });
    for (const file of (await readdir(thumbnails)).filter((name) => name.endsWith(".webp") && (!maps || maps.includes(name.replace(/\.webp$/, ""))))) {
      await copyFile(join(thumbnails, file), join(root, "public/map-thumbnails", file));
    }
  }
  return published;
}

if (process.argv[1]?.endsWith("publish-plans.mjs")) {
  const args = parseArgs(process.argv.slice(2));
  const root = resolve(args.root ?? ".");
  const published = await publishPlans({ root, maps: args.maps ? String(args.maps).split(",").filter(Boolean) : null });
  console.error(`${published.length} plan(s) publiés dans public/map-plans. Relancez scripts/maps/build-manifest.mjs pour mettre à jour le manifeste.`);
}
