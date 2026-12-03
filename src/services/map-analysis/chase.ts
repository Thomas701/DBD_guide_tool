/**
 * Chase route calculator. Not a plain shortest path: the killer's own fastest arrival is computed everywhere, so a
 * route is judged by the lead it keeps (interceptions, killer shortcuts) and by what the destination offers.
 *
 *   Ts(n) = survivor's fastest time from its start, Tk(n) = killer's fastest time from its start (both with the
 *   scenario: pallets, windows, walls, perks, statuses). Lead at n: L(n) = Tk(n) − Ts(n).
 *   A route is intercepted where L drops under the hit lead (lunge range / killer speed).
 *   At a structure reached with lead L, the lap simulation of loops.ts gives the time before the first hit.
 * Strategies rank the same candidate set with different objectives; every result lists its assumptions.
 */
import { gameConstant } from "../../data/game-constants.js";
import { hookField } from "./heatmaps.js";
import { analyseLoops, hitLeadSeconds, interactionPoints, leadAfterHit, openChaseTime, simulateLaps, type LoopClass, type LoopStructure } from "./loops.js";
import { nodeX, nodeY, nodeZ } from "./nav-graph.js";
import { search, tracePath } from "./pathfinding.js";
import type { AnalysisSession, Point3 } from "./session.js";

export type ChaseStrategy =
  | "maxFirstHit" | "maxDown" | "savePallets" | "preferWindows" | "nearestLoop" | "bestLoop"
  | "breakSight" | "chain" | "avoidDead" | "awayFromGenerators" | "avoidBasement" | "endFavourable";

export const STRATEGY_LABELS: Record<ChaseStrategy, string> = {
  maxFirstHit: "Maximiser le temps avant d'être touché",
  maxDown: "Maximiser le temps avant d'être mis au sol",
  savePallets: "Économiser les palettes",
  preferWindows: "Privilégier les fenêtres",
  nearestLoop: "Rejoindre le loop le plus proche",
  bestLoop: "Rejoindre le loop le plus intéressant",
  breakSight: "Casser rapidement la ligne de vue",
  chain: "Enchaîner plusieurs structures",
  avoidDead: "Éviter les zones mortes",
  awayFromGenerators: "Éloigner le tueur des générateurs",
  avoidBasement: "Éviter la cave",
  endFavourable: "Terminer dans une zone favorable à la lutte",
};

export interface ChaseRoute {
  strategy: ChaseStrategy;
  rank: number;
  structureId: string | null;
  structureLabel: string;
  loopClass: LoopClass | null;
  path: Point3[];
  killerPath: Point3[];
  /** Points of the route where the killer can catch up (lead under the hit lead + 1 s). */
  danger: Point3[];
  distance: number;
  travelTime: number;
  arrivalLead: number;
  /** Seconds before the first hit / before being downed, for the given lead uncertainty (low, high). */
  firstHit: [number, number];
  down: [number, number] | null;
  resources: string[];
  interactions: string[];
  risks: string[];
  reasons: string[];
  next?: { structureLabel: string; time: number } | null;
}

export interface ChaseResult {
  routes: ChaseRoute[];
  openRun: number;
  assumptions: string[];
  survivorStart: Point3;
  killerStart: Point3;
}

interface Candidate {
  structure: LoopStructure;
  node: number;
  objectId: string;
  travel: number;
  lead: number;
  minLead: number;
  path: number[];
}

