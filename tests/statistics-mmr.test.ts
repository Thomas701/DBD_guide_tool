import assert from "node:assert/strict";
import test from "node:test";

import { DISCONNECTION_LOSS_CANCELED } from "../src/services/killer-mmr.js";
import { calculateMmrHistory, isMvpMatch } from "../src/services/statistics-mmr.js";
import type { MatchHistoryEntry, MatchHistoryParticipant } from "../src/services/statistics.js";

test("calcule le MMR chronologiquement et sépare chaque tueur", () => {
  const events = calculateMmrHistory([
    match("nurse-2", "2026-01-04T00:00:00.000Z", "killer", "The Nurse", [dead(), dead(), survivor(1), survivor(2)]),
    match("survivor-win", "2026-01-01T00:00:00.000Z", "survivor", "Jake Park", [survivor(10), survivor(20), survivor(40)], 30),
    match("dredge", "2026-01-03T00:00:00.000Z", "killer", "The Dredge", [dead(), dead(), dead(), dead()]),
    match("nurse-1", "2026-01-02T00:00:00.000Z", "killer", "The Nurse", [dead(), survivor(1), survivor(2), survivor(3)]),
  ]);

  assert.deepEqual(events.map(({ matchId, before, delta, after }) => ({ matchId, before, delta, after })), [
    { matchId: "survivor-win", before: 600, delta: 0, after: 600 },
    { matchId: "nurse-1", before: 600, delta: -4, after: 596 },
    { matchId: "dredge", before: 600, delta: 8, after: 608 },
    { matchId: "nurse-2", before: 596, delta: 0, after: 596 },
  ]);
});

test("le MMR tueur évalue chaque survivant et ses emblèmes, avec un seuil personnel", () => {
  const emblems = (level: number, devout = level) => ["Gatekeeper", "Malicious", "Chaser"].map(name => `https://assets.live.bhvraccount.com/emblems/Emblem_Killer_${name}_${level}.png`)
    .concat(`https://assets.live.bhvraccount.com/emblems/Emblem_Killer_Devout_${devout}.png`);
  const perfect = { ...match("perfect", "2026-01-01T00:00:00.000Z", "killer", "The Nurse", [dead(), dead(), dead(), dead()]), emblemIconUrls: emblems(4) };
  const worst = { ...match("worst", "2026-01-01T00:00:00.000Z", "killer", "The Nurse", [survivor(1), survivor(2), survivor(3), survivor(4)]), emblemIconUrls: emblems(0) };
  assert.deepEqual(calculateMmrHistory([perfect]).map(event => [event.delta, event.performance?.finalScore]), [[16, 100]]);
  assert.deepEqual(calculateMmrHistory([worst]).map(event => [event.delta, event.performance?.finalScore]), [[-16, 0]]);
  // Devout uses the game's reinforced scale: Iridescent Devout is worth more than any other Iridescent emblem.
  const devout = { ...perfect, id: "devout", emblemIconUrls: emblems(2, 4) };
  const chaser = { ...perfect, id: "chaser", emblemIconUrls: emblems(2).map(url => url.replace("Chaser_2", "Chaser_4")) };
  assert.ok(calculateMmrHistory([devout])[0]!.performance!.finalScore! > calculateMmrHistory([chaser])[0]!.performance!.finalScore!);
  // A strong killer must keep performing: the same 3K is a loss at 1 400 MMR.
  const threeKills = match("three", "2026-01-01T00:00:00.000Z", "killer", "The Nurse", [dead(), dead(), dead(), survivor(1)]);
  const high = calculateMmrHistory([threeKills], { "1v4-killer:the nurse": { matchId: "0", at: "2025-01-01T00:00:00.000Z", rating: 1400 } });
  assert.equal(high[0]!.before, 1400);
  assert.ok(high[0]!.delta < 0);
});

test("identifie les MVP survivant et tueur", () => {
  assert.equal(isMvpMatch(match("survivor-mvp", "2026-01-01T00:00:00.000Z", "survivor", "Jake Park", [survivor(10), survivor(20), survivor(30)], 40)), true);
  assert.equal(isMvpMatch(match("survivor-not-mvp", "2026-01-01T00:00:00.000Z", "survivor", "Jake Park", [survivor(50)], 40)), false);
  assert.equal(isMvpMatch(match("killer-mvp", "2026-01-01T00:00:00.000Z", "killer", "The Nurse", [dead(), dead(), dead(), dead()])), true);
  assert.equal(isMvpMatch(match("killer-not-mvp", "2026-01-01T00:00:00.000Z", "killer", "The Nurse", [dead(), dead(), dead(), survivor(20)])), false);
});

