// Replays a production export with the current performance MMR (survivor v3, killer v1) and reports
// distributions, data quality and weight sensitivity, without modifying anything.
//   node scripts/analyze-survivor-mmr.mjs backup.json [report.json]
// The export has the shape {result:[{backup:{matches, profiles, statistics}}]} (or {backup} / the backup itself).
import assert from "node:assert/strict";
import { readFile, writeFile } from "node:fs/promises";
import { calculateMmrHistory } from "../dist/src/services/statistics-mmr.js";
import { SURVIVOR_MMR_CONFIG as survivorConfig } from "../dist/src/services/survivor-mmr.js";
import { KILLER_MMR_CONFIG as killerConfig } from "../dist/src/services/killer-mmr.js";

const [input, output = ".tmp-performance-mmr-simulation.json"] = process.argv.slice(2);
assert.ok(input, "Usage: node scripts/analyze-survivor-mmr.mjs backup.json [rapport.json]");
const payload = JSON.parse(await readFile(input, "utf8"));
const backup = payload.result?.[0]?.backup ?? payload.backup ?? payload;
assert.ok(Array.isArray(backup.matches) && Array.isArray(backup.profiles), "Export de production attendu.");
const adjustments = new Map((backup.statistics ?? []).map(s => [s.user_id, s.mmr_adjustments ?? {}]));
const byUser = new Map(backup.profiles.map(p => [p.user_id, []]));
for (const row of backup.matches) if (!row.deleted) {
  assert.ok(byUser.has(row.user_id), "Partie sans profil enregistré.");
  assert.equal(row.entry.id, row.match_id, "Identifiants d’archive incohérents.");
  byUser.get(row.user_id).push(row.entry);
}

const mean = values => values.length ? values.reduce((a, b) => a + b, 0) / values.length : null;
const stats = values => {
  const sorted = [...values].sort((a, b) => a - b);
  return { count: values.length, mean: mean(values), min: sorted[0] ?? null, max: sorted.at(-1) ?? null,
    distribution: [[0, 499], [500, 699], [700, 899], [900, 1199], [1200, 1599], [1600, Infinity]].map(([min, max]) => ({ min, max: Number.isFinite(max) ? max : null, count: values.filter(v => v >= min && v <= max).length })) };
};

function replay(survivor = survivorConfig, killer = killerConfig) {
  const finals = [], events = [];
  for (const [userId, matches] of byUser) {
    const history = calculateMmrHistory(matches, adjustments.get(userId) ?? {}, survivor, killer);
    assert.deepEqual(history, calculateMmrHistory([...matches].reverse(), adjustments.get(userId) ?? {}, survivor, killer), "Recalcul dépendant de l’ordre d’import.");
    const series = new Map();
    for (const event of history) series.set(`${event.mode}:${event.killerName?.toLowerCase() ?? ""}`, event);
    for (const last of series.values()) finals.push({ userId, mode: last.mode, killer: last.killerName, rating: last.after });
    events.push(...history.map(event => ({ userId, ...event })));
  }
  return { finals, events };
}

const base = replay();
const reliability = side => Object.fromEntries(["complete", "degraded", "insufficient"].map(key => [key, base.events.filter(e => e.performance?.side === side && e.performance.reliability === key).length]));
const variants = {
  survivorWithoutEmblems: replay({ ...survivorConfig, weights: { ...survivorConfig.weights, emblems: 0 } }),
  survivorWithoutTeam: replay({ ...survivorConfig, weights: { ...survivorConfig.weights, team: 0 } }),
  killerResultOnly: replay(survivorConfig, { ...killerConfig, weights: { ...killerConfig.weights, emblems: 0 } }),
};
const summary = {
  versions: [survivorConfig.version, killerConfig.version], backupAt: backup.at ?? null, profiles: byUser.size,
  survivor: { reliability: reliability("survivor"), ratings: Object.fromEntries([...new Set(base.finals.filter(f => f.mode.endsWith("survivor")).map(f => f.mode))].map(mode => [mode, stats(base.finals.filter(f => f.mode === mode).map(f => f.rating))])) },
  killer: { reliability: reliability("killer"), ratings: stats(base.finals.filter(f => f.mode.endsWith("killer")).map(f => f.rating)) },
  sensitivity: Object.fromEntries(Object.entries(variants).map(([name, variant]) => [name, {
    meanFinalRating: mean(variant.finals.map(f => f.rating)),
    changedDeltas: variant.events.filter((event, index) => event.delta !== base.events[index]?.delta).length,
  }])),
};
await writeFile(output, `${JSON.stringify({ summary, finals: base.finals, events: base.events }, null, 2)}\n`);
console.log(JSON.stringify(summary, null, 2));
