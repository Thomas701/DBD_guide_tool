/**
 * Advanced statistics of a variant. Objective measures (areas, densities, lengths, travel times) are kept apart from
 * estimated strategic indicators (dead zones, loop classes, catch times), which depend on the documented assumptions.
 */
import { analyseGenerators } from "./generators.js";
import { deadZones, hookField } from "./heatmaps.js";
import { analyseLoops } from "./loops.js";
import { nodeX, nodeY } from "./nav-graph.js";
import { search } from "./pathfinding.js";
import type { AnalysisSession } from "./session.js";

export interface StatEntry {
  id: string;
  label: string;
  value: number | null;
  unit: string;
  kind: "objective" | "estimated";
  note?: string;
}

export interface MapStatistics {
  entries: StatEntry[];
  levels: { id: string; label: string; area: number }[];
  seconds: number;
}

/** Deterministic pseudo-random generator (same samples on every run). */
function random(seed: number): () => number {
  let state = seed >>> 0;
  return () => { state = (state * 1664525 + 1013904223) >>> 0; return state / 4294967296; };
}

export function mapStatistics(session: AnalysisSession, options: { tilesArea?: number | null; perimeter?: number | null; width?: number | null; depth?: number | null } = {}): MapStatistics {
  const started = Date.now();
  const graph = session.graphs.survivor;
  const cellArea = (graph.spec.cellSize / 100) ** 2;
  const survivor = session.profile("survivor");
  let walkable = 0;
  const levelArea = new Map<string, number>();
  for (let node = 0; node < graph.nodeCount; node += 1) {
    if (!graph.walkable[node] || graph.component[node]! < 0) continue;
    walkable += 1;
    const z = graph.spans.floor[node]!;
    const level = session.scene.levels.find((item) => (item.minZ === null || z >= item.minZ) && (item.maxZ === null || z < item.maxZ));
    if (level) levelArea.set(level.id, (levelArea.get(level.id) ?? 0) + cellArea);
  }
  const walkableArea = session.meta.stats.survivor.mainComponentArea || walkable * cellArea;
  const per1000 = (count: number) => (walkableArea ? (count / walkableArea) * 1000 : null);
  const count = (category: string) => session.scene.objects.filter((object) => object.category === category).length;

  const loops = analyseLoops(session, session.scene.objects, new Map(session.scene.objects.filter((object) => object.hint).map((object) => [object.id, object.hint!])));
  const rings = loops.structures.map((structure) => structure.evaluations[0]?.ringLength).filter((value): value is number => typeof value === "number");
  const neighbours = loops.structures.map((structure) => structure.nearestStructure?.time).filter((value): value is number => typeof value === "number");
  const dead = deadZones(session, { leadMetres: 10 });
  const hooks = hookField(session);
  const hookTimes = [...hooks.values.values].filter((value) => !Number.isNaN(value));
  const basement = hookField(session, { basementOnly: true });
  const basementTimes = [...basement.values.values].filter((value) => !Number.isNaN(value));
  const generators = analyseGenerators(session);
  const mean = (values: number[]) => (values.length ? values.reduce((sum, value) => sum + value, 0) / values.length : null);

  // Movement complexity: travelled / straight distance between random walkable points of the main area.
  const rng = random(42);
  const main = new Map<number, number>();
  for (let node = 0; node < graph.nodeCount; node += 1) if (graph.walkable[node]) main.set(graph.component[node]!, (main.get(graph.component[node]!) ?? 0) + 1);
  const mainComponent = [...main.entries()].sort((a, b) => b[1] - a[1])[0]?.[0] ?? 0;
  const candidates: number[] = [];
  for (let node = 0; node < graph.nodeCount; node += 7) if (graph.walkable[node] && graph.component[node] === mainComponent) candidates.push(node);
  const ratios: number[] = [];
  for (let sample = 0; sample < 12 && candidates.length > 2; sample += 1) {
    const from = candidates[Math.floor(rng() * candidates.length)]!;
    const result = search(graph, [{ node: from }], session.searchOptions(survivor, { maxCost: 40 }));
    for (let pick = 0; pick < 8; pick += 1) {
      const to = candidates[Math.floor(rng() * candidates.length)]!;
      const straight = Math.hypot(nodeX(graph, to) - nodeX(graph, from), nodeY(graph, to) - nodeY(graph, from));
      const time = result.cost[to]!;
      if (straight > 1500 && Number.isFinite(time)) ratios.push((time * survivor.speed) / straight);
    }
  }
  // Hidden areas: share of hidden survivor floors within 20 m of 10 sample points (eyes 1.6 m).
  let hidden: number | null = null;
  if (session.occluders.opaque) {
    const shares: number[] = [];
    for (let sample = 0; sample < 10 && candidates.length; sample += 1) {
      const node = candidates[Math.floor(rng() * candidates.length)]!;
      const view = session.viewshed(session.nodePoint("survivor", node), 160, 100, 2000);
      let seen = 0, total = 0;
      for (const value of view.values) { if (Number.isNaN(value)) continue; total += 1; if (value === 1) seen += 1; }
      if (total) shares.push(1 - seen / total);
    }
    hidden = mean(shares);
  }
  const tilesArea = options.tilesArea ?? null;
  const entries: StatEntry[] = [
    { id: "walkableArea", label: "Superficie praticable (zone principale)", value: walkableArea, unit: "m²", kind: "objective" },
    { id: "tilesArea", label: "Superficie des tuiles", value: tilesArea, unit: "m²", kind: "objective" },
    { id: "obstacleArea", label: "Surface occupée par les obstacles (tuiles − praticable)", value: tilesArea !== null ? Math.max(0, tilesArea - walkableArea) : null, unit: "m²", kind: "objective", note: "Inclut les zones hors de portée de la capsule (bords de murs)." },
    { id: "perimeter", label: "Périmètre", value: options.perimeter ?? null, unit: "m", kind: "objective" },
    { id: "width", label: "Dimensions (largeur)", value: options.width ?? null, unit: "m", kind: "objective" },
    { id: "depth", label: "Dimensions (profondeur)", value: options.depth ?? null, unit: "m", kind: "objective" },
    { id: "windowDensity", label: "Fenêtres pour 1 000 m²", value: per1000(count("vault")), unit: "", kind: "objective" },
    { id: "palletDensity", label: "Palettes pour 1 000 m²", value: per1000(count("pallet")), unit: "", kind: "objective" },
    { id: "hookDensity", label: "Crochets pour 1 000 m²", value: per1000(count("hook")), unit: "", kind: "objective" },
    { id: "lockerDensity", label: "Casiers pour 1 000 m²", value: per1000(count("locker")), unit: "", kind: "objective" },
    { id: "structureDistance", label: "Course moyenne vers la structure voisine", value: mean(neighbours), unit: "s", kind: "objective" },
    { id: "loopLength", label: "Longueur moyenne des circuits", value: mean(rings) !== null ? mean(rings)! / 100 : null, unit: "m", kind: "objective" },
    { id: "loopCount", label: "Structures avec circuit", value: rings.length, unit: "", kind: "objective" },
    { id: "hookTime", label: "Transport moyen jusqu'au crochet le plus proche", value: mean(hookTimes), unit: "s", kind: "objective" },
    { id: "basementShare", label: "Surface à moins de 16 s d'un crochet de la cave", value: basementTimes.length ? (basementTimes.filter((value) => value < basement.wiggleTime).length / Math.max(1, hookTimes.length)) * 100 : null, unit: "%", kind: "objective" },
    { id: "patrolTime", label: "Patrouille du trio de générateurs le plus serré", value: generators.triples[0]?.patrol ?? null, unit: "s", kind: "objective" },
    { id: "complexity", label: "Complexité des déplacements (distance parcourue / vol d'oiseau)", value: mean(ratios), unit: "×", kind: "objective" },
    { id: "hiddenShare", label: "Proportion de sol masqué (20 m autour de points tirés au hasard)", value: hidden !== null ? hidden * 100 : null, unit: "%", kind: "objective" },
    { id: "deadShare", label: "Zones mortes (avance de 10 m)", value: dead.shares.dead * 100, unit: "%", kind: "estimated", note: "Dépend des hypothèses de l'outil Zones mortes." },
    { id: "favourableShare", label: "Zones favorables (avance de 10 m)", value: dead.shares.favourable * 100, unit: "%", kind: "estimated" },
    { id: "goodLoops", label: "Structures favorables ou mieux (avec palettes)", value: loops.structures.filter((structure) => structure.classWithPallets === "good" || structure.classWithPallets === "very-good").length, unit: "", kind: "estimated" },
    { id: "palletDependent", label: "Structures dépendantes d'une palette", value: loops.structures.filter((structure) => structure.palletDependent).length, unit: "", kind: "estimated" },
  ];
  return {
    entries,
    levels: session.scene.levels.map((level) => ({ id: level.id, label: level.label, area: Math.round(levelArea.get(level.id) ?? 0) })),
    seconds: (Date.now() - started) / 1000,
  };
}
