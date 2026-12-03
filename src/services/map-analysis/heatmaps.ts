/**
 * Heat maps computed with the shared engine (one multi-source search each, reverse direction = time to reach the
 * sources from every node).
 *
 * - Anti-hook: from every point where a survivor can be downed, the carrying killer's real transport time to the
 *   fastest available hook (and the second one). The survivor wiggles free after `hook.wiggle_time` (× perks);
 *   Boil Over adds a share of the current progress at each carrier fall of at least its height, applied along the
 *   actual path (not as a flat multiplier). Struggling stops when the hooking starts.
 * - Basement: same with the basement hooks only.
 * - Dead zones: margin between the time a chased survivor can run before the killer closes a given lead in the open,
 *   and the time to reach the nearest exploitable resource (loop crossing). Negative margin = dead zone.
 */
import { gameConstant } from "../../data/game-constants.js";
import { nodeX, nodeY, nodeZ, type NavGraph } from "./nav-graph.js";
import { analyseLoops, hitLeadSeconds, interactionPoints, openChaseTime, type LoopClass } from "./loops.js";
import { search, tracePath } from "./pathfinding.js";
import { carrierProfile, statusMultiplier } from "./profiles.js";
import { effectiveState } from "./scenario.js";
import type { AnalysisSession, NodeValues, Point3 } from "./session.js";
import { summariseValues } from "./session.js";

export interface HookField {
  values: NodeValues;
  /** Seconds to wiggle free (with perks). */
  wiggleTime: number;
  /** Second best hook time per node (NaN when none). */
  second: Float32Array;
  hooks: { id: string; node: number; level: string | null }[];
  boilOver: boolean;
  legend: { value: number; label: string; color: [number, number, number] }[];
  assumptions: string[];
  /** Nodes where the theoretical margin is positive (free before being hooked), share of the walkable area. */
  escapeShare: number;
}

/** Hooks of the scenario usable by the killer (state "available"), with their nodes on the killer layer. */
function availableHooks(session: AnalysisSession, filter: (object: { id: string; level: string | null }) => boolean): { id: string; node: number; level: string | null }[] {
  const hooks: { id: string; node: number; level: string | null }[] = [];
  for (const object of session.scene.objects) {
    if (object.category !== "hook" || !filter(object)) continue;
    if (effectiveState(session.scenario, object) !== "available") continue;
    const node = session.meta.anchors.objects[object.id]?.killer ?? -1;
    if (node >= 0) hooks.push({ id: object.id, node, level: object.level });
  }
  return hooks;
}

/** Two-best multi-source search: best and second best time from distinct sources (reverse direction). */
function twoBest(session: AnalysisSession, layer: "killer", sources: number[], options: ReturnType<AnalysisSession["searchOptions"]>): { best: Float32Array; second: Float32Array } {
  // Simple and exact: one reverse search per source, keeping the two lowest values (hooks are few).
  const graph = session.graphs[layer];
  const best = new Float32Array(graph.nodeCount).fill(Infinity);
  const second = new Float32Array(graph.nodeCount).fill(Infinity);
  for (const node of sources) {
    const result = search(graph, [{ node }], { ...options, direction: "reverse" });
    for (let index = 0; index < graph.nodeCount; index += 1) {
      const cost = result.cost[index]!;
      if (cost < best[index]!) { second[index] = best[index]!; best[index] = cost; }
      else if (cost < second[index]!) second[index] = cost;
    }
  }
  return { best, second };
}

