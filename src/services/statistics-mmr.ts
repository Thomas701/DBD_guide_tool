import type { MatchHistoryEntry } from "./statistics.js";
import { calculateSurvivorMmr, SURVIVOR_MMR_CONFIG, type SurvivorPerformance } from "./survivor-mmr.js";

export const INITIAL_MMR = 600;

export type MmrMode = "1v4-survivor" | "2v8-survivor" | "1v4-killer" | "2v8-killer" | "lights-out-survivor" | "lights-out-killer";

export interface MmrEvent {
  matchId: string;
  mode: MmrMode;
  killerName: string | null;
  at: string;
  delta: number;
  before: number;
  after: number;
  reason: string;
  performance?: SurvivorPerformance;
}

export type MmrAdjustments = Record<string, { matchId: string; at: string; rating: number }>;

function mmrSeriesKey(mode: MmrMode, killerName: string | null): string {
  return killerName ? `${mode}:${killerName.toLowerCase()}` : mode;
}

export function calculateMmrHistory(matches: readonly MatchHistoryEntry[], adjustments: MmrAdjustments = {}, config = SURVIVOR_MMR_CONFIG): MmrEvent[] {
  const ratings = new Map<string, number>();
  const offsets = new Map<string, number>();
  const streaks = new Map<string, number>();
  const seen = new Set<string>();
  const seenShared = new Set<string>();
  const events = matches
    .map(match => ({ match, at: match.playedAt ?? match.importedAt }))
    .filter(({ match }) => match.role !== "unknown" && mmrModeForMatch(match) !== null)
    .sort((left, right) => compareMatchIds(left.at, right.at) || compareMatchIds(left.match.id, right.match.id))
    .filter(({ match }) => {
      if (seen.has(match.id)) return false;
      seen.add(match.id);
      if (match.role === "survivor" && match.sharedMatchId) {
        if (seenShared.has(match.sharedMatchId)) return false;
        seenShared.add(match.sharedMatchId);
      }
      return true;
    })
    .map(({ match, at }): MmrEvent => {
      const mode = mmrModeForMatch(match)!;
      const killerName = match.role === "killer" ? match.characterName : null;
      const key = mmrSeriesKey(mode, killerName);
      const before = ratings.get(key) ?? (match.role === "survivor" ? config.initialRating : INITIAL_MMR);
      const result: { delta: number; reason: string; performance?: SurvivorPerformance } = match.role === "survivor" ? calculateSurvivorMmr(match, before, streaks.get(key) ?? 0, config) : killerMmrChange(match);
      const { delta, reason } = result;
      const after = before + delta;
      ratings.set(key, after);
      const previous = streaks.get(key) ?? 0;
      streaks.set(key, delta === 0 ? 0 : Math.sign(delta) === Math.sign(previous) ? previous + Math.sign(delta) : Math.sign(delta));
      const anchor = match.role === "killer" ? adjustments[key] : undefined;
      if (anchor) {
        if (!offsets.has(key)) offsets.set(key, anchor.rating - INITIAL_MMR);
        if (at < anchor.at || (at === anchor.at && match.id <= anchor.matchId)) offsets.set(key, anchor.rating - after);
      }
      return { matchId: match.id, mode, killerName, at, delta, before, after, reason, ...(result.performance ? { performance: result.performance } : {}) };
    });
  if (!offsets.size) return events;
  return events.map(event => {
    const offset = offsets.get(mmrSeriesKey(event.mode, event.killerName)) ?? 0;
    return { ...event, before: event.before + offset, after: event.after + offset };
  });
}

function compareMatchIds(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}

export function mmrModeForMatch(match: MatchHistoryEntry): MmrMode | null {
  const lightsOut = /^lights?\s*out$/i.test(match.queueLabel ?? "") || /\bLights Out\b/i.test(match.resultLabel ?? "");
  if (match.queueLabel && !["1v4", "2v8"].includes(match.queueLabel) && !lightsOut) return null;
  const queue = lightsOut ? "lights-out" : match.queueLabel === "2v8" ? "2v8" : "1v4";
  return `${queue}-${match.role === "killer" ? "killer" : "survivor"}`;
}

function killerMmrChange(match: MatchHistoryEntry): { delta: number; reason: string } {
    const survivors = match.participants.filter(participant => participant.role === "survivor");
    const eliminations = survivors.filter(participant => countsAsElimination(participant.resultLabel)).length;
    const escapes = survivors.filter(participant => /escaped|évasion|échapp/i.test(participant.resultLabel ?? "")).length;
    const possibleEliminations = survivors.length - escapes;
    const delta = eliminations >= 3 ? 9 : possibleEliminations < 2 ? -9 : 0;
    const incomplete = eliminations < 3 && possibleEliminations >= 2 && possibleEliminations !== eliminations;
    return { delta, reason: incomplete ? "Résultats survivants incomplets" : `${eliminations} élimination${eliminations === 1 ? "" : "s"}` };
}

export function isMvpMatch(match: MatchHistoryEntry): boolean {
  if (match.role === "killer") {
    const survivors = match.participants.filter((participant) => participant.role === "survivor");
    return survivors.length >= 4 && survivors.every((participant) => countsAsElimination(participant.resultLabel));
  }
  if (match.role !== "survivor" || match.score === null) return false;
  const otherScores = match.participants
    .filter((participant) => participant.role === "survivor" && participant.score !== null)
    .map((participant) => participant.score!);
  return otherScores.length > 0 && otherScores.every((score) => match.score! >= score);
}

function countsAsElimination(label: string | null): boolean {
  return /dead|killed|sacrificed|mori|disconnected|surrendered/i.test(label ?? "");
}
