export const MMR_PLACEMENT_MATCHES = 10;
export const MMR_RANKS = [
  { id: "ash", name: "Cendre", minimum: 0, color: "#a6a9b0" },
  { id: "bronze", name: "Bronze", minimum: 500, color: "#dc9b68" },
  { id: "silver", name: "Argent", minimum: 700, color: "#d4e4ee" },
  { id: "gold", name: "Or", minimum: 900, color: "#f3ce70" },
  { id: "iridescent", name: "Irisé", minimum: 1200, color: "#d3a6ff" },
  { id: "demon", name: "Demon", minimum: 1600, color: "#ff777e" },
] as const;
export type MmrRank = typeof MMR_RANKS[number];

export function mmrRankForRating(rating: number): MmrRank | null {
  if (!Number.isFinite(rating)) return null;
  return [...MMR_RANKS].reverse().find(rank => rating >= rank.minimum) ?? MMR_RANKS[0];
}

export function mmrRankRange(rank: MmrRank): string {
  const next = MMR_RANKS[MMR_RANKS.indexOf(rank) + 1];
  return next ? `${rank.minimum}–${next.minimum - 1}` : `${rank.minimum}+`;
}
