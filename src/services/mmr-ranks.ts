export const MMR_PLACEMENT_MATCHES = 10;

/**
 * Rank families of the site, each split into three divisions (III → II → I, I being the highest, as in the game),
 * except Demon which stays unique. Each list gives the minimum MMR of III, II and I: the family range is cut in
 * thirds rounded to 10 MMR.
 */
export const MMR_RANK_FAMILIES = [
  { id: "ash", name: "Cendre", color: "#a6a9b0", divisions: [0, 170, 340] },
  { id: "bronze", name: "Bronze", color: "#dc9b68", divisions: [500, 570, 630] },
  { id: "silver", name: "Argent", color: "#d4e4ee", divisions: [700, 770, 830] },
  { id: "gold", name: "Or", color: "#f3ce70", divisions: [900, 1000, 1100] },
  { id: "iridescent", name: "Irisé", color: "#d3a6ff", divisions: [1200, 1330, 1470] },
  { id: "demon", name: "Demon", color: "#ff777e", divisions: [1600] },
] as const;
export type MmrRankFamily = typeof MMR_RANK_FAMILIES[number];
export type MmrRankFamilyId = MmrRankFamily["id"];
export type MmrDivision = 1 | 2 | 3;

export interface MmrRank {
  /** "bronze-2", or "demon". */
  id: string;
  family: MmrRankFamilyId;
  familyName: string;
  /** 3 = lowest division of the family, 1 = highest; null for Demon. */
  division: MmrDivision | null;
  name: string;
  minimum: number;
  color: string;
}

const NUMERALS = { 1: "I", 2: "II", 3: "III" } as const;
export const mmrDivisionNumeral = (division: MmrDivision): string => NUMERALS[division];

/** Every rank from the lowest (Cendre III) to the highest (Demon). */
export const MMR_RANKS: readonly MmrRank[] = MMR_RANK_FAMILIES.flatMap(family => family.divisions.map((minimum, index): MmrRank => {
  const division = family.divisions.length === 1 ? null : (3 - index) as MmrDivision;
  return { id: division ? `${family.id}-${division}` : family.id, family: family.id, familyName: family.name, division,
    name: division ? `${family.name} ${NUMERALS[division]}` : family.name, minimum, color: family.color };
}));

export function mmrRankForRating(rating: number): MmrRank | null {
  if (!Number.isFinite(rating)) return null;
  return [...MMR_RANKS].reverse().find(rank => rating >= rank.minimum) ?? MMR_RANKS[0]!;
}

export function mmrRankRange(rank: MmrRank): string {
  const next = MMR_RANKS[MMR_RANKS.findIndex(item => item.id === rank.id) + 1];
  return next ? `${rank.minimum}–${next.minimum - 1}` : `${rank.minimum}+`;
}

/** The divisions of one family, lowest first. */
export const mmrFamilyRanks = (family: MmrRankFamilyId): MmrRank[] => MMR_RANKS.filter(rank => rank.family === family);

export function mmrFamilyRange(family: MmrRankFamilyId): string {
  const ranks = mmrFamilyRanks(family);
  const next = MMR_RANKS[MMR_RANKS.findIndex(item => item.id === ranks.at(-1)!.id) + 1];
  return next ? `${ranks[0]!.minimum}–${next.minimum - 1}` : `${ranks[0]!.minimum}+`;
}