test("le MMR tueur attend les résultats manquants ; déconnexion et abandon comptent comme éliminations", () => {
  const unknown = { ...survivor(9000), resultLabel: null };
  const nurse = match("nurse", "2026-11-26T15:30:00.000Z", "killer", "The Nurse", [dead(), dead(), unknown, unknown]);
  const corrected = { ...nurse, participants: [
    dead(), dead(), { ...unknown, resultLabel: "Surrendered" }, { ...unknown, resultLabel: "Disconnected" },
  ] };
  assert.equal(calculateMmrHistory([nurse])[0]?.reason, "Résultats survivants incomplets");
  assert.equal(calculateMmrHistory([nurse])[0]?.delta, 0);
  assert.equal(calculateMmrHistory([{ ...nurse, participants: [dead(), unknown, unknown, survivor(100)] }])[0]?.delta, 0);
  assert.equal(calculateMmrHistory([corrected])[0]?.delta, 8);
  assert.equal(calculateMmrHistory([{ ...nurse, participants: [dead(), dead(), dead()] }])[0]?.delta, 0, "un effectif incomplet n'est pas un 3/3");
});

test("un survivant déconnecté ne fait jamais perdre de MMR au tueur", () => {
  // Real case: 3 sacrifices, the fourth survivor lost the connection. Behaviour sends VE_Disconnected, which was
  // imported as no result: the survivor shows 0 points and 0:00, and v1 froze the rating of a Merciless Killer game.
  const connectionLost: MatchHistoryParticipant = { ...survivor(0), survivalTimeLabel: "0:00", resultLabel: null };
  const onryo = { ...match("onryo", "2026-12-12T03:55:00.000Z", "killer", "The Onryō", [dead(), dead(), dead(), connectionLost]), durationLabel: "13:04" };
  const [event] = calculateMmrHistory([onryo]);
  assert.equal(event?.delta, 8);
  assert.match(event!.reason, /^4 éliminations/);
  assert.equal(event?.performance?.version, "killer-performance-v2");
  assert.equal(isMvpMatch(onryo), true);
  // The killer left during loading (0:00): survivors at 0 points are not free eliminations.
  assert.equal(calculateMmrHistory([{ ...onryo, durationLabel: "0:00" }])[0]?.delta, 0);
  // A survivor who scored keeps an unknown result.
  assert.equal(calculateMmrHistory([{ ...onryo, participants: [dead(), dead(), dead(), { ...connectionLost, score: 9000 }] }])[0]?.delta, 0);

  // One survivor fewer lowers the emblems: a loss is canceled, a gain is kept.
  const oneKill = match("one-kill", "2026-01-01T00:00:00.000Z", "killer", "The Nurse", [survivor(1), survivor(2), survivor(3), dead()]);
  assert.equal(calculateMmrHistory([oneKill])[0]?.delta, -4);
  for (const left of [{ ...dead(), resultLabel: "Disconnected" }, connectionLost]) {
    const [canceled] = calculateMmrHistory([{ ...oneKill, participants: [survivor(1), survivor(2), survivor(3), left] }]);
    assert.equal(canceled?.delta, 0);
    assert.equal(canceled?.after, 600);
    assert.match(canceled!.reason, /perte annulée \(déconnexion\)$/);
    assert.ok(canceled?.performance?.anomalies.includes(DISCONNECTION_LOSS_CANCELED));
  }
  assert.equal(calculateMmrHistory([{ ...oneKill, participants: [survivor(1), survivor(2), survivor(3), { ...dead(), resultLabel: "Surrendered" }] }])[0]?.delta, -4, "un abandon n'annule pas la perte");
  const iridescent = ["Gatekeeper", "Devout", "Malicious", "Chaser"].map(name => `https://assets.live.bhvraccount.com/emblems/Emblem_Killer_${name}_4.png`);
  assert.equal(calculateMmrHistory([{ ...oneKill, emblemIconUrls: iridescent, participants: [survivor(1), survivor(2), dead(), connectionLost] }])[0]?.delta, 8);
});

