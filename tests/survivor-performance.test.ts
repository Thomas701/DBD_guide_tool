import assert from "node:assert/strict";
import test from "node:test";
import { calculateMmrHistory } from "../src/services/statistics-mmr.js";
import { calculateSurvivorMmr, expectedSurvivorPerformance, survivorEmblem, SURVIVOR_MMR_CONFIG as config } from "../src/services/survivor-mmr.js";
import { performanceMatch } from "./fixtures/survivor-mmr.js";


test("mort et contribution excellente : +8 ; évasion sans contribution : −8", () => {
  const dead = calculateSurvivorMmr(performanceMatch("dead", 4, false), 600);
  assert.equal(dead.performance.finalScore, 76.25);
  assert.equal(dead.delta, 8);
  const escaped = calculateSurvivorMmr({ ...performanceMatch("escaped", 0, true, false), score: 0 }, 600);
  assert.equal(escaped.performance.finalScore, 23.75);
  assert.equal(escaped.delta, -8);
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
  const sample = { ...performanceMatch("seventy", 3, true, false), score: null };
  assert.equal(calculateSurvivorMmr(sample, 600).delta, 6);
  assert.equal(calculateSurvivorMmr(sample, 1400).delta, -4);
  assert.equal(calculateSurvivorMmr(sample, 1400).performance.expectationSource, "internal-reference");
  assert.ok(expectedSurvivorPerformance(1000) - expectedSurvivorPerformance(999) < 0.001);
});
test("Bloodpoints élevés et mauvais emblèmes ne garantissent pas un gain ; l’altruisme est significatif", () => {
  assert.ok(calculateSurvivorMmr(performanceMatch("bp", 0, true, false), 600).delta < 0);
  const high = performanceMatch("altruism", 2, false, true);
  const low = { ...high, emblemIconUrls: high.emblemIconUrls!.map(url => url.replace("Benevolent_2", "Benevolent_0")) };
  assert.equal(calculateSurvivorMmr(high, 600).performance.finalScore! - calculateSurvivorMmr(low, 600).performance.finalScore!, 9.5);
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
  const sample = { ...performanceMatch("constant", 3, true, false), score: null };
  const matches = Array.from({ length: 1000 }, (_, index) => ({ ...sample, id: `constant-${String(index).padStart(4, "0")}`,
    playedAt: new Date(Date.UTC(2026, 0, 1) + index * 60_000).toISOString() }));
  const events = calculateMmrHistory(matches);
  assert.equal(events.at(-1)!.after, events[499]!.after);
  assert.ok(events.at(-1)!.after > 980 && events.at(-1)!.after < 1100);
  assert.equal(events.at(-1)!.delta, 0);
});
test("absence, Aucun et contradictions d’emblèmes sont distingués", () => {
  const zero = performanceMatch("none", 0);
  assert.equal(survivorEmblem(zero, "Lightbringer"), 0);
  assert.equal(survivorEmblem({ emblemIconUrls: [], emblemIconLabels: [] }, "Lightbringer"), null);
  assert.equal(survivorEmblem({ ...zero, emblemIconLabels: ["Lightbringer - Gold"] }, "Lightbringer"), null);
  assert.equal(survivorEmblem({ emblemIconLabels: ["Lightbringer - Iridescent"] }, "Lightbringer"), 1);
  const missing = { ...performanceMatch(), emblemIconUrls: [], score: 40_000 };
  assert.equal(calculateSurvivorMmr(missing, 600).performance.reliability, "insufficient");
  assert.equal(calculateSurvivorMmr(missing, 600, 7).delta, 0);
  assert.equal(calculateSurvivorMmr(missing, 600, 7).performance.streakMultiplier, 1);
});
test("données partielles : redistribution avec réduction de confiance, équipe incomplète non inventée", () => {
  const partial = { ...performanceMatch(), resultLabel: null, participants: [] };
  const p = calculateSurvivorMmr(partial, 600).performance;
  assert.equal(p.reliability, "degraded");
  assert.equal(p.values.escape, null);
  assert.equal(p.values.team, null);
  assert.equal(p.coverage, 0.6);
  assert.equal(p.score, 80);
  const oneEmblem = { ...partial, emblemIconUrls: partial.emblemIconUrls!.slice(0, 1) };
  assert.equal(calculateSurvivorMmr(oneEmblem, 600).delta, 0);
});
test("scores invalides ignorés, annulation sans variation, plancher sans MMR négatif", () => {
  for (const score of [-1, 40001, 1e300, Infinity, NaN, null]) assert.equal(calculateSurvivorMmr({ ...performanceMatch(), score }, 600).performance.bloodpointContribution, null);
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
  assert.deepEqual(calculateMmrHistory([c, b, a]), calculateMmrHistory([a, b, c]));
  assert.deepEqual(calculateMmrHistory([{ ...a, participants: [...a.participants].reverse() }, b, c]), expected);
  assert.deepEqual(calculateMmrHistory([a, b, c], { "1v4-survivor": { matchId: "c", at: c.playedAt!, rating: 9000 } }), expected);
  const corrected = calculateMmrHistory([{ ...a, emblemIconUrls: [], resultLabel: null, participants: [] }, b, c]);
  assert.equal(corrected[1]!.before, 600);
  assert.equal(expected[1]!.before, 616);
  assert.equal(calculateMmrHistory([b, c])[0]!.before, 600);
  const reverse = calculateMmrHistory([performanceMatch("b"), performanceMatch("a")]);
  assert.deepEqual(reverse.map(e => e.matchId), ["a", "b"]);
});
