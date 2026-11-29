import type { MatchHistoryEntry } from "./statistics.js";

export const SURVIVOR_MMR_CONFIG = {
  version: "survivor-performance-v1",
  initialRating: 600,
  weights: { escape: 25, team: 15, objectives: 20, altruism: 20, chase: 15, survival: 5 },
  k: 32, eloScale: 400, bloodpointInfluence: 0.05, bloodpointCap: 40_000,
  minimumCoverage: 0.6, minimumActionEmblems: 2,
  minimumRating: 0, maximumRating: 100_000, maximumDelta: 37,
  streaksEnabled: true, maximumStreakMultiplier: 1.15, streakMultipliers: [1, 1, 1, 1.05, 1.08, 1.1, 1.12, 1.15],
};
export type SurvivorMmrConfig = typeof SURVIVOR_MMR_CONFIG;
export type PerformanceCriterion = keyof SurvivorMmrConfig["weights"];
export const CRITERION_LABELS: Record<PerformanceCriterion, string> = {
  escape: "Évasion individuelle", team: "Évasion des coéquipiers", objectives: "Objectifs",
  altruism: "Altruisme", chase: "Poursuite", survival: "Survie",
};
export const EMBLEM_NAMES = { objectives: "Lightbringer", altruism: "Benevolent", chase: "Evader", survival: "Unbroken" } as const;

// These expression trees are evaluated here and rendered into PostgreSQL by build-survivor-mmr.mjs.
type Expression = number | string | { op: "+" | "-" | "*" | "/" | "pow"; args: Expression[] };
const expr = (op: Exclude<Expression, string | number>["op"], ...args: Expression[]): Expression => ({ op, args });
export const MMR_FORMULAS = {
  score: expr("+", 50, expr("*", "coverage", expr("-", expr("/", expr("*", 100, "weighted_points"), "available_weight"), 50))),
  bloodpoints: expr("+", expr("*", expr("-", 1, "bp_influence"), "score"), expr("*", expr("*", 100, "bp_influence"), "bp")),
  expected: expr("/", 1, expr("+", 1, expr("pow", 10, expr("/", expr("-", "opponent", "rating"), "elo_scale")))),
  delta: expr("*", expr("*", "k", expr("-", expr("/", "final_score", 100), "expected")), "multiplier"),
} satisfies Record<string, Expression>;
export function evaluateMmrFormula(expression: Expression, values: Record<string, number>): number {
  if (typeof expression === "number") return expression;
  if (typeof expression === "string") return values[expression]!;
  const [a, b] = expression.args.map(arg => evaluateMmrFormula(arg, values)) as [number, number];
  switch (expression.op) {
    case "+": return a + b; case "-": return a - b; case "*": return a * b;
    case "/": return a / b; case "pow": return Math.pow(a, b);
  }
}
export function mmrFormulaSql(expression: Expression): string {
  if (typeof expression !== "object") return String(expression);
  const args = expression.args.map(mmrFormulaSql);
  return expression.op === "pow" ? `power(${args.join(", ")})` : `(${args.join(` ${expression.op} `)})`;
}

export interface SurvivorPerformance {
  version: string;
  reliability: "complete" | "degraded" | "insufficient";
  coverage: number;
  values: Record<PerformanceCriterion, number | null>;
  contributions: Record<PerformanceCriterion, number | null>;
  score: number | null;
  finalScore: number | null;
  bloodpointContribution: number | null;
  expected: number;
  opponentSource: "neutral" | "historical";
  streakBefore: number;
  streakMultiplier: number;
  rawDelta: number;
  anomalies: string[];
}
export interface SurvivorMmrResult { delta: number; reason: string; performance: SurvivorPerformance }

export function survivorEscape(label: string | null | undefined): number | null {
  if (/escaped|évasion|échapp|hatch|trappe/i.test(label ?? "")) return 1;
  if (/dead|killed|sacrificed|mori|mort|sacrifi|disconnect|surrender|abandon/i.test(label ?? "")) return 0;
  return null;
}

export function survivorEmblem(match: Pick<MatchHistoryEntry, "emblemIconUrls" | "emblemIconLabels">, name: string): number | null {
  const levels: number[] = [];
  for (const url of match.emblemIconUrls ?? []) {
    const found = new RegExp(`(?:^|/)Emblem_Survivor_${name}_([0-4])\\.png(?:[?#].*)?$`, "i").exec(url);
    if (found) levels.push(Number(found[1]) / 4);
  }
  for (const label of match.emblemIconLabels ?? []) {
    const found = new RegExp(`^${name}\\s*-\\s*(None|No Emblem|Bronze|Silver|Gold|Iridescent)$`, "i").exec(label ?? "");
    if (found) levels.push(({ none: 0, "no emblem": 0, bronze: 0.25, silver: 0.5, gold: 0.75, iridescent: 1 } as Record<string, number>)[found[1]!.toLowerCase()]!);
  }
  return levels.length && levels.every(level => level === levels[0]) ? levels[0]! : null;
}

