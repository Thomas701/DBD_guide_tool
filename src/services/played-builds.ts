import type { Build, BuildDraft } from "../domain/build.js";
import type { Killer } from "../domain/killer.js";
import type { Perk, PerkSide } from "../domain/perk.js";
import type { MatchHistoryEntry } from "./statistics.js";

export const catalogIdentity = (value: string) => value.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().replace(/[^a-z0-9]/g, "");
const iconIdentity = (url: string) => catalogIdentity(url.split(/[?#]/)[0]!.split("/").at(-1)?.replace(/\.[^.]+$/, "") ?? "");

export function playedBuildKey(side: PerkSide, characterId: string, perkIds: readonly string[]): string {
  return JSON.stringify([side, side === "killer" ? characterId : "", [...perkIds].sort()]);
}

export interface PlayedBuild { key: string; draft: BuildDraft; perks: Perk[] }

export function findPlayedBuilds(matches: readonly MatchHistoryEntry[], saved: readonly Build[], dismissed: readonly string[], side: PerkSide, characters: readonly Killer[], perks: readonly Perk[]): PlayedBuild[] {
  const known = new Set([...dismissed, ...saved.map(build => playedBuildKey(build.side, build.killerId, build.perkIds))]);
  const byName = new Map(characters.flatMap(character => [character.name.en, character.name.fr].filter((name): name is string => Boolean(name)).map(name => [catalogIdentity(name), character] as const)));
  const byPerk = new Map(perks.filter(perk => perk.side === side).flatMap(perk => [catalogIdentity(perk.name.en ?? ""), catalogIdentity(perk.name.fr ?? ""), iconIdentity(perk.icon ?? "")].filter(Boolean).map(name => [name, perk] as const)));
  const result: PlayedBuild[] = [];
  for (const match of matches) {
    if (match.role !== side || match.perkIconUrls.length !== 4) continue;
    const character = byName.get(catalogIdentity(match.characterName));
    const selected = match.perkIconUrls.map((url, index) => byPerk.get(catalogIdentity(match.perkIconLabels[index] ?? "")) ?? byPerk.get(iconIdentity(url)));
    if (!character || selected.some(perk => !perk)) continue;
    const matched = selected as Perk[];
    const perkIds = matched.map(perk => perk.id);
    if (new Set(perkIds).size !== 4) continue;
    const key = playedBuildKey(side, character.id, perkIds);
    if (known.has(key)) continue;
    known.add(key);
    result.push({ key, draft: { name: `Build joué · ${character.name.fr ?? character.name.en ?? character.id}`, killerId: character.id, side, perkIds }, perks: matched });
  }
  return result;
}