export function hookField(session: AnalysisSession, options: { basementOnly?: boolean; withPerks?: boolean; maxTime?: number } = {}): HookField {
  const withPerks = options.withPerks ?? true;
  const carrying = withPerks ? session.modifiers.carrying : { ...session.modifiers.carrying, carrySpeed: 1, wiggleTime: 1, dropProgressBonus: null };
  // Without perks: the same carrier (statuses kept) built without the perk modifiers.
  const neutral = withPerks ? session.profile("carrier") : carrierProfile(session.killer, { speedMultiplier: statusMultiplier(session.scenario.killer.hastePercent, session.scenario.killer.hinderedPercent) });
  const graph: NavGraph = session.graphs.killer;
  const wiggleTime = gameConstant("hook.wiggle_time") * carrying.wiggleTime;
  const basement = (object: { level: string | null }) => object.level === "basement";
  const hooks = availableHooks(session, options.basementOnly ? basement : () => true);
  const values = new Float32Array(graph.nodeCount).fill(NaN);
  const second = new Float32Array(graph.nodeCount).fill(NaN);
  const assumptions = [
    `Temps pour se libérer : ${wiggleTime.toFixed(1)} s (${gameConstant("hook.wiggle_time")} s de base${carrying.wiggleTime !== 1 ? ` × ${carrying.wiggleTime.toFixed(2)} (compétences)` : ""}) ; le gigotement s'arrête quand le tueur commence à accrocher.`,
    `Transport à ${(neutral.speed / 100).toFixed(2)} m/s sur le sol praticable du tueur (collisions, palettes et murs du scénario), sans franchir de fenêtre.`,
    "Point de départ = lieu où le survivant est ramassé ; le temps de ramassage n'est pas compté (le gigotement commence après).",
    "Crochets « disponibles » du scénario uniquement (indisponibles, détruits ou sabotés exclus).",
    "Le tueur va au crochet le plus rapide à atteindre ; une zone favorable n'est jamais une libération garantie (le tueur peut lâcher, être gêné, utiliser une compétence…).",
  ];
  if (!hooks.length) {
    return { values: summariseValues("killer", graph, values), wiggleTime, second, hooks, boilOver: false, legend: [], assumptions: [...assumptions, "Aucun crochet disponible dans le scénario."], escapeShare: 0 };
  }
  const searchOptions = session.searchOptions(neutral, options.maxTime ? { maxCost: options.maxTime } : {});
  const { best, second: secondBest } = twoBest(session, "killer", hooks.map((hook) => hook.node), searchOptions);

  // Boil Over along the real path: g(n) = progress on arrival starting from 0 at n; M(n) = product of drop factors.
  const bonus = carrying.dropProgressBonus;
  let boilOver = false;
  if (bonus) {
    boilOver = true;
    const result = search(graph, hooks.map((hook) => ({ node: hook.node })), { ...searchOptions, direction: "reverse" });
    const order = Array.from({ length: graph.nodeCount }, (_, index) => index).filter((index) => Number.isFinite(result.cost[index]!)).sort((a, b) => result.cost[a]! - result.cost[b]!);
    const progress = new Float32Array(graph.nodeCount);
    const factor = new Float32Array(graph.nodeCount).fill(1);
    for (const node of order) {
      const next = result.parent[node]!;
      if (next === -1) continue;
      const edgeTime = result.cost[node]! - result.cost[next]!;
      const via = result.via[node]!;
      const drop = via <= -2 ? graph.drops[-2 - via] : null;
      const multiplier = drop && drop.height >= bonus.minHeight ? 1 + bonus.percent / 100 : 1;
      progress[node] = (edgeTime / wiggleTime) * multiplier * factor[next]! + progress[next]!;
      factor[node] = multiplier * factor[next]!;
    }
    for (let node = 0; node < graph.nodeCount; node += 1) {
      if (!Number.isFinite(result.cost[node]!) || !graph.walkable[node]) continue;
      // Equivalent transport time: the time that would give the same progress without the perk.
      best[node] = Math.min(best[node]!, progress[node]! * wiggleTime);
    }
    assumptions.push(`Effusion : +${bonus.percent} % de la progression actuelle à chaque chute du porteur d'au moins ${(bonus.minHeight / 100).toLocaleString("fr-FR")} m, appliqué le long du trajet réel ; valeurs affichées en temps équivalent.`);
  }
  let escape = 0, counted = 0;
  for (let node = 0; node < graph.nodeCount; node += 1) {
    if (!graph.walkable[node]) continue;
    if (Number.isFinite(best[node]!)) {
      values[node] = best[node]!;
      counted += 1;
      if (best[node]! >= wiggleTime) escape += 1;
    }
    if (Number.isFinite(secondBest[node]!)) second[node] = secondBest[node]!;
  }
  const legend = [
    { value: 0, label: "0 s", color: [70, 40, 160] as [number, number, number] },
    { value: wiggleTime * 0.5, label: `${(wiggleTime * 0.5).toFixed(0)} s`, color: [60, 120, 230] as [number, number, number] },
    { value: wiggleTime - 3, label: `${(wiggleTime - 3).toFixed(0)} s`, color: [240, 200, 60] as [number, number, number] },
    { value: wiggleTime, label: `${wiggleTime.toFixed(1)} s (libération)`, color: [255, 120, 40] as [number, number, number] },
    { value: wiggleTime + 5, label: "au-delà", color: [60, 220, 120] as [number, number, number] },
  ];
  return { values: summariseValues("killer", graph, values), wiggleTime, second, hooks, boilOver, legend, assumptions, escapeShare: counted ? escape / counted : 0 };
}

