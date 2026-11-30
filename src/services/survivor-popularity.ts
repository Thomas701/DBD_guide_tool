import type { Killer } from "../domain/killer.js";
import { catalogIdentity } from "./played-builds.js";
import { communityRpc } from "./community.js";

export function survivorPopularity(rows: readonly { name: string; games: number }[], characters: readonly Killer[]): Record<string, number> {
  const byName = new Map(characters.flatMap(character => [character.id, character.name.en, character.name.fr].filter((name): name is string => Boolean(name)).map(name => [catalogIdentity(name), character.id] as const)));
  const counts: Record<string, number> = {};
  let total = 0;
  for (const row of rows) {
    if (!Number.isFinite(row.games) || row.games < 0) continue;
    total += row.games;
    const id = byName.get(catalogIdentity(row.name));
    if (id) counts[id] = (counts[id] ?? 0) + row.games;
  }
  return Object.fromEntries(characters.map(character => [character.id, total ? (counts[character.id] ?? 0) / total * 100 : 0]));
}

export async function readSurvivorPopularity(characters: readonly Killer[]): Promise<Record<string, number>> {
  return survivorPopularity(await communityRpc<{ name: string; games: number }[]>("survivor_popularity"), characters);
}