export function calculateSurvivorMmr(match: MatchHistoryEntry, rating: number, streakBefore = 0,
  config: SurvivorMmrConfig = SURVIVOR_MMR_CONFIG, historicalOpponentRating: number | null = null): SurvivorMmrResult {
  const anomalies: string[] = [];
  const peers = match.participants.filter(p => p.role === "survivor");
  const expectedPeers = match.queueLabel === "2v8" ? 7 : 3;
  const outcomes = peers.map(p => survivorEscape(p.resultLabel));
  // A shorter roster is missing data, never evidence of a smaller real match.
  const team = peers.length === expectedPeers && outcomes.every(o => o !== null)
    ? outcomes.reduce<number>((total, outcome) => total + outcome!, 0) / expectedPeers : null;
  if (team === null) anomalies.push("Résultats collectifs incomplets ou composition inattendue");
  const values = { escape: survivorEscape(match.resultLabel), team,
    objectives: survivorEmblem(match, EMBLEM_NAMES.objectives), altruism: survivorEmblem(match, EMBLEM_NAMES.altruism),
    chase: survivorEmblem(match, EMBLEM_NAMES.chase), survival: survivorEmblem(match, EMBLEM_NAMES.survival) };
  const criteria = Object.keys(config.weights) as PerformanceCriterion[];
  const totalWeight = criteria.reduce((sum, key) => sum + config.weights[key], 0);
  const availableWeight = criteria.reduce((sum, key) => sum + (values[key] === null ? 0 : config.weights[key]), 0);
  const coverage = availableWeight / totalWeight;
  const actionCount = [values.objectives, values.altruism, values.chase].filter(value => value !== null).length;
  const canceled = /cancelled|canceled|annul/i.test(match.resultLabel ?? "");
  const reliable = coverage >= config.minimumCoverage && actionCount >= config.minimumActionEmblems && !canceled;
  if (!reliable) anomalies.push(canceled ? "Partie annulée" : "Données insuffisantes : calcul suspendu");
  if (coverage < 1) anomalies.push("Critères manquants : pondérations redistribuées et score ramené vers 50 selon la couverture");
  let weightedPoints = 0;
  const contributions = Object.fromEntries(criteria.map(key => {
    const points = values[key] === null ? null : config.weights[key] * values[key]!;
    weightedPoints += points ?? 0;
    return [key, points === null ? null : 100 * points / availableWeight];
  })) as SurvivorPerformance["contributions"];
  const score = reliable ? evaluateMmrFormula(MMR_FORMULAS.score, { weighted_points: weightedPoints, available_weight: availableWeight, coverage }) : null;
  // leaderboardScore is a scoreboard value, not the total account reward. Values above the base cap are ambiguous.
  const validBp = typeof match.score === "number" && Number.isFinite(match.score) && match.score >= 0 && match.score <= config.bloodpointCap;
  if (!validBp) anomalies.push("Bloodpoints absents, invalides ou au-dessus du plafond brut : ignorés");
  const bp = validBp ? Math.min(1, Math.max(0, match.score! / config.bloodpointCap)) : null;
  const finalScore = score === null ? null : bp === null ? score : evaluateMmrFormula(MMR_FORMULAS.bloodpoints, { score, bp, bp_influence: config.bloodpointInfluence });
  const opponent = historicalOpponentRating !== null && Number.isFinite(historicalOpponentRating) && historicalOpponentRating >= config.minimumRating && historicalOpponentRating <= config.maximumRating ? historicalOpponentRating : null;
  const expected = opponent === null ? 0.5 : evaluateMmrFormula(MMR_FORMULAS.expected, { opponent, rating, elo_scale: config.eloScale });
  const rawDelta = finalScore === null ? 0 : evaluateMmrFormula(MMR_FORMULAS.delta, { k: config.k, final_score: finalScore, expected, multiplier: 1 });
  const continues = rawDelta !== 0 && Math.sign(rawDelta) === Math.sign(streakBefore);
  const streakMultiplier = config.streaksEnabled && continues
    ? Math.min(config.maximumStreakMultiplier, config.streakMultipliers[Math.min(Math.abs(streakBefore), config.streakMultipliers.length - 1)] ?? 1) : 1;
  const scaled = finalScore === null ? 0 : evaluateMmrFormula(MMR_FORMULAS.delta, { k: config.k, final_score: finalScore, expected, multiplier: streakMultiplier });
  const rounded = Math.sign(scaled) * Math.floor(Math.abs(scaled) + 0.5);
  const after = Math.min(config.maximumRating, Math.max(config.minimumRating, rating + Math.min(config.maximumDelta, Math.max(-config.maximumDelta, rounded))));
  const delta = after - rating;
  return { delta, reason: finalScore === null ? "Données insuffisantes : MMR inchangé" : `Performance ${finalScore.toFixed(1)}/100 · attente ${(expected * 100).toFixed(1)} % · série ×${streakMultiplier}`,
    performance: { version: config.version, reliability: !reliable ? "insufficient" : coverage === 1 ? "complete" : "degraded",
      coverage, values, contributions, score, finalScore, bloodpointContribution: bp === null ? null : 100 * config.bloodpointInfluence * bp,
      expected, opponentSource: opponent === null ? "neutral" : "historical", streakBefore, streakMultiplier, rawDelta, anomalies } };
}
