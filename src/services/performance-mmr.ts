/**
 * Shared engine of the site's performance MMR (v3), used by both camps.
 *
 * A match produces a performance P (0–100) from weighted criteria. One criterion is the emblem signal:
 * each emblem quality is converted into a "WinValue" by steps, as in the game's MMRScore assets
 * (DeadByDaylight/Content/Data/MMRScore, see docs/game-data/MMR_RESEARCH_10.3.0.md). The MMR change is
 * Δ = k × (P/100 − R), where R is a personal threshold that rises with the MMR before the match.
 *
 * This is an independent estimate: Behaviour's real rating is computed server-side and is not public.
 * The expression trees below are evaluated here and rendered into PostgreSQL by scripts/build-survivor-mmr.mjs,
 * so the site and the leaderboard always use the same arithmetic.
 */

export type EmblemScale = "standard" | "high";

/** WinValue per emblem quality (None, Bronze, Silver, Gold, Iridescent). "high" = MMRScore "HighWinsScore" table. */
export const EMBLEM_WIN_VALUES: Record<EmblemScale, readonly [number, number, number, number, number]> = {
  standard: [-2, -1, 0, 1, 2],
  high: [-2, -1, 0, 1, 4],
};

export const EMBLEM_QUALITY_LABELS = ["Aucun", "Bronze", "Argent", "Or", "Irisé"] as const;

export interface PerformanceSideConfig<Criterion extends string, Emblem extends string> {
  side: "survivor" | "killer";
  version: string;
  initialRating: number;
  referenceRating: number;
  performanceScale: number;
  k: number;
  /** Fixed evaluation order (shared with SQL so floating-point sums are identical). */
  criteria: readonly Criterion[];
  weights: Record<Criterion, number>;
  emblems: Record<Emblem, EmblemScale>;
  minimumCoverage: number;
  minimumRating: number;
  maximumRating: number;
  maximumDelta: number;
}

