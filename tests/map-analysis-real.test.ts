/**
 * Analyses on a real converted variant (Coal Tower, seed 1) when its navigation files exist locally
 * (.data/maps/web, not versioned). Skipped otherwise.
 */
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import test from "node:test";
import { gunzipSync } from "node:zlib";
import { decodeNavLayers } from "../src/services/map-analysis/nav-format.js";
import { runOperation } from "../src/services/map-analysis/operations.js";
import type { NavMeta } from "../src/services/map-analysis/scenario.js";
import { AnalysisSession, type SceneSummary } from "../src/services/map-analysis/session.js";
import { decodeSpanFields } from "../src/services/map-analysis/visibility.js";

const DIR = ".data/maps/web/Ind_CoalTower/seed-1/";
const available = existsSync(`${DIR}nav.bin`) && existsSync(`${DIR}vis.bin`) && existsSync(`${DIR}scene.json`);

export function loadSession(dir = DIR): AnalysisSession {
  const meta = JSON.parse(readFileSync(`${dir}nav.json`, "utf8")) as NavMeta;
  const scene = JSON.parse(readFileSync(`${dir}scene.json`, "utf8")) as { objects: SceneSummary["objects"]; potential?: { category: string; position: number[]; realized: number | null; name: string; conditions?: { candidate: string }[] }[]; levels: SceneSummary["levels"] };
  const hints = new Map<number, string>();
  for (const point of scene.potential ?? []) if (point.realized !== null) hints.set(point.realized, [point.name, ...(point.conditions ?? []).map((condition) => condition.candidate)].join(" "));
  const summary: SceneSummary = {
    objects: scene.objects.map((object, index) => ({ id: object.id, category: object.category, position: object.position, level: object.level, ...(hints.has(index) ? { hint: hints.get(index)! } : {}) })),
    potential: (scene.potential ?? []).map((point) => ({ category: point.category, position: point.position })),
    levels: scene.levels,
  };
  const session = new AnalysisSession(decodeNavLayers(gunzipSync(readFileSync(`${dir}nav.bin`))), meta, summary, { code: "k01", label: "Le piégeur", speed: 4.6 });
  const fields = decodeSpanFields(gunzipSync(readFileSync(`${dir}vis.bin`)));
  session.setOccluders(fields.get("opaque")!, fields.get("soft") ?? null);
  return session;
}

test("Coal Tower : règle parcourable cohérente avec la distance à vol d'oiseau", { skip: !available }, () => {
  const session = loadSession();
  const generators = session.scene.objects.filter((object) => object.category === "generator");
  const [a, b] = [generators[0]!, generators[1]!];
  const result = runOperation(session, "measure", { points: [a.position, b.position], mode: "survivor" }).value as { distance: number; times: Record<string, number | null>; segments: { horizontal: number }[] };
  const straight = Math.hypot(b.position[0]! - a.position[0]!, b.position[1]! - a.position[1]!);
  assert.ok(result.distance >= straight * 0.9, `parcouru ${result.distance} < vol d'oiseau ${straight}`);
  assert.ok(result.times.survivor! > 0 && result.times.killer! > 0 && result.times.carrier! > result.times.killer!);
});

test("Coal Tower : loops détectés, évalués par état de palette, critères et hypothèses fournis", { skip: !available }, () => {
  const session = loadSession();
  const analysis = runOperation(session, "loops", {}).value as import("../src/services/map-analysis/loops.js").LoopAnalysis;
  assert.ok(analysis.structures.length >= 8, `${analysis.structures.length} structures`);
  const withRing = analysis.structures.filter((structure) => structure.ring.length > 0);
  assert.ok(withRing.length >= 5, "des circuits sont trouvés");
  for (const structure of analysis.structures) {
    assert.ok(structure.criteria.length >= 3);
    for (const evaluation of structure.evaluations) {
      if (!evaluation.usable) continue;
      assert.ok(evaluation.survivorCross! > 0);
      if (evaluation.ringLength !== null) assert.ok(evaluation.ringLength > 300 && evaluation.ringLength < 15000, `circuit ${evaluation.ringLength}`);
    }
    const pallet = structure.evaluations.find((evaluation) => evaluation.state === "destroyed");
    if (pallet) assert.equal(pallet.usable, false, "palette détruite : plus d'interaction");
  }
  assert.ok(analysis.assumptions.length >= 4);
});

