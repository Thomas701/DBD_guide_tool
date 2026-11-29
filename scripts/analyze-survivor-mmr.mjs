import assert from "node:assert/strict";
import { readFile, writeFile } from "node:fs/promises";
import { calculateMmrHistory, mmrModeForMatch } from "../dist/src/services/statistics-mmr.js";
import { survivorEscape, SURVIVOR_MMR_CONFIG as config } from "../dist/src/services/survivor-mmr.js";

const [input, output = ".tmp-survivor-simulation.json"] = process.argv.slice(2);
assert.ok(input, "Usage: node scripts/analyze-survivor-mmr.mjs backup.json [rapport.json]");
const payload = JSON.parse(await readFile(input, "utf8"));
const backup = payload.result?.[0]?.backup ?? payload.backup ?? payload;
assert.ok(Array.isArray(backup.matches) && Array.isArray(backup.profiles), "Export de production attendu.");
const byUser = new Map(backup.profiles.map(p => [p.user_id, []]));
for (const row of backup.matches) if (!row.deleted) {
  assert.ok(byUser.has(row.user_id), "Partie sans profil enregistré.");
  assert.equal(row.entry.id, row.match_id, "Identifiants d’archive incohérents.");
  byUser.get(row.user_id).push(row.entry);
}
const mean = values => values.length ? values.reduce((a, b) => a + b, 0) / values.length : null;
const stats = values => {
  const sorted = [...values].sort((a, b) => a - b), average = mean(values);
  return { count: values.length, mean: average, median: sorted.length ? (sorted[Math.floor((sorted.length - 1) / 2)] + sorted[Math.floor(sorted.length / 2)]) / 2 : null,
    min: sorted[0] ?? null, max: sorted.at(-1) ?? null, standardDeviation: average === null ? null : Math.sqrt(mean(values.map(v => (v - average) ** 2))),
    distribution: [[0, 399], [400, 599], [600, 799], [800, 999], [1000, Infinity]].map(([min, max]) => ({ min, max: Number.isFinite(max) ? max : null, count: values.filter(v => v >= min && v <= max).length })) };
};
// Retired algorithm retained only for migration comparison, never used by the app.
const legacyDelta = match => {
  const peers = match.participants.filter(p => p.role === "survivor" && typeof p.score === "number");
  if (typeof match.score !== "number" || !peers.length) return 0;
  return peers.filter(p => p.score < match.score).length > peers.length / 2 ? 9 : peers.filter(p => p.score > match.score).length > peers.length / 2 ? -9 : 0;
};
const base = [], legacy = [], finalEvents = [];
let duplicateIds = 0, duplicateSharedIds = 0, anomalousBloodpoints = 0, missingDates = 0;
for (const [userId, matches] of byUser) {
  const seen = new Set(), shared = new Set();
  for (const match of matches) {
    if (seen.has(match.id)) duplicateIds++; seen.add(match.id);
    if (match.sharedMatchId) { if (shared.has(match.sharedMatchId)) duplicateSharedIds++; shared.add(match.sharedMatchId); }
    if (!match.playedAt) missingDates++;
    if (match.role === "survivor" && typeof match.score === "number" && (match.score < 0 || match.score > config.bloodpointCap)) anomalousBloodpoints++;
  }
  const events = calculateMmrHistory(matches);
  assert.deepEqual(events, calculateMmrHistory([...matches].reverse()), "Recalcul dépendant de l’ordre d’import.");
  finalEvents.push(...events.filter(e => e.performance).map(e => ({ userId, ...e })));
  const adjustments = backup.statistics.find(s => s.user_id === userId)?.mmr_adjustments ?? {};
  for (const mode of new Set(events.filter(e => e.performance).map(e => e.mode))) {
    const selected = matches.filter(m => m.role === "survivor" && mmrModeForMatch(m) === mode);
    const anchor = adjustments[mode];
    const old = anchor ? anchor.rating + selected.filter(m => (m.playedAt ?? m.importedAt) > anchor.at || ((m.playedAt ?? m.importedAt) === anchor.at && m.id > anchor.matchId)).reduce((s, m) => s + legacyDelta(m), 0)
      : config.initialRating + selected.reduce((s, m) => s + legacyDelta(m), 0);
    const wins = selected.filter(m => survivorEscape(m.resultLabel) === 1).length;
    const losses = selected.filter(m => survivorEscape(m.resultLabel) === 0).length;
    base.push({ userId, mode, rating: events.filter(e => e.mode === mode).at(-1).after, wins, losses });
    legacy.push({ userId, mode, rating: old, wins, losses });
  }
}
assert.equal(duplicateIds, 0, "Doublons d’identifiant détectés.");
const variants = [
  ["Évasion prioritaire", 50, 15, 35], ["Équilibrée", 40, 15, 45],
  ["Performance prioritaire", 25, 15, 60], ["Performance dominante", 15, 10, 75],
];
function replayVariant(custom) {
  const ratings = [], events = [];
  for (const matches of byUser.values()) {
    const history = calculateMmrHistory(matches, {}, custom).filter(e => e.performance);
    for (const mode of new Set(history.map(e => e.mode))) ratings.push(history.filter(e => e.mode === mode).at(-1).after);
    events.push(...history);
  }
  return { ratings, events };
}
const configurations = variants.map(([name, escape, team, actions]) => {
  const weights = { ...config.weights, escape, team };
  for (const key of ["objectives", "altruism", "chase", "survival"]) weights[key] = config.weights[key] * actions / 60;
  const replay = replayVariant({ ...config, weights });
  return { name, ratings: stats(replay.ratings), gains: mean(replay.events.filter(e => e.delta > 0).map(e => e.delta)), losses: mean(replay.events.filter(e => e.delta < 0).map(e => e.delta)) };
});
const sensitivityConfigs = {
  bloodpoints: { ...config, bloodpointInfluence: 0 },
  stability: { ...config, performanceScale: Number.MAX_VALUE },
  altruism: { ...config, weights: { ...config.weights, altruism: 0 } },
  team: { ...config, weights: { ...config.weights, team: 0 } },
  emblems: { ...config, weights: { ...config.weights, objectives: 0, altruism: 0, chase: 0, survival: 0 } },
};
const sensitivity = Object.fromEntries(Object.entries(sensitivityConfigs).map(([key, custom]) => {
  const alternative = replayVariant(custom);
  return [key, { meanFinalRatingWithoutCriterion: mean(alternative.ratings), meanFinalRatingDifference: mean(base.map(x => x.rating)) - mean(alternative.ratings), changedMatchDeltas: alternative.events.filter((e, i) => e.delta !== finalEvents[i]?.delta).length }];
}));
const oldMean = mean(legacy.map(x => x.rating)), newMean = mean(base.map(x => x.rating));
const covariance = mean(base.map((x, i) => (x.rating - newMean) * (legacy[i].rating - oldMean)));
const denominator = stats(base.map(x => x.rating)).standardDeviation * stats(legacy.map(x => x.rating)).standardDeviation;
const reliability = Object.fromEntries(["complete", "degraded", "insufficient"].map(key => [key, finalEvents.filter(e => e.performance.reliability === key).length]));
const entryById = new Map(backup.matches.map(m => [`${m.user_id}:${m.match_id}`, m.entry]));
const dead = finalEvents.filter(e => survivorEscape(entryById.get(`${e.userId}:${e.matchId}`).resultLabel) === 0);
const escaped = finalEvents.filter(e => survivorEscape(entryById.get(`${e.userId}:${e.matchId}`).resultLabel) === 1);
const rankingChanges = [...new Set(base.map(x => x.mode))].map(mode => {
  const rank = (a, b) => b.rating - a.rating || b.wins - a.wins || a.losses - b.losses || a.userId.localeCompare(b.userId);
  const sortedOld = legacy.filter(x => x.mode === mode).sort(rank);
  const sortedNew = base.filter(x => x.mode === mode).sort(rank);
  return { mode, changedPositions: sortedNew.filter((x, i) => x.userId !== sortedOld[i].userId).length, maximumMovement: Math.max(...sortedNew.map((x, i) => Math.abs(i - sortedOld.findIndex(o => o.userId === x.userId)))),
    old: sortedOld.map(x => x.rating), updated: sortedNew.map(x => x.rating) };
});
const summary = { version: config.version, backupAt: backup.at, profiles: byUser.size, playersWithSurvivorGames: new Set(finalEvents.map(e => e.userId)).size,
  rawMatches: backup.matches.length, survivorMatches: finalEvents.length, reliability, missingDates, anomalousBloodpoints, duplicateIds, duplicateSharedIds,
  legacy: stats(legacy.map(x => x.rating)), updated: stats(base.map(x => x.rating)), meanRatingChange: newMean - oldMean,
  correlation: denominator ? covariance / denominator : null, gain: stats(finalEvents.filter(e => e.delta > 0).map(e => e.delta)), loss: stats(finalEvents.filter(e => e.delta < 0).map(e => e.delta)),
  deadGainingPercent: dead.length ? 100 * dead.filter(e => e.delta > 0).length / dead.length : null,
  escapedLosingPercent: escaped.length ? 100 * escaped.filter(e => e.delta < 0).length / escaped.length : null,
  deadWithUsableData: dead.filter(e => e.performance.reliability !== "insufficient").length,
  deadGainingWithUsableDataPercent: 100 * dead.filter(e => e.delta > 0).length / dead.filter(e => e.performance.reliability !== "insufficient").length,
  escapedWithUsableData: escaped.filter(e => e.performance.reliability !== "insufficient").length,
  escapedLosingWithUsableDataPercent: 100 * escaped.filter(e => e.delta < 0).length / escaped.filter(e => e.performance.reliability !== "insufficient").length,
  perMode: [...new Set(finalEvents.map(e => e.mode))].map(mode => ({ mode, count: finalEvents.filter(e => e.mode === mode).length,
    reliability: Object.fromEntries(["complete", "degraded", "insufficient"].map(key => [key, finalEvents.filter(e => e.mode === mode && e.performance.reliability === key).length])) })),
  configurations, sensitivity, rankingChanges };
await writeFile(output, JSON.stringify({ summary, events: finalEvents, standings: base, legacyStandings: legacy }, null, 2));
console.log(JSON.stringify(summary, null, 2));
