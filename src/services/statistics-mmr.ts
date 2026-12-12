import type { MatchHistoryEntry } from "./statistics.js";
import { calculateKillerMmr, countsAsElimination, KILLER_MMR_CONFIG, type KillerMmrConfig, type KillerPerformance } from "./killer-mmr.js";
import { calculateSurvivorMmr, SURVIVOR_MMR_CONFIG, type SurvivorMmrConfig, type SurvivorPerformance } from "./survivor-mmr.js";
import { survivorResultLabel } from "./statistics-analysis.js";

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
  performance?: SurvivorPerformance | KillerPerformance;
}

/** Administrator setting: the killer series is worth `rating` right after match `matchId`. */
export type MmrAdjustments = Record<string, { matchId: string; at: string; rating: number }>;

function mmrSeriesKey(mode: MmrMode, killerName: string | null): string {
  return killerName ? `${mode}:${killerName.toLowerCase()}` : mode;
}

/**
 * Replays every series chronologically (date, then id). Survivor ratings are shared across characters;
 * killer ratings are separate per killer. An administrator anchor sets the killer rating after its match:
 * later games continue from that value (their threshold uses it), earlier games are shifted for display.
 */
export function calculateMmrHistory(matches: readonly MatchHistoryEntry[], adjustments: MmrAdjustments = {},
  config: SurvivorMmrConfig = SURVIVOR_MMR_CONFIG, killerConfig: KillerMmrConfig = KILLER_MMR_CONFIG): MmrEvent[] {
  const ratings = new Map<string, number>();
  const streaks = new Map<string, number>();
  const anchored = new Set<string>();
  const lastBeforeAnchor = new Map<string, number>();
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
      const anchor = match.role === "killer" ? adjustments[key] : undefined;
      const afterAnchor = anchor !== undefined && (at > anchor.at || (at === anchor.at && match.id > anchor.matchId));
      if (anchor && afterAnchor && !anchored.has(key)) {
        ratings.set(key, anchor.rating);
        anchored.add(key);
      }
      const before = ratings.get(key) ?? (match.role === "survivor" ? config.initialRating : killerConfig.initialRating);
      const streak = streaks.get(key) ?? 0;
      const result = match.role === "survivor" ? calculateSurvivorMmr(match, before, streak, config) : calculateKillerMmr(match, before, streak, killerConfig);
      const after = before + result.delta;
      ratings.set(key, after);
      if (anchor && !afterAnchor) lastBeforeAnchor.set(key, after);
      streaks.set(key, result.delta === 0 ? 0 : Math.sign(result.delta) === Math.sign(streak) ? streak + Math.sign(result.delta) : Math.sign(result.delta));
      return { matchId: match.id, mode, killerName, at, delta: result.delta, before, after, reason: result.reason, performance: result.performance };
    });
  if (!lastBeforeAnchor.size) return events;
  // Games up to the anchor are shifted so that the curve reaches the administrator's value at the anchor.
  return events.map(event => {
    const key = mmrSeriesKey(event.mode, event.killerName);
    const anchor = adjustments[key];
    const raw = lastBeforeAnchor.get(key);
    if (!anchor || raw === undefined) return event;
    const isBefore = !(event.at > anchor.at || (event.at === anchor.at && event.matchId > anchor.matchId));
    if (!isBefore) return event;
    const offset = anchor.rating - raw;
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

export function isMvpMatch(match: MatchHistoryEntry): boolean {
  if (match.role === "killer") {
    const survivors = match.participants.filter((participant) => participant.role === "survivor");
    return survivors.length >= 4 && survivors.every((participant) => countsAsElimination(survivorResultLabel(participant, match)));
  }
  if (match.role !== "survivor" || match.score === null) return false;
  const otherScores = match.participants
    .filter((participant) => participant.role === "survivor" && participant.score !== null)
    .map((participant) => participant.score!);
  return otherScores.length > 0 && otherScores.every((score) => match.score! >= score);
}