test("Coal Tower : anti-crochet, cave, zones mortes, 3-gen, patrouille, pouvoirs et routes", { skip: !available }, () => {
  const session = loadSession();
  const run = <T>(op: string, args: unknown) => runOperation(session, op, args).value as T;
  const hooks = run<{ hooks: unknown[]; values: { count: number; values: Float32Array }; wiggleTime: number }>("hooks", {});
  assert.ok(hooks.hooks.length > 0 && hooks.values.count > 1000);
  assert.equal(hooks.wiggleTime, 16);
  const basement = run<{ hooks: { level: string | null }[] }>("hooks", { basementOnly: true });
  assert.ok(basement.hooks.every((hook) => hook.level === "basement"));
  // Fewer hooks can only lengthen the transport (same points).
  let checked = 0;
  const basementValues = (basement as unknown as { values: { values: Float32Array } }).values.values;
  for (let node = 0; node < basementValues.length && checked < 2000; node += 37) {
    if (Number.isNaN(basementValues[node]!) || Number.isNaN(hooks.values.values[node]!)) continue;
    assert.ok(basementValues[node]! >= hooks.values.values[node]! - 1e-4);
    checked += 1;
  }
  const dead = run<{ shares: { dead: number; favourable: number } }>("deadZones", { leadMetres: 10 });
  const easier = run<{ shares: { dead: number } }>("deadZones", { leadMetres: 20 });
  assert.ok(easier.shares.dead <= dead.shares.dead, "plus d'avance = moins de zones mortes");
  const generators = run<{ generators: unknown[]; triples: { patrol: number }[] }>("generators", {});
  assert.equal(generators.triples.length, 35, "C(7,3) trios");
  assert.ok(generators.triples.every((triple, index, list) => index === 0 || triple.patrol >= list[index - 1]!.patrol));
  const gens = session.scene.objects.filter((object) => object.category === "generator");
  const tour = run<{ time: number; order: string[]; legs: { time: number }[] }>("patrol", { targets: gens.map((object) => ({ id: object.id, label: object.id, position: object.position })), objective: "fastest" });
  assert.equal(tour.order.length, 7);
  assert.ok(Math.abs(tour.time - tour.legs.reduce((sum, leg) => sum + leg.time, 0)) < 1e-6);
  const nurse = run<{ module: { status: string }; values: { count: number } }>("killerModule", { id: "nurse", point: gens[0]!.position });
  assert.equal(nurse.module.status, "partial");
  assert.ok(nurse.values.count > 0);
  const chase = run<{ routes: { firstHit: [number, number]; path: unknown[] }[] }>("chase", { survivor: gens[2]!.position, killer: gens[3]!.position, strategies: ["maxFirstHit", "nearestLoop"] });
  assert.ok(chase.routes.length >= 1 && chase.routes.every((route) => route.path.length > 1 && route.firstHit[0] <= route.firstHit[1] + 1e-6));
});

test("Coal Tower : mode marche du visualiseur sur la grille réelle (fenêtres, palettes, sol)", { skip: !available }, async () => {
  const { Walker } = await import("../src/services/map-analysis/walker.js");
  const { dynamicObstacles, defaultScenario } = await import("../src/services/map-analysis/scenario.js");
  const session = loadSession();
  const layers = runOperation(session, "walkData", {}).value as Record<"survivor" | "killer", import("../src/services/map-analysis/operations.js").WalkLayerData>;
  const walker = new Walker(layers.survivor, 980, () => null);
  // Every generator is reachable on foot: the placement lands on a walkable node of the play area.
  for (const object of session.scene.objects.filter((item) => item.category === "generator")) {
    const state = walker.place(object.position[0]!, object.position[1]!, object.position[2]!);
    assert.ok(state, `générateur ${object.id} sans sol praticable proche`);
    assert.ok(Math.hypot(state.x - object.position[0]!, state.y - object.position[1]!) < 300);
  }
  // Windows: from one side, facing the other, the vault takes the capsule across.
  const windows = session.meta.links.filter((link) => link.layer === "survivor" && link.category === "vault");
  assert.ok(windows.length > 0);
  let crossed = 0;
  for (const link of windows) {
    walker.interactions = [{ objectId: link.objectId, category: "vault", kind: "vault", label: "Sauter", from: link.from, to: link.to, duration: 0.5, result: null }];
    const [fx, fy, fz] = walker.nodePoint(link.from);
    const [tx, ty] = walker.nodePoint(link.to);
    const state = walker.place(fx, fy, fz, 60);
    if (!state) continue;
    const length = Math.hypot(tx - state.x, ty - state.y) || 1;
    const found = walker.nearby(state, (tx - state.x) / length, (ty - state.y) / length);
    if (!found) continue;
    walker.start(state, found.interaction, found.target);
    for (let frame = 0; frame < 45; frame += 1) walker.update(state, 0, 0, 1 / 60);
    if (state.action === null && Math.hypot(state.x - tx, state.y - ty) < 60) crossed += 1;
  }
  assert.ok(crossed >= windows.length * 0.8, `fenêtres franchies : ${crossed} / ${windows.length}`);
  // A dropped pallet blocks its passage for the survivor (dynamic obstacle of nav.json).
  const pallet = session.meta.dynamicObjects.find((object) => object.category === "pallet" && (object.states.down?.survivor.length ?? 0) > 0);
  if (pallet) {
    const scenario = { ...defaultScenario(session.meta.mapId, session.meta.seed), objects: { [pallet.objectId ?? pallet.id]: "dropped" as const } };
    const blocked = dynamicObstacles(session.meta, "survivor", layers.survivor.floor.length, scenario);
    assert.ok(pallet.states.down!.survivor.every((node) => blocked[node] === 1));
  }
});
