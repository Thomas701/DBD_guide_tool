import assert from "node:assert/strict";
import test from "node:test";
import { calculateMmrHistory } from "../src/services/statistics-mmr.js";
import { emblemSignal, EMBLEM_WIN_VALUES } from "../src/services/performance-mmr.js";
import { calculateSurvivorMmr, expectedSurvivorPerformance, NOT_PLAYED_REASON, survivorEmblem, SURVIVOR_MMR_CONFIG as config } from "../src/services/survivor-mmr.js";
import { performanceMatch } from "./fixtures/survivor-mmr.js";

test("les emblèmes suivent les paliers du jeu, Inébranlable utilisant le barème renforcé", () => {
  assert.deepEqual(EMBLEM_WIN_VALUES.standard, [-2, -1, 0, 1, 2]);
  assert.deepEqual(EMBLEM_WIN_VALUES.high, [-2, -1, 0, 1, 4]);
  const all = (level: number) => ({ Lightbringer: level, Benevolent: level, Evader: level, Unbroken: level });
  assert.equal(emblemSignal(all(4), config.emblems).value, 1);
  assert.equal(emblemSignal(all(0), config.emblems).value, 0);
  assert.equal(emblemSignal(all(2), config.emblems).value, 8 / 18);
  // Unbroken Iridescent alone weighs more than another Iridescent emblem.
  assert.ok(emblemSignal({ ...all(2), Unbroken: 4 }, config.emblems).value! > emblemSignal({ ...all(2), Lightbringer: 4 }, config.emblems).value!);
  assert.equal(emblemSignal({ Lightbringer: null, Benevolent: null, Evader: null, Unbroken: null }, config.emblems).value, null);
});

test("mort avec une excellente contribution : +10 ; évasion sans contribution : −10", () => {
  const dead = calculateSurvivorMmr(performanceMatch("dead", 4, false), 600);
  assert.equal(dead.performance.finalScore, 80);
  assert.equal(dead.delta, 10);
  const escaped = calculateSurvivorMmr({ ...performanceMatch("escaped", 0, true, false), score: 0 }, 600);
  assert.equal(escaped.performance.finalScore, 20);
  assert.equal(escaped.delta, -10);
});

test("les quatre participants peuvent tous gagner ou tous perdre sans classement de scores", () => {
  for (const [level, escaped, delta] of [[4, true, 16], [0, false, -16]] as const) {
    const m = { ...performanceMatch("all", level, escaped, escaped), score: escaped ? 40_000 : 0 };
    assert.deepEqual([0, 1, 2, 3].map(() => calculateSurvivorMmr(m, 600).delta), [delta, delta, delta, delta]);
  }
});

test("le seuil est continu et dépend du seul MMR du survivant, sans MMR adverse", () => {
  assert.equal(expectedSurvivorPerformance(600), 0.5);
  assert.ok(Math.abs(expectedSurvivorPerformance(1000) - 0.6829859869471913) < 1e-12);
  assert.ok(expectedSurvivorPerformance(1400) > 0.82);
  const sample = performanceMatch("seventy", 3, true, false);
  assert.equal(calculateSurvivorMmr(sample, 600).delta, 4);
  assert.equal(calculateSurvivorMmr(sample, 1400).delta, -6);
  assert.equal(calculateSurvivorMmr(sample, 1400).performance.expectationSource, "internal-reference");
});

test("les points de sang n’influencent plus le MMR ; l’altruisme reste significatif", () => {
  for (const score of [0, 40_000, 100_000, -1, NaN, null]) {
    assert.equal(calculateSurvivorMmr({ ...performanceMatch(), score }, 600).performance.finalScore, 100);
  }
  assert.ok(calculateSurvivorMmr(performanceMatch("bp", 0, true, false), 600).delta < 0);
  const high = performanceMatch("altruism", 2, false, true);
  const low = { ...high, emblemIconUrls: high.emblemIconUrls!.map(url => url.replace("Benevolent_2", "Benevolent_0")) };
  assert.ok(Math.abs(calculateSurvivorMmr(high, 600).performance.finalScore! - calculateSurvivorMmr(low, 600).performance.finalScore! - 65 * 2 / 18) < 1e-9);
});

