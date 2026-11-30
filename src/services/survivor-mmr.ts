import type { MatchHistoryEntry } from "./statistics.js";
import {
  emblemLevel, evaluatePerformance, expectedPerformance, type PerformanceEvaluation, type PerformanceSideConfig,
} from "./performance-mmr.js";

export { evaluateMmrFormula, MMR_FORMULAS, mmrFormulaSql } from "./performance-mmr.js";

export type PerformanceCriterion = "emblems" | "escape" | "team";
export type SurvivorEmblem = "Lightbringer" | "Benevolent" | "Evader" | "Unbroken";

/**
 * survivor-performance-v3: emblem signal aligned on the game's MMRScore steps (65 %), individual escape (20 %)
 * and teammates' escapes (15 %). Bloodpoints are no longer used: nothing links them to the rating.
 */
export const SURVIVOR_MMR_CONFIG = {
  side: "survivor",
  version: "survivor-performance-v3",
  initialRating: 600,
  referenceRating: 600,
  performanceScale: 1200,
  k: 32,
  criteria: ["emblems", "escape", "team"],
  weights: { emblems: 65, escape: 20, team: 15 },
  emblems: { Lightbringer: "standard", Benevolent: "standard", Evader: "standard", Unbroken: "high" },
  minimumCoverage: 0.6,
  minimumActionEmblems: 2,
  minimumRating: 0,
  maximumRating: 3000,
  maximumDelta: 32,
} as const satisfies PerformanceSideConfig<PerformanceCriterion, SurvivorEmblem> & { minimumActionEmblems: number };
export type SurvivorMmrConfig = typeof SURVIVOR_MMR_CONFIG;

export const CRITERION_LABELS: Record<PerformanceCriterion, string> = {
  emblems: "Emblèmes", escape: "Évasion individuelle", team: "Évasion des coéquipiers",
};
export const EMBLEM_LABELS: Record<SurvivorEmblem, string> = {
  Lightbringer: "Porteur de lumière (objectifs)", Benevolent: "Bienveillant (altruisme)", Evader: "Évasif (poursuite)", Unbroken: "Inébranlable (survie)",
};
/** Emblems that measure actions (at least two are required to evaluate a match). */
const ACTION_EMBLEMS: readonly SurvivorEmblem[] = ["Lightbringer", "Benevolent", "Evader"];

export type SurvivorPerformance = PerformanceEvaluation<PerformanceCriterion, SurvivorEmblem>;
export interface SurvivorMmrResult { delta: number; reason: string; performance: SurvivorPerformance }

export function survivorEscape(label: string | null | undefined): number | null {
  if (/escaped|évasion|échapp|hatch|trappe/i.test(label ?? "")) return 1;
  if (/dead|killed|sacrificed|mori|mort|sacrifi|disconnect|surrender|abandon/i.test(label ?? "")) return 0;
  return null;
}

/** Survivor emblem quality: 0 (None) to 4 (Iridescent), or null. */
export function survivorEmblem(match: Pick<MatchHistoryEntry, "emblemIconUrls" | "emblemIconLabels">, name: SurvivorEmblem): number | null {
  return emblemLevel(match, "Survivor", name);
}

export function calculateSurvivorMmr(match: MatchHistoryEntry, rating: number, streakBefore = 0,
  config: SurvivorMmrConfig = SURVIVOR_MMR_CONFIG): SurvivorMmrResult {
  const anomalies: string[] = [];
  const peers = match.participants.filter(p => p.role === "survivor");
  const expectedPeers = match.queueLabel === "2v8" ? 7 : 3;
  const outcomes = peers.map(p => survivorEscape(p.resultLabel));
  // A shorter roster is missing data, never evidence of a smaller real match.
  const team = peers.length === expectedPeers && outcomes.every(o => o !== null)
    ? outcomes.reduce<number>((total, outcome) => total + outcome!, 0) / expectedPeers : null;
  if (team === null) anomalies.push("Résultats collectifs incomplets ou composition inattendue");
  const levels = Object.fromEntries((Object.keys(config.emblems) as SurvivorEmblem[]).map(name => [name, survivorEmblem(match, name)])) as Record<SurvivorEmblem, number | null>;
  const actionCount = ACTION_EMBLEMS.filter(name => levels[name] !== null).length;
  const canceled = /cancelled|canceled|annul/i.test(match.resultLabel ?? "");
  const { delta, performance } = evaluatePerformance({
    config, values: { escape: survivorEscape(match.resultLabel), team }, levels, rating, streakBefore,
    reliableExtra: actionCount >= config.minimumActionEmblems && !canceled, anomalies,
    insufficientReason: canceled ? "Partie annulée" : "Données insuffisantes : calcul suspendu",
  });
  return { delta, reason: performance.finalScore === null ? "Données insuffisantes : MMR inchangé" : `Performance ${performance.finalScore.toFixed(1)}/100 · seuil ${(performance.expected * 100).toFixed(1)}/100`, performance };
}

export function expectedSurvivorPerformance(rating: number, config: SurvivorMmrConfig = SURVIVOR_MMR_CONFIG): number {
  return expectedPerformance(rating, config);
}