/** Optimal hook, path and alternatives from one point (anti-hook « clic sur un point »). */
export function hookQuery(session: AnalysisSession, point: Point3, options: { basementOnly?: boolean } = {}) {
  const profile = session.profile("carrier");
  const graph = session.graphs.killer;
  const start = session.snap(point, "killer", 250, profile);
  if (start === -1) return null;
  const hooks = availableHooks(session, options.basementOnly ? (object) => object.level === "basement" : () => true);
  const result = search(graph, [{ node: start }], session.searchOptions(profile));
  const wiggleTime = gameConstant("hook.wiggle_time") * session.modifiers.carrying.wiggleTime;
  const ranked = hooks.map((hook) => ({ ...hook, time: result.cost[hook.node]! })).filter((hook) => Number.isFinite(hook.time)).sort((a, b) => a.time - b.time);
  const best = ranked[0];
  const path = best ? tracePath(result, best.node).filter((_, index) => index % 2 === 0).map((step) => [nodeX(graph, step.node), nodeY(graph, step.node), nodeZ(graph, step.node)] as Point3) : [];
  return {
    start: [nodeX(graph, start), nodeY(graph, start), nodeZ(graph, start)] as Point3,
    wiggleTime,
    hooks: ranked.slice(0, 5).map((hook) => ({ id: hook.id, time: hook.time, margin: wiggleTime - hook.time, level: hook.level })),
    path,
  };
}

export interface DeadZoneField {
  values: NodeValues;
  leadMetres: number;
  runTime: number;
  resources: number;
  assumptions: string[];
  shares: { dead: number; risky: number; favourable: number };
}

/**
 * Dead zones: value = (time the survivor can run in the open before the killer closes `leadMetres`) − (time to the
 * nearest exploitable crossing). Resources = crossings of structures at least `minClass` in the current scenario.
 */
export function deadZones(session: AnalysisSession, options: { leadMetres?: number; minClass?: LoopClass } = {}): DeadZoneField {
  const leadMetres = options.leadMetres ?? 10;
  const minClass = options.minClass ?? "situational";
  const survivor = session.profile("survivor");
  const killer = session.profile("killer");
  const graph = session.graphs.survivor;
  const loops = analyseLoops(session, session.scene.objects, new Map(session.scene.objects.filter((object) => object.hint).map((object) => [object.id, object.hint!])));
  const order: LoopClass[] = ["dangerous", "situational", "good", "very-good"];
  const good = new Set(loops.structures.filter((structure) => order.indexOf(structure.classWithPallets) >= order.indexOf(minClass)).flatMap((structure) => structure.interactions));
  // Prudent / custom modes are already applied through the scenario states of the interactions.
  const points = interactionPoints(session, session.scene.objects).filter((point) => good.has(point.objectId) && point.survivor && !(point.kind === "pallet" && ["destroyed", "absent"].includes(point.state)) && !(point.kind === "window" && point.state === "blocked"));
  const sources = points.flatMap((point) => [{ node: point.survivor!.from }, { node: point.survivor!.to }]);
  const runTime = openChaseTime(leadMetres * 100 / killer.speed, hitLeadSeconds(killer.speed), survivor.speed, killer.speed);
  const values = new Float32Array(graph.nodeCount).fill(NaN);
  let dead = 0, risky = 0, favourable = 0;
  if (sources.length) {
    const result = search(graph, sources, session.searchOptions(survivor, { direction: "reverse", maxCost: runTime + 10 }));
    for (let node = 0; node < graph.nodeCount; node += 1) {
      if (!graph.walkable[node] || session.appliedFor(survivor).blocked[node]) continue;
      const time = result.cost[node]!;
      const margin = Number.isFinite(time) ? runTime - time : -10;
      values[node] = margin;
      if (margin < 0) dead += 1; else if (margin < 3) risky += 1; else favourable += 1;
    }
  }
  const total = dead + risky + favourable || 1;
  return {
    values: summariseValues("survivor", graph, values),
    leadMetres,
    runTime,
    resources: points.length,
    shares: { dead: dead / total, risky: risky / total, favourable: favourable / total },
    assumptions: [
      `Avance de ${leadMetres} m sur le tueur : en terrain dégagé, il la comble en ${runTime.toFixed(1)} s (vitesses de base, portée de fente ${gameConstant("killer.attack.lunge_range")} m).`,
      `Ressources : passages des structures au moins « ${minClass === "situational" ? "situationnelles" : minClass === "good" ? "favorables" : "très favorables"} » selon l'analyse des loops, dans l'état du scénario.`,
      "Valeur = temps disponible − temps de course réel jusqu'au passage le plus proche (accessibilité, pas distance à vol d'oiseau).",
      "Le tueur est supposé derrière le survivant ; une interception par un autre chemin n'est pas évaluée ici (voir Routes de chase).",
    ],
  };
}