test("les séries restent suivies sans amplifier les gains ou les pertes", () => {
  const win = performanceMatch();
  const loss = { ...performanceMatch("loss", 0, false, false), score: 0 };
  for (const streak of [0, 2, 3, 4, 5, 6, 7, 1000, -7]) {
    assert.equal(calculateSurvivorMmr(win, 600, streak).delta, calculateSurvivorMmr(win, 600).delta);
    assert.equal(calculateSurvivorMmr(win, 600, streak).performance.streakMultiplier, 1);
  }
  assert.equal(calculateSurvivorMmr(loss, 600, -7).delta, calculateSurvivorMmr(loss, 600).delta);
  const events = calculateMmrHistory(["a", "b", "c", "d", "e"].map(id => performanceMatch(id)));
  assert.deepEqual(events.map(e => e.performance?.streakBefore), [0, 1, 2, 3, 4]);
  assert.deepEqual(events.map(e => e.delta), [16, 16, 16, 15, 15]);
});

test("une performance constante stabilise le MMR au lieu de récompenser le volume indéfiniment", () => {
  const sample = performanceMatch("constant", 3, true, false);
  const matches = Array.from({ length: 1000 }, (_, index) => ({ ...sample, id: `constant-${String(index).padStart(4, "0")}`,
    playedAt: new Date(Date.UTC(2026, 0, 1) + index * 60_000).toISOString() }));
  const events = calculateMmrHistory(matches);
  assert.equal(events.at(-1)!.after, events[499]!.after);
  assert.ok(events.at(-1)!.after > 840 && events.at(-1)!.after < 920, String(events.at(-1)!.after));
  assert.equal(events.at(-1)!.delta, 0);
});

test("absence, Aucun et contradictions d’emblèmes sont distingués", () => {
  const zero = performanceMatch("none", 0);
  assert.equal(survivorEmblem(zero, "Lightbringer"), 0);
  assert.equal(survivorEmblem({ emblemIconUrls: [], emblemIconLabels: [] }, "Lightbringer"), null);
  assert.equal(survivorEmblem({ ...zero, emblemIconLabels: ["Lightbringer - Gold"] }, "Lightbringer"), null);
  assert.equal(survivorEmblem({ emblemIconLabels: ["Lightbringer - Iridescent"] }, "Lightbringer"), 4);
  const missing = { ...performanceMatch(), emblemIconUrls: [], score: 40_000 };
  assert.equal(calculateSurvivorMmr(missing, 600).performance.reliability, "insufficient");
  assert.equal(calculateSurvivorMmr(missing, 600, 7).delta, 0);
});

test("données partielles : redistribution avec réduction de confiance, équipe incomplète non inventée", () => {
  const partial = { ...performanceMatch(), resultLabel: null, participants: [] };
  const p = calculateSurvivorMmr(partial, 600).performance;
  assert.equal(p.reliability, "degraded");
  assert.equal(p.values.escape, null);
  assert.equal(p.values.team, null);
  assert.equal(p.coverage, 0.65);
  assert.equal(p.score, 82.5);
  const oneEmblem = { ...partial, emblemIconUrls: partial.emblemIconUrls!.slice(0, 1) };
  assert.equal(calculateSurvivorMmr(oneEmblem, 600).delta, 0);
});