type Expression = number | string | { op: "+" | "-" | "*" | "/" | "pow"; args: Expression[] };
const expr = (op: Exclude<Expression, string | number>["op"], ...args: Expression[]): Expression => ({ op, args });
export const MMR_FORMULAS = {
  score: expr("+", 50, expr("*", "coverage", expr("-", expr("/", expr("*", 100, "weighted_points"), "available_weight"), 50))),
  expected: expr("/", 1, expr("+", 1, expr("pow", 10, expr("/", expr("-", "reference_rating", "rating"), "performance_scale")))),
  delta: expr("*", "k", expr("-", expr("/", "final_score", 100), "expected")),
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

export interface EmblemEvaluation { level: number | null; winValue: number | null }

export interface PerformanceEvaluation<Criterion extends string, Emblem extends string> {
  version: string;
  side: "survivor" | "killer";
  reliability: "complete" | "degraded" | "insufficient";
  coverage: number;
  values: Record<Criterion, number | null>;
  emblems: Record<Emblem, EmblemEvaluation>;
  contributions: Record<Criterion, number | null>;
  score: number | null;
  finalScore: number | null;
  expected: number;
  expectationSource: "internal-reference";
  streakBefore: number;
  streakMultiplier: 1;
  rawDelta: number;
  anomalies: string[];
}

/** Normalised emblem signal (0–1) from the available emblems, or null when none is known. */
export function emblemSignal<Emblem extends string>(levels: Record<Emblem, number | null>, scales: Record<Emblem, EmblemScale>): { value: number | null; known: number; emblems: Record<Emblem, EmblemEvaluation> } {
  let sum = 0, minimum = 0, maximum = 0, known = 0;
  const emblems = {} as Record<Emblem, EmblemEvaluation>;
  for (const name of Object.keys(scales) as Emblem[]) {
    const level = levels[name];
    const table = EMBLEM_WIN_VALUES[scales[name]];
    const winValue = level === null ? null : table[level]!;
    emblems[name] = { level, winValue };
    if (winValue === null) continue;
    known += 1;
    sum += winValue;
    minimum += table[0];
    maximum += table[4];
  }
  return { value: known === 0 ? null : (sum - minimum) / (maximum - minimum), known, emblems };
}

export function expectedPerformance(rating: number, config: Pick<PerformanceSideConfig<string, string>, "referenceRating" | "performanceScale">): number {
  return evaluateMmrFormula(MMR_FORMULAS.expected, { rating, reference_rating: config.referenceRating, performance_scale: config.performanceScale });
}

/**
 * Scores one match. `values` holds every criterion except "emblems", which is computed from `levels`.
 * `reliableExtra` carries the camp-specific minimum data rule; `anomalies` the camp-specific notes.
 */
export function evaluatePerformance<Criterion extends string, Emblem extends string>(input: {
  config: PerformanceSideConfig<Criterion, Emblem>;
  values: Omit<Record<Criterion, number | null>, "emblems">;
  levels: Record<Emblem, number | null>;
  rating: number;
  streakBefore: number;
  reliableExtra: boolean;
  anomalies: string[];
  insufficientReason: string;
}): { delta: number; performance: PerformanceEvaluation<Criterion, Emblem> } {
  const { config, rating, streakBefore } = input;
  const anomalies = [...input.anomalies];
  const signal = emblemSignal(input.levels, config.emblems);
  const emblemCount = Object.keys(config.emblems).length;
  const values = { ...input.values, emblems: signal.value } as Record<Criterion, number | null>;
  // The emblem criterion only weighs what was recorded: 3 emblems out of 4 give 3/4 of its weight.
  const effectiveWeight = (criterion: Criterion): number => criterion === "emblems" ? config.weights[criterion] * signal.known / emblemCount : config.weights[criterion];
  let totalWeight = 0, availableWeight = 0, weightedPoints = 0;
  for (const criterion of config.criteria) {
    totalWeight += config.weights[criterion];
    const value = values[criterion];
    if (value === null) continue;
    availableWeight += effectiveWeight(criterion);
    weightedPoints += effectiveWeight(criterion) * value;
  }
  const coverage = availableWeight / totalWeight;
  const reliable = input.reliableExtra && coverage >= config.minimumCoverage;
  if (!reliable) anomalies.push(input.insufficientReason);
  if (coverage < 1) anomalies.push("Critères manquants : pondérations redistribuées et score ramené vers 50 selon la couverture");
  const contributions = Object.fromEntries(config.criteria.map(criterion => [criterion,
    values[criterion] === null || availableWeight === 0 ? null : 100 * effectiveWeight(criterion) * values[criterion]! / availableWeight])) as Record<Criterion, number | null>;
  const score = reliable ? evaluateMmrFormula(MMR_FORMULAS.score, { weighted_points: weightedPoints, available_weight: availableWeight, coverage }) : null;
  const expected = expectedPerformance(rating, config);
  const rawDelta = score === null ? 0 : evaluateMmrFormula(MMR_FORMULAS.delta, { k: config.k, final_score: score, expected });
  const rounded = Math.sign(rawDelta) * Math.floor(Math.abs(rawDelta) + 0.5);
  const after = Math.min(config.maximumRating, Math.max(config.minimumRating, rating + Math.min(config.maximumDelta, Math.max(-config.maximumDelta, rounded))));
  return {
    delta: after - rating,
    performance: {
      version: config.version, side: config.side,
      reliability: !reliable ? "insufficient" : coverage === 1 ? "complete" : "degraded",
      coverage, values, emblems: signal.emblems, contributions, score, finalScore: score, expected, expectationSource: "internal-reference",
      streakBefore, streakMultiplier: 1, rawDelta, anomalies,
    },
  };
}

/** Emblem quality (0 = None … 4 = Iridescent) read from the archived icon URLs or labels; null if absent or contradictory. */
export function emblemLevel(match: { emblemIconUrls?: readonly string[] | undefined; emblemIconLabels?: readonly (string | null)[] | undefined }, camp: "Survivor" | "Killer", name: string): number | null {
  const levels: number[] = [];
  for (const url of match.emblemIconUrls ?? []) {
    const found = new RegExp(`(?:^|/)Emblem_${camp}_${name}_([0-4])\\.png(?:[?#].*)?$`, "i").exec(url);
    if (found) levels.push(Number(found[1]));
  }
  for (const label of match.emblemIconLabels ?? []) {
    const found = new RegExp(`^${name}\\s*-\\s*(None|No Emblem|Bronze|Silver|Gold|Iridescent)$`, "i").exec(label ?? "");
    if (found) levels.push(({ none: 0, "no emblem": 0, bronze: 1, silver: 2, gold: 3, iridescent: 4 } as Record<string, number>)[found[1]!.toLowerCase()]!);
  }
  return levels.length && levels.every(level => level === levels[0]) ? levels[0]! : null;
}
