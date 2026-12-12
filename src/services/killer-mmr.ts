import type { MatchHistoryEntry } from "./statistics.js";
import { survivorResultLabel } from "./statistics-analysis.js";
import { emblemLevel, evaluatePerformance, type PerformanceEvaluation, type PerformanceSideConfig } from "./performance-mmr.js";

export type KillerCriterion = "emblems" | "result";
export type KillerEmblem = "Gatekeeper" | "Devout" | "Malicious" | "Chaser";

/**
 * killer-performance-v2: one result per survivor (as Behaviour describes its own rating: four results per
 * match) and the killer's emblem signal. Disconnected or surrendering survivors count as eliminated: they
 * usually leave a match they consider lost. Ratings stay separate per mode and per killer.
 * v2: a survivor imported without a result and with 0 points in a match lasting more than 0:00 disconnected (see
 * survivorResultLabel), and a
 * match where a survivor disconnected can no longer cost MMR: with one survivor fewer to hook, chase and
 * sacrifice, the killer's emblems drop through no fault of theirs (v1 froze or lowered the rating).
 */
export const KILLER_MMR_CONFIG = {
  side: "killer",
  version: "killer-performance-v2",
  initialRating: 600,
  referenceRating: 600,
  performanceScale: 1200,
  k: 32,
  criteria: ["emblems", "result"],
  weights: { emblems: 50, result: 50 },
  emblems: { Gatekeeper: "standard", Devout: "high", Malicious: "standard", Chaser: "standard" },
  minimumCoverage: 0.5,
  minimumRating: 0,
  maximumRating: 3000,
  maximumDelta: 32,
} as const satisfies PerformanceSideConfig<KillerCriterion, KillerEmblem>;
export type KillerMmrConfig = typeof KILLER_MMR_CONFIG;

export const KILLER_CRITERION_LABELS: Record<KillerCriterion, string> = { emblems: "Emblèmes", result: "Survivants éliminés" };
export const KILLER_EMBLEM_LABELS: Record<KillerEmblem, string> = {
  Gatekeeper: "Gardien (générateurs)", Devout: "Dévot (sacrifices)", Malicious: "Malveillant (crochets)", Chaser: "Chasseur (poursuites)",
};

export const DISCONNECTION_LOSS_CANCELED = "Déconnexion d’un survivant : perte annulée";

export type KillerPerformance = PerformanceEvaluation<KillerCriterion, KillerEmblem>;

export function countsAsElimination(label: string | null | undefined): boolean {
  return /dead|killed|sacrificed|mori|disconnected|surrendered/i.test(label ?? "");
}

export function countsAsEscape(label: string | null | undefined): boolean {
  return /escaped|évasion|échapp/i.test(label ?? "");
}

function survivorLabels(match: Pick<MatchHistoryEntry, "participants" | "durationLabel">): (string | null)[] {
  return match.participants.filter(participant => participant.role === "survivor").map(participant => survivorResultLabel(participant, match));
}

/** Share of eliminated survivors, or null while some results are still unknown. */
export function killerResult(match: Pick<MatchHistoryEntry, "participants" | "queueLabel" | "durationLabel">): number | null {
  const labels = survivorLabels(match);
  const expected = match.queueLabel === "2v8" ? 8 : 4;
  if (labels.length !== expected) return null;
  let eliminated = 0;
  for (const label of labels) {
    if (countsAsElimination(label)) eliminated += 1;
    else if (!countsAsEscape(label)) return null;
  }
  return eliminated / expected;
}

export function calculateKillerMmr(match: MatchHistoryEntry, rating: number, streakBefore = 0,
  config: KillerMmrConfig = KILLER_MMR_CONFIG): { delta: number; reason: string; performance: KillerPerformance } {
  const result = killerResult(match);
  const anomalies = result === null ? ["Résultats survivants incomplets"] : [];
  const levels = Object.fromEntries((Object.keys(config.emblems) as KillerEmblem[]).map(name => [name, emblemLevel(match, "Killer", name)])) as Record<KillerEmblem, number | null>;
  const canceled = /cancelled|canceled|annul/i.test(match.resultLabel ?? "");
  const evaluation = evaluatePerformance({
    config, values: { result }, levels, rating, streakBefore,
    reliableExtra: result !== null && !canceled, anomalies,
    insufficientReason: canceled ? "Partie annulée" : "Données insuffisantes : MMR inchangé",
  });
  const { performance } = evaluation;
  const lossCanceled = evaluation.delta < 0 && survivorLabels(match).some(label => /disconnect/i.test(label ?? ""));
  if (lossCanceled) performance.anomalies.push(DISCONNECTION_LOSS_CANCELED);
  const delta = lossCanceled ? 0 : evaluation.delta;
  const eliminated = result === null ? null : Math.round(result * (match.queueLabel === "2v8" ? 8 : 4));
  const reason = performance.finalScore === null
    ? (result === null ? "Résultats survivants incomplets" : "Données insuffisantes : MMR inchangé")
    : `${eliminated} élimination${eliminated === 1 ? "" : "s"} · performance ${performance.finalScore.toFixed(1)}/100 · seuil ${(performance.expected * 100).toFixed(1)}/100${lossCanceled ? " · perte annulée (déconnexion)" : ""}`;
  return { delta, reason, performance };
}
