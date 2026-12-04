import type { CSSProperties } from "react";
import { MMR_PLACEMENT_MATCHES, MMR_RANK_FAMILIES, mmrDivisionNumeral, mmrFamilyRange, mmrFamilyRanks, mmrRankForRating, mmrRankRange, type MmrDivision, type MmrRank } from "../services/mmr-ranks.js";

export function MmrRankBadge({ rating, ratedMatches = 0, iconOnly = false }: { rating: number; ratedMatches?: number | undefined; iconOnly?: boolean }) {
  const rank: MmrRank | null = ratedMatches > 0 ? mmrRankForRating(rating) : null;
  const provisional = rank && ratedMatches < MMR_PLACEMENT_MATCHES;
  const title = rank ? `${rank.name} · ${mmrRankRange(rank)} MMR${provisional ? ` · provisoire : ${ratedMatches}/${MMR_PLACEMENT_MATCHES} parties évaluées` : ` · ${ratedMatches} parties évaluées`}` : "Non évalué : aucune partie exploitable";
  return <span className={`mmr-rank-badge rank-${rank?.family ?? "unrated"}${rank?.division ? ` division-${rank.division}` : ""}${provisional ? " provisional" : ""}`} style={{ "--rank-color": rank?.color ?? "#929da5" } as CSSProperties} title={title} aria-label={title}>
    <svg viewBox="0 0 64 64" aria-hidden="true" className="mmr-rank-icon" fill="none" stroke="currentColor" strokeWidth="2" strokeLinejoin="round">
      {rank?.division ? <><g transform="translate(8 0) scale(.75)" opacity={DIVISION_OPACITY[rank.division]}><RankEmblem family={rank.family} /></g><DivisionMarks division={rank.division} /></> : <RankEmblem family={rank?.family ?? null} />}
    </svg>
    {!iconOnly && <span className="mmr-rank-copy"><strong>{rank?.name ?? "Non évalué"}</strong>{provisional && <small>Provisoire</small>}</span>}
  </span>;
}

const DIVISION_OPACITY: Record<MmrDivision, number> = { 3: 0.72, 2: 0.86, 1: 1 };

/** III: one diamond, II: two, I: three (the highest division also gets the strongest glow, see styles.css). */
function DivisionMarks({ division }: { division: MmrDivision }) {
  const count = 4 - division;
  return <g className="mmr-rank-division" fill="currentColor" stroke="#0b1013" strokeWidth="1.2">
    {Array.from({ length: count }, (_, index) => {
      const x = 32 + (index - (count - 1) / 2) * 12;
      return <path key={index} d={`M${x} 50.5l5.5 6.5-5.5 6.5-5.5-6.5Z`} />;
    })}
  </g>;
}

function RankEmblem({ family }: { family: MmrRank["family"] | null }) {
  return <>
      {family === "ash" ? <><path d="m32 5 21 11-5 28-16 15-16-15-5-28Z" fill="currentColor" fillOpacity=".1" /><path d="M34 15c3 9-5 11-2 18 2-4 7-6 7-12 11 12 9 26-7 29-17-3-19-14-9-24-1 7 2 9 4 9-3-9 5-12 7-20Z" fill="currentColor" fillOpacity=".55" /><path d="m26 53 6 6 6-6" /></>
      : family === "bronze" ? <><path d="m32 4 23 14v28L32 60 9 46V18Z" fill="currentColor" fillOpacity=".15" /><path d="m32 11 17 10v22L32 53 15 43V21Z" /><path d="m20 38 12-15 12 15-12-6Z" fill="currentColor" /><path d="M23 44h18" strokeWidth="3" /></>
      : family === "silver" ? <><path d="m32 3 23 12-4 29-19 17-19-17-4-29Z" fill="currentColor" fillOpacity=".13" /><path d="m32 10 16 9-3 21-13 12-13-12-3-21Z" /><path d="m20 29 12-10 12 10M20 39l12-10 12 10" strokeWidth="4" /><path d="m28 46 4 4 4-4" /></>
      : family === "gold" ? <><path d="m10 15 7 11-1 18L4 25l7 3-7-13ZM54 15l-7 11 1 18 12-19-7 3 7-13Z" fill="currentColor" fillOpacity=".45" /><path d="m32 5 19 13-3 25-16 16-16-16-3-25Z" fill="currentColor" fillOpacity=".17" /><path d="m32 16 4 10 11 1-8 7 3 11-10-6-10 6 3-11-8-7 11-1Z" fill="currentColor" /><path d="m23 10 9-6 9 6" strokeWidth="3" /></>
      : family === "iridescent" ? <><path d="m32 2 22 17 5 15-27 28L5 34l5-15Z" fill="currentColor" fillOpacity=".16" /><path d="m32 2 11 19 16 13-27 28L21 21 10 19M21 21h22L32 62M5 34h54M32 2v32" strokeOpacity=".65" /><path d="m32 15 5 14 13 5-13 5-5 13-5-13-13-5 13-5Z" fill="currentColor" fillOpacity=".8" /></>
      : family === "demon" ? <><path d="M21 22C9 24 4 10 7 3c5 10 11 5 17 13M43 22C55 24 60 10 57 3c-5 10-11 5-17 13" fill="currentColor" fillOpacity=".55" /><path d="m32 7 17 13 5 20-12 11-10 11-10-11L10 40l5-20Z" fill="currentColor" fillOpacity=".18" /><path d="m17 28 13 5-7 7-6-3ZM47 28l-13 5 7 7 6-3Z" fill="currentColor" /><path d="m32 36-5 9h10ZM24 47l8 7 8-7M28 49v6m8-6v6M32 8v12" strokeWidth="3" /></>
      : <><path d="m32 5 22 12-4 27-18 15-18-15-4-27Z" strokeDasharray="4 4" /><path d="M25 25a7 7 0 0 1 14 0c0 6-7 6-7 12M32 43v2" strokeWidth="3" /></>}
  </>;
}

/** The six families with their three divisions (III → I) and MMR ranges: legend of the leaderboard and of the MMR help. */
export function MmrRankLegend({ className = "" }: { className?: string }) {
  return <section className={`mmr-rank-legend ${className}`.trim()} aria-label="Rangs et intervalles de MMR">
    <div className="mmr-rank-grid">{MMR_RANK_FAMILIES.map(family => <div key={family.id} className="mmr-rank-family" style={{ "--rank-color": family.color } as CSSProperties}>
      <strong>{family.name}<small>{mmrFamilyRange(family.id)} MMR</small></strong>
      <ul>{mmrFamilyRanks(family.id).map(rank => <li key={rank.id} title={`${rank.name} · ${mmrRankRange(rank)} MMR`}>
        <MmrRankBadge rating={rank.minimum} ratedMatches={MMR_PLACEMENT_MATCHES} iconOnly />
        <span>{rank.division ? mmrDivisionNumeral(rank.division) : "Unique"}<small>{rank.division ? mmrRankRange(rank) : `${rank.minimum}+`}</small></span>
      </li>)}</ul>
    </div>)}</div>
  </section>;
}