export function chaseRoutes(session: AnalysisSession, survivorPoint: Point3, killerPoint: Point3, strategies: readonly ChaseStrategy[]): ChaseResult {
  const survivor = session.profile("survivor");
  const killer = session.profile("killer");
  const sGraph = session.graphs.survivor;
  const kGraph = session.graphs.killer;
  const sStart = session.snap(survivorPoint, "survivor", 250, survivor);
  const kStart = session.snap(killerPoint, "killer", 250, killer);
  if (sStart === -1 || kStart === -1) throw new Error("Position du survivant ou du tueur hors du sol praticable.");
  const hitLead = hitLeadSeconds(killer.speed);
  const ts = search(sGraph, [{ node: sStart }], session.searchOptions(survivor, { maxCost: 60 }));
  const tk = search(kGraph, [{ node: kStart }], session.searchOptions(killer, { maxCost: 60 }));
  // Killer time at a survivor node: the killer layer node at the same place.
  const killerTimeAt = (node: number) => {
    const k = session.snap([nodeX(sGraph, node), nodeY(sGraph, node), nodeZ(sGraph, node)], "killer", 60);
    return k === -1 ? Infinity : tk.cost[k]!;
  };
  const initialLead = killerTimeAt(sStart);
  const hints = new Map(session.scene.objects.filter((object) => object.hint).map((object) => [object.id, object.hint!]));
  const loops = analyseLoops(session, session.scene.objects, hints);
  const points = interactionPoints(session, session.scene.objects, hints);
  const injured = session.scenario.survivor.health !== "healthy";

  const candidates: Candidate[] = [];
  for (const structure of loops.structures) {
    if (!structure.evaluations.some((evaluation) => evaluation.usable)) continue;
    let best: Candidate | null = null;
    for (const id of structure.interactions) {
      const point = points.find((item) => item.objectId === id);
      for (const node of point?.survivor ? [point.survivor.from, point.survivor.to] : []) {
        const travel = ts.cost[node]!;
        if (!Number.isFinite(travel)) continue;
        const path = tracePath(ts, node).map((step) => step.node);
        let minLead = Infinity;
        for (let index = 0; index < path.length; index += 3) minLead = Math.min(minLead, killerTimeAt(path[index]!) - ts.cost[path[index]!]!);
        const lead = killerTimeAt(node) - travel;
        const candidate = { structure, node, objectId: id, travel, lead, minLead: Math.min(minLead, lead), path };
        if (!best || candidate.minLead - candidate.travel * 0.05 > best.minLead - best.travel * 0.05) best = candidate;
      }
    }
    if (best) candidates.push(best);
  }

  const evaluateAt = (candidate: Candidate, lead: number) => {
    const evaluation = candidate.structure.evaluations.find((item) => item.objectId === candidate.objectId && item.usable && item.ringSurvivor !== null) ?? candidate.structure.evaluations.find((item) => item.usable && item.ringSurvivor !== null);
    if (!evaluation || lead <= hitLead) return { first: Math.max(0, candidate.travel - Math.max(0, hitLead - lead)), evaluation: null };
    const model = { kind: evaluation.kind, state: evaluation.state, survivorLap: evaluation.ringSurvivor!, killerLap: evaluation.ringKiller!, killerAround: evaluation.killerAround ?? Infinity, killerThrough: evaluation.killerThrough, survivorVault: evaluation.survivorCross ?? Infinity, survivorRun: evaluation.survivorCross ?? 0, killerRun: 0 };
    const fastest = simulateLaps(model, lead, hitLead, killer.speed, "fastest");
    const breaking = evaluation.kind === "pallet" ? simulateLaps(model, lead, hitLead, killer.speed, "break") : fastest;
    return { first: candidate.travel + Math.min(fastest.time, breaking.time), evaluation };
  };

  const openRun = Number.isFinite(initialLead) ? openChaseTime(initialLead, hitLead, survivor.speed, killer.speed) : Infinity;
  const generatorNodes = session.scene.objects.filter((object) => object.category === "generator").map((object) => session.meta.anchors.objects[object.id]?.killer ?? -1).filter((node) => node >= 0);
  const genField = generatorNodes.length ? search(kGraph, generatorNodes.map((node) => ({ node })), session.searchOptions(killer, { direction: "reverse", maxCost: 40 })) : null;
  const needsHooks = strategies.some((strategy) => strategy === "avoidBasement" || strategy === "endFavourable");
  const allHooks = needsHooks ? hookField(session) : null;
  const basementHooks = strategies.includes("avoidBasement") ? hookField(session, { basementOnly: true }) : null;
  let hidden: Set<number> | null = null;
  if (strategies.includes("breakSight") && session.occluders.opaque) {
    const view = session.viewshed([nodeX(kGraph, kStart), nodeY(kGraph, kStart), nodeZ(kGraph, kStart)], 150, 100, 4000);
    hidden = new Set<number>();
    for (let node = 0; node < view.values.length; node += 1) if (view.values[node] === 0) hidden.add(node);
  }

  const toPoints = (graph: typeof sGraph, nodes: number[]) => nodes.filter((_, index) => index % 2 === 0 || index === nodes.length - 1).map((node) => [nodeX(graph, node), nodeY(graph, node), nodeZ(graph, node)] as Point3);
  const routes: ChaseRoute[] = [];
  const leadUncertainty = 0.5;
  for (const strategy of strategies) {
    let pool = candidates.filter((candidate) => candidate.minLead > hitLead);
    if (!pool.length) pool = candidates;
    const score = (candidate: Candidate): number => {
      const first = evaluateAt(candidate, candidate.lead).first;
      switch (strategy) {
        case "maxFirstHit": return first;
        case "maxDown": return first + (injured ? 0 : 3);
        case "savePallets": return candidate.structure.pallets === 0 ? first + 1000 : first;
        case "preferWindows": return candidate.structure.windows > 0 ? first + 1000 : first;
        case "nearestLoop": return -candidate.travel;
        case "bestLoop": return ({ "very-good": 4, good: 3, situational: 2, dangerous: 1 }[candidate.structure.classWithPallets]) * 1000 - candidate.travel;
        case "chain": return first + (candidate.structure.nearestStructure ? 30 - Math.min(30, candidate.structure.nearestStructure.time) : 0);
        case "avoidDead": return candidate.minLead * 10 + first * 0.1;
        case "awayFromGenerators": return first + (genField ? Math.min(30, genField.cost[session.snap(session.nodePoint("survivor", candidate.node), "killer", 60)]! || 0) : 0);
        case "avoidBasement": {
          const k = session.snap(session.nodePoint("survivor", candidate.node), "killer", 60);
          const basement = basementHooks && k >= 0 ? basementHooks.values.values[k]! : NaN;
          return first + (Number.isNaN(basement) ? 20 : Math.min(20, basement));
        }
        case "endFavourable": {
          const k = session.snap(session.nodePoint("survivor", candidate.node), "killer", 60);
          const time = allHooks && k >= 0 ? allHooks.values.values[k]! : NaN;
          return first + (Number.isNaN(time) ? 0 : time * 2);
        }
        case "breakSight": return 0;
      }
    };
    if (strategy === "breakSight") {
      if (!hidden) continue;
      let best = -1;
      let bestTime = Infinity;
      for (const node of hidden) {
        const time = ts.cost[node]!;
        if (!Number.isFinite(time) || time > 15) continue;
        const lead = killerTimeAt(node) - time;
        if (lead <= hitLead + 0.5) continue;
        if (time < bestTime) { bestTime = time; best = node; }
      }
      if (best === -1) continue;
      const path = tracePath(ts, best).map((step) => step.node);
      const lead = killerTimeAt(best) - bestTime;
      routes.push({
        strategy, rank: routes.length + 1, structureId: null, structureLabel: "Point hors de vue du tueur", loopClass: null,
        path: toPoints(sGraph, path), killerPath: [], danger: [], distance: bestTime * survivor.speed, travelTime: bestTime, arrivalLead: lead,
        firstHit: [bestTime + openChaseTime(lead, hitLead, survivor.speed, killer.speed), bestTime + openChaseTime(lead + leadUncertainty, hitLead, survivor.speed, killer.speed)], down: null,
        resources: [], interactions: [], risks: ["Hors de vue à l'arrivée, mais le tueur connaît la direction prise : ligne de vue cassée seulement géométriquement."],
        reasons: [`Premier point masqué au tueur (yeux 1,5 m, cible 1 m) atteignable en ${bestTime.toFixed(1)} s avec ${lead.toFixed(1)} s d'avance.`],
      });
      continue;
    }
    const sorted = [...pool].sort((a, b) => score(b) - score(a));
    const chosen = sorted[0];
    if (!chosen) continue;
    const low = evaluateAt(chosen, chosen.lead - leadUncertainty);
    const high = evaluateAt(chosen, chosen.lead + leadUncertainty);
    const afterHit = injured ? null : (() => {
      const second = evaluateAt({ ...chosen, travel: 0 }, leadAfterHit(survivor.speed, killer.speed));
      return [low.first + gameConstant("killer.attack.success_cooldown") + second.first, high.first + gameConstant("killer.attack.success_cooldown") + second.first] as [number, number];
    })();
    const killerNode = session.snap(session.nodePoint("survivor", chosen.node), "killer", 60);
    const killerPath = killerNode >= 0 ? tracePath(tk, killerNode).map((step) => step.node) : [];
    const danger = chosen.path.filter((node, index) => index % 2 === 0 && killerTimeAt(node) - ts.cost[node]! < hitLead + 1).map((node) => session.nodePoint("survivor", node));
    const evaluation = low.evaluation;
    const reasons = [
      `${chosen.structure.label} (${chosen.structure.windows} fenêtre(s), ${chosen.structure.pallets} palette(s)) atteint en ${chosen.travel.toFixed(1)} s avec ${chosen.lead.toFixed(1)} s d'avance.`,
      ...(evaluation ? evaluation.reasons.slice(0, 2) : ["Aucun circuit exploitable sur place : gain ponctuel seulement."]),
    ];
    if (strategy === "savePallets" && chosen.structure.pallets) reasons.push("Aucune structure sans palette n'était atteignable sans interception.");
    const risks: string[] = [];
    if (chosen.minLead <= hitLead) risks.push("Le tueur peut intercepter le survivant avant l'arrivée (toutes les routes le sont).");
    else if (danger.length) risks.push(`${danger.length} point(s) du trajet où le tueur arrive à moins d'1 s de la portée de coup.`);
    if (chosen.structure.palletDependent) risks.push("Structure dépendante d'une palette : peu exploitable une fois cassée.");
    if (chosen.structure.hiddenShare !== null && chosen.structure.hiddenShare < 0.3) risks.push("Circuit très visible : peu de feintes possibles.");
    routes.push({
      strategy, rank: routes.length + 1, structureId: chosen.structure.id, structureLabel: chosen.structure.label, loopClass: chosen.structure.classWithPallets,
      path: toPoints(sGraph, chosen.path), killerPath: toPoints(kGraph, killerPath), danger,
      distance: chosen.travel * survivor.speed, travelTime: chosen.travel, arrivalLead: chosen.lead,
      firstHit: [low.first, high.first], down: afterHit,
      resources: chosen.structure.interactions, interactions: evaluation ? [evaluation.kind === "window" ? "fenêtre" : evaluation.state === "available" ? "palette (à faire tomber)" : "palette tombée"] : [],
      risks, reasons,
      next: strategy === "chain" && chosen.structure.nearestStructure ? { structureLabel: loops.structures.find((item) => item.id === chosen.structure.nearestStructure!.id)?.label ?? "structure", time: chosen.structure.nearestStructure.time } : null,
    });
  }
  return {
    routes,
    openRun,
    survivorStart: session.nodePoint("survivor", sStart),
    killerStart: [nodeX(kGraph, kStart), nodeY(kGraph, kStart), nodeZ(kGraph, kStart)],
    assumptions: [
      `Avance initiale calculée : le tueur met ${Number.isFinite(initialLead) ? initialLead.toFixed(1) : "∞"} s à atteindre la position du survivant ; en terrain dégagé il le rattrape en ${Number.isFinite(openRun) ? openRun.toFixed(1) : "∞"} s.`,
      "Le tueur rejoint par son chemin le plus rapide chaque point du trajet (interceptions et raccourcis compris) ; il ne prédit pas la destination choisie au-delà.",
      `Coup porté sous ${gameConstant("killer.attack.lunge_range")} m (fente, fiabilité 5) ; ±${leadUncertainty} s d'incertitude sur l'avance donnent les intervalles.`,
      "Sur place : simulation tour par tour de loops.ts (blocage des fenêtres, palettes cassées, Soif de sang).",
      "Pouvoirs, feintes et erreurs humaines non modélisés : les durées sont des ordres de grandeur comparatifs.",
    ],
  };
}