test("une déconnexion compte comme une mort aux emblèmes « Aucun » : quitter ne coûte jamais moins que mourir", () => {
  const left = { ...performanceMatch("dc", 0, false), resultLabel: "Disconnected", score: 0, emblemIconUrls: [] };
  const result = calculateSurvivorMmr(left, 600);
  assert.equal(result.performance.reliability, "complete");
  assert.equal(result.performance.values.escape, 0);
  assert.deepEqual(Object.values(result.performance.emblems).map(emblem => emblem.level), [0, 0, 0, 0]);
  assert.equal(result.delta, -11);
  assert.equal(result.delta, calculateSurvivorMmr(performanceMatch("dead", 0, false), 600).delta);
  for (const level of [1, 2, 3, 4]) assert.ok(result.delta <= calculateSurvivorMmr(performanceMatch("dead", level, false), 600).delta);
  assert.equal(calculateSurvivorMmr({ ...left, participants: [] }, 600).performance.reliability, "degraded");
  assert.ok(calculateSurvivorMmr({ ...left, participants: [] }, 600).delta < 0);
  // Emblems that Behaviour did record are kept.
  assert.equal(calculateSurvivorMmr({ ...performanceMatch("dc-emblems", 2, false), resultLabel: "Disconnected" }, 600).delta,
    calculateSurvivorMmr(performanceMatch("dead-emblems", 2, false), 600).delta);
  // Before v4 a disconnection without emblems froze the rating.
  const history = calculateMmrHistory([left]);
  assert.equal(history[0]!.after, 589);
});

test("un coéquipier sans résultat à 0 point s'est déconnecté : il compte comme non échappé (v7)", () => {
  const connectionLost = { name: "Sable", role: "survivor" as const, score: 0, imageUrl: null, valueLabel: null, survivalTimeLabel: "0:00", resultLabel: null };
  const base = performanceMatch("teammate-left", 4, false);
  const left = { ...base, durationLabel: "13:04", participants: [...base.participants.slice(0, 2), connectionLost] };
  const result = calculateSurvivorMmr(left, 600);
  assert.equal(result.performance.version, "survivor-performance-v7");
  assert.equal(result.performance.values.team, 2 / 3);
  assert.equal(result.performance.coverage, 1);
  assert.equal(result.delta, 8);
  // A teammate who scored keeps an unknown result; in a 0:00 match nobody is counted as disconnected.
  assert.equal(calculateSurvivorMmr({ ...left, participants: [...base.participants.slice(0, 2), { ...connectionLost, score: 12_000 }] }, 600).performance.values.team, null);
  assert.equal(calculateSurvivorMmr({ ...left, durationLabel: "0:00" }, 600).delta, 0);
});

