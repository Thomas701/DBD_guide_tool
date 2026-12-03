/**
 * Loads the analysis session of a converted variant in Node (same engine as the browser worker, compiled by
 * `npm run build:data`).
 */
import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { gunzipSync } from "node:zlib";

export async function loadVariantSession(root, variantDir, killer = { code: "k01", label: "Le piégeur", speed: 4.6 }) {
  const engine = join(root, "dist/src/services/map-analysis");
  if (!existsSync(join(engine, "session.js"))) throw new Error("Moteur d'analyse non compilé : lancez `npm run build:data`.");
  const load = (name) => import(pathToFileURL(join(engine, name)).href);
  const [{ decodeNavLayers }, { AnalysisSession }, { decodeSpanFields }] = await Promise.all([load("nav-format.js"), load("session.js"), load("visibility.js")]);
  const [nav, meta, scene, vis] = await Promise.all([
    readFile(join(variantDir, "nav.bin")),
    readFile(join(variantDir, "nav.json"), "utf8").then(JSON.parse),
    readFile(join(variantDir, "scene.json"), "utf8").then(JSON.parse),
    existsSync(join(variantDir, "vis.bin")) ? readFile(join(variantDir, "vis.bin")) : null,
  ]);
  const hints = new Map();
  for (const point of scene.potential ?? []) {
    if (point.realized === null || point.realized === undefined) continue;
    hints.set(point.realized, [point.name, ...(point.conditions ?? []).map((condition) => condition.candidate), ...(point.candidates ?? [])].join(" "));
  }
  const summary = {
    objects: scene.objects.map((object, index) => ({ id: object.id, category: object.category, position: object.position, level: object.level, hint: [object.actorClass, hints.get(index) ?? ""].join(" ") })),
    potential: (scene.potential ?? []).map((point) => ({ category: point.category, position: point.position })),
    levels: scene.levels,
  };
  const session = new AnalysisSession(decodeNavLayers(gunzipSync(nav)), meta, summary, killer);
  if (vis) {
    const fields = decodeSpanFields(gunzipSync(vis));
    session.setOccluders(fields.get("opaque"), fields.get("soft") ?? null);
  }
  return { session, scene, meta };
}