test("le MMR réglé après un match recale le passé et les nouvelles parties partent de cette valeur", () => {
  const win = match("a", "2026-01-01T00:00:00.000Z", "killer", "The Nurse", [dead(), dead(), dead(), survivor(1)]);
  const anchor = { ...win, id: "b" };
  const next = { ...win, id: "c", participants: [dead(), survivor(1), survivor(2), survivor(3)] };
  const otherKiller = { ...win, id: "d", characterName: "The Trapper" };
  const adjustments = { "1v4-killer:the nurse": { matchId: anchor.id, at: anchor.importedAt, rating: 800 } };
  assert.deepEqual(calculateMmrHistory([next, otherKiller, anchor, win], adjustments)
    .map(({ matchId, before, delta, after }) => [matchId, before, delta, after]), [
    ["a", 792, 4, 796], ["b", 796, 4, 800], ["c", 800, -7, 793], ["d", 600, 4, 604],
  ]);
  assert.equal(calculateMmrHistory([next, win], adjustments)[0]?.before, 796);
});

test("sépare les modes survivant et suspend le calcul sans emblèmes", () => {
  const oneVsFour = match("one", "2026-01-01T00:00:00.000Z", "survivor", "Meg Thomas", [survivor(20), survivor(30), survivor(40)], 10);
  const twoVsEight = { ...match("two", "2026-01-02T00:00:00.000Z", "survivor", "Jake Park", [survivor(10), survivor(20), survivor(30)], 20), queueLabel: "2v8" };
  const events = calculateMmrHistory([oneVsFour, twoVsEight]);

  assert.deepEqual(events.map(({ mode, delta, after }) => ({ mode, delta, after })), [
    { mode: "1v4-survivor", delta: 0, after: 600 },
    { mode: "2v8-survivor", delta: 0, after: 600 },
  ]);
});

test("un mode spécial ne modifie jamais les séries MMR normales", () => {
  const normal = match("normal", "2026-11-07T00:00:00.000Z", "killer", "The Dredge", [dead(), dead(), dead(), dead()]);
  const special = { ...normal, id: "lights-out", playedAt: "2026-11-07T01:00:00.000Z", queueLabel: "Lights Out" };
  const unknownMode = { ...normal, id: "future-mode", queueLabel: "Autre mode" };
  const legacy = { ...normal, id: "legacy", resultLabel: "Lights Out Merciless Killer" };
  const next = { ...normal, id: "next", playedAt: "2026-11-07T02:00:00.000Z" };
  assert.deepEqual(calculateMmrHistory([normal, special, unknownMode, legacy, next]).map(event => [event.matchId, event.before, event.after]), [
    ["legacy", 600, 608], ["normal", 600, 608], ["lights-out", 608, 616], ["next", 608, 616],
  ]);
});

test("Lights Out utilise les mêmes gains survivant dans un classement séparé", () => {
  const normal = match("normal-survivor", "2026-11-07T00:00:00.000Z", "survivor", "Jake Park", [survivor(10), survivor(20), survivor(30)], 40);
  const lights = { ...normal, id: "lights-win", queueLabel: "Lights Out", playedAt: "2026-11-07T01:00:00.000Z" };
  const loss = { ...lights, id: "lights-loss", score: 0, playedAt: "2026-11-07T02:00:00.000Z" };
  const events = calculateMmrHistory([normal, lights, loss]);
  assert.deepEqual(events.map(event => [event.mode, event.delta, event.before, event.after]), [
    ["1v4-survivor", 0, 600, 600], ["lights-out-survivor", 0, 600, 600], ["lights-out-survivor", 0, 600, 600],
  ]);
});

function match(id: string, playedAt: string, role: "killer" | "survivor", characterName: string, participants: MatchHistoryParticipant[], score: number | null = 20_000): MatchHistoryEntry {
  return {
    id,
    role,
    characterName,
    resultLabel: null,
    score,
    characterImageUrl: null,
    perkIconUrls: [],
    perkIconLabels: [],
    equipmentIconUrls: [],
    equipmentIconLabels: [],
    participants,
    mapName: null,
    mapImageUrl: null,
    playedAt,
    playedAtLabel: null,
    durationLabel: null,
    queueLabel: null,
    sourceUrl: "https://stats.deadbydaylight.com/match-history/",
    importedAt: playedAt,
  };
}

function survivor(score: number): MatchHistoryParticipant {
  return { name: null, role: "survivor", imageUrl: null, score, valueLabel: null, survivalTimeLabel: null, resultLabel: "Escaped" };
}

function dead(): MatchHistoryParticipant {
  return { ...survivor(10_000), resultLabel: "Sacrificed" };
}
