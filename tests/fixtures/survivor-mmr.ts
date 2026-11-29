import type { MatchHistoryEntry } from "../../src/services/statistics.js";

export function performanceMatch(id = "a", level = 4, escaped = true, teamEscaped = true): MatchHistoryEntry {
  return { id, role: "survivor", characterName: "Jake Park", resultLabel: escaped ? "Escaped" : "Sacrificed", score: 40_000,
    emblemIconUrls: ["Lightbringer", "Benevolent", "Evader", "Unbroken"].map(name => `https://assets.live.bhvraccount.com/emblems/Emblem_Survivor_${name}_${level}.png`),
    characterImageUrl: null, perkIconUrls: [], perkIconLabels: [], equipmentIconUrls: [], equipmentIconLabels: [],
    participants: ["Meg", "Claudette", "Dwight"].map(name => ({ name, role: "survivor", score: 20_000, imageUrl: null, valueLabel: null, survivalTimeLabel: null, resultLabel: teamEscaped ? "Escaped" : "Sacrificed" })),
    mapName: null, mapImageUrl: null, playedAt: "2026-01-01T00:00:00.000Z", playedAtLabel: null, durationLabel: null,
    queueLabel: null, sourceUrl: "https://stats.deadbydaylight.com/match-history/", importedAt: "2026-01-01T00:00:00.000Z" };
}
