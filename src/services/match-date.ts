import type { MatchHistoryEntry } from "./statistics.js";

const formatter = new Intl.DateTimeFormat("fr-FR", { dateStyle: "short", timeStyle: "short", timeZone: "UTC" });
export function formatMatchDate(match: Pick<MatchHistoryEntry, "playedAt" | "playedAtLabel">): string {
  const date = match.playedAt ? new Date(match.playedAt) : null;
  // Imported match timestamps encode the source's wall clock with a Z suffix.
  return date && Number.isFinite(date.getTime()) ? formatter.format(date) : match.playedAtLabel ?? "Date inconnue";
}