test("tueur parti : 0:00 ne compte pas ; plus tard, la partie compte telle que Behaviour l'enregistre", () => {
  const killer = (survivalTimeLabel: string | null, resultLabel: string | null = "The Entity Hungers...") =>
    ({ name: "The Unknown", role: "killer" as const, score: 0, imageUrl: null, valueLabel: null, survivalTimeLabel, resultLabel });
  const unknown = (name: string) => ({ name, role: "survivor" as const, score: 0, imageUrl: null, valueLabel: null, survivalTimeLabel: "0:00", resultLabel: null });
  // Real case: the killer leaves during loading, Behaviour shows a 0:00 match without results, only emblems.
  const notPlayed = { ...performanceMatch("killer-left-at-load"), resultLabel: null, score: 0, durationLabel: "0:00", emblemIconUrls: [],
    emblemIconLabels: ["Lightbringer - Silver", "Benevolent - Silver", "Evader - Bronze", "Unbroken - Silver"],
    participants: [unknown("Zarina"), unknown("Meg"), killer("0:00")] };
  const voided = calculateSurvivorMmr(notPlayed, 787);
  assert.equal(voided.delta, 0);
  assert.equal(voided.performance.finalScore, null);
  assert.equal(voided.performance.reliability, "insufficient");
  assert.equal(voided.reason, NOT_PLAYED_REASON);
  assert.ok(voided.performance.anomalies.includes(NOT_PLAYED_REASON));
  // v5 voided it too; v4 rated these emblems: −5 at 787 MMR, as in the reported match.
  assert.equal(calculateSurvivorMmr({ ...notPlayed, durationLabel: "9:12" }, 787).delta, -5);
  assert.equal(calculateSurvivorMmr({ ...notPlayed, participants: [] }, 787).delta, 0, "a 0:00 match never counts");
  // Lights Out case: teammates shown as sacrificed at 0:00.
  assert.equal(calculateSurvivorMmr({ ...notPlayed, queueLabel: "Lights Out", participants: performanceMatch("lo", 4, false, false).participants }, 600).delta, 0);
  // The killer leaves mid-match: survivors still alive are shown as escaped and gain as for a real escape.
  const midMatch = { ...performanceMatch("killer-left", 3, true), durationLabel: "8:37", participants: [...performanceMatch().participants, killer("0:00")] };
  const present = { ...midMatch, participants: [...midMatch.participants.slice(0, 3), killer("8:37")] };
  assert.ok(calculateSurvivorMmr(midMatch, 600).delta > 0);
  assert.equal(calculateSurvivorMmr(midMatch, 600).delta, calculateSurvivorMmr(present, 600).delta);
  // The killer leaves at the very end: survivors already sacrificed really lost.
  const sacrificed = { ...midMatch, resultLabel: "Sacrificed", emblemIconUrls: [], emblemIconLabels: ["Lightbringer - Silver", "Benevolent - Bronze", "Evader - Silver", "Unbroken - Bronze"] };
  assert.ok(calculateSurvivorMmr(sacrificed, 600).delta < 0);
  // A survivor who disconnected keeps the v4 penalty, even in a 0:00 match.
  const leftFirst = { ...midMatch, resultLabel: "Disconnected", score: 0, emblemIconUrls: [] };
  assert.equal(calculateSurvivorMmr(leftFirst, 600).delta, -11);
  assert.equal(calculateSurvivorMmr({ ...leftFirst, durationLabel: "0:00" }, 600).delta, -11);
  // A match that was not played keeps the rating.
  const history = calculateMmrHistory([performanceMatch("a"), { ...notPlayed, playedAt: "2026-01-02T00:00:00.000Z" }]);
  assert.equal(history[1]!.before, history[1]!.after);
});

test("annulation sans variation, plancher sans MMR négatif, plafond respecté", () => {
  assert.equal(calculateSurvivorMmr({ ...performanceMatch(), resultLabel: "Cancelled" }, 600).delta, 0);
  assert.equal(calculateSurvivorMmr({ ...performanceMatch("loss", 0, false, false), score: 0 }, 2).delta, -2);
  assert.equal(calculateSurvivorMmr(performanceMatch(), config.maximumRating).delta, 0);
});

test("historique déterministe : doublons, ordre des participants, rétroactivité et anciens réglages", () => {
  const a = performanceMatch("a");
  const b = { ...performanceMatch("b"), playedAt: "2026-01-02T00:00:00.000Z" };
  const c = { ...performanceMatch("c"), playedAt: "2026-01-03T00:00:00.000Z" };
  const expected = calculateMmrHistory([a, b, c]);
  assert.deepEqual(calculateMmrHistory([c, b, a, a]), expected);
  assert.equal(calculateMmrHistory([{ ...a, id: "shared-a", sharedMatchId: "a".repeat(64) }, { ...a, id: "shared-b", sharedMatchId: "a".repeat(64) }]).length, 1);
  assert.deepEqual(calculateMmrHistory([{ ...a, participants: [...a.participants].reverse() }, b, c]), expected);
  // Survivor ratings are rebuilt from performances: a former survivor setting is ignored.
  assert.deepEqual(calculateMmrHistory([a, b, c], { "1v4-survivor": { matchId: "c", at: c.playedAt!, rating: 9000 } }), expected);
  const corrected = calculateMmrHistory([{ ...a, emblemIconUrls: [], resultLabel: null, participants: [] }, b, c]);
  assert.equal(corrected[1]!.before, 600);
  assert.equal(expected[1]!.before, 616);
  const reverse = calculateMmrHistory([performanceMatch("b"), performanceMatch("a")]);
  assert.deepEqual(reverse.map(e => e.matchId), ["a", "b"]);
});
