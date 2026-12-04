import type { CSSProperties } from "react";
import { MMR_PLACEMENT_MATCHES, MMR_RANK_FAMILIES, mmrDivisionNumeral, mmrFamilyRange, mmrFamilyRanks, mmrRankForRating, mmrRankRange, type MmrDivision, type MmrRank } from "../services/mmr-ranks.js";

export function MmrRankBadge({ rating, ratedMatches = 0, iconOnly = false }: { rating: number; ratedMatches?: number | undefined; iconOnly?: boolean }) {
  const rank: MmrRank | null = ratedMatches > 0 ? mmrRankForRating(rating) : null;
  const provisional = rank && ratedMatches < MMR_PLACEMENT_MATCHES;
  const title = rank ? `${rank.name} · ${mmrRankRange(rank)} MMR${provisional ? ` · provisoire : ${ratedMatches}/${MMR_PLACEMENT_MATCHES} parties évaluées` : ` · ${ratedMatches} parties évaluées`}` : "Non évalué : aucune partie exploitable";
  return <span className={`mmr-rank-badge rank-${rank?.family ?? "unrated"}${rank?.division ? ` division-${rank.division}` : ""}${provisional ? " provisional" : ""}`} style={{ "--rank-color": rank?.color ?? "#929da5" } as CSSProperties} title={title} aria-label={title}>
    <MmrRankIcon rank={rank} />
    {!iconOnly && <span className="mmr-rank-copy"><strong>{rank?.name ?? "Non évalué"}</strong>{provisional && <small>Provisoire</small>}</span>}
  </span>;
}

/** The icon of one rank (or of an unrated player when null), without its label. */
export function MmrRankIcon({ rank }: { rank: MmrRank | null }) {
  return <svg viewBox="0 0 64 64" aria-hidden="true" className="mmr-rank-icon" fill="none" stroke="currentColor" strokeWidth="2" strokeLinejoin="round">
    {rank?.division ? <DivisionIcon family={rank.family} division={rank.division} />
      : rank?.family === "demon" ? <><path className="mmr-rank-rays" d={RAYS} fill="currentColor" fillOpacity=".16" stroke="currentColor" strokeOpacity=".5" strokeWidth=".8" /><g transform="translate(32 33) scale(.92) translate(-32 -32)"><RankEmblem family="demon" /></g></>
      : <RankEmblem family={rank?.family ?? null} />}
  </svg>;
}

const point = (cx: number, cy: number, radius: number, angle: number) => `${(cx + radius * Math.cos(angle)).toFixed(2)} ${(cy + radius * Math.sin(angle)).toFixed(2)}`;
/** Halo of rays behind the emblem of division I. */
const RAYS = `M${Array.from({ length: 24 }, (_, index) => point(32, 33, index % 2 ? 22 : 31.5, -Math.PI / 2 + index * Math.PI / 12)).join("L")}Z`;
/** One branch of the laurel wreath (left side; mirrored for the right side): stem and leaves along a curve. */
function laurel(leaves: number): { stem: string; leaves: { x: number; y: number; angle: number }[] } {
  const p0 = [25, 61], p1 = [8, 56], p2 = [6, leaves > 3 ? 24 : 34];
  const at = (t: number) => [0, 1].map(axis => (1 - t) ** 2 * p0[axis]! + 2 * t * (1 - t) * p1[axis]! + t ** 2 * p2[axis]!) as [number, number];
  const tangent = (t: number) => [0, 1].map(axis => 2 * (1 - t) * (p1[axis]! - p0[axis]!) + 2 * t * (p2[axis]! - p1[axis]!)) as [number, number];
  return { stem: `M${p0.join(" ")}Q${p1.join(" ")} ${p2.join(" ")}`, leaves: Array.from({ length: leaves }, (_, index) => {
    const t = 0.16 + index * (0.84 / leaves);
    const [x, y] = at(t), [dx, dy] = tangent(t);
    const angle = Math.atan2(dy, dx) * 180 / Math.PI;
    const side = index % 2 ? 1 : -1;
    return { x: x + side * 2.6 * -dy / Math.hypot(dx, dy), y: y + side * 2.6 * dx / Math.hypot(dx, dy), angle: angle + side * 28 };
  }) };
}
const LAURELS = { 2: laurel(4), 1: laurel(7) } as const;

/**
 * The three divisions of a rank share its emblem and add ornaments as they rise:
 * III: emblem alone, muted; II: laurel branches and a gem above; I: full wreath, crown and a halo of rays.
 */
function DivisionIcon({ family, division }: { family: MmrRank["family"]; division: MmrDivision }) {
  const scale = division === 3 ? 0.86 : division === 2 ? 0.7 : 0.66;
  const branch = division === 3 ? null : LAURELS[division];
  return <>
    {division === 1 && <path className="mmr-rank-rays" d={RAYS} fill="currentColor" fillOpacity=".1" stroke="currentColor" strokeOpacity=".4" strokeWidth=".8" />}
    {branch && [false, true].map(mirrored => <g key={String(mirrored)} className="mmr-rank-laurel" transform={mirrored ? "matrix(-1 0 0 1 64 0)" : undefined}>
      <path d={branch.stem} strokeWidth="1.8" strokeLinecap="round" />
      {branch.leaves.map((leaf, index) => <ellipse key={index} cx={leaf.x.toFixed(2)} cy={leaf.y.toFixed(2)} rx="4.3" ry="1.9" transform={`rotate(${leaf.angle.toFixed(1)} ${leaf.x.toFixed(2)} ${leaf.y.toFixed(2)})`} fill="currentColor" stroke="none" />)}
    </g>)}
    <g transform={`translate(32 ${division === 3 ? 32 : 34}) scale(${scale}) translate(-32 -32)`} opacity={division === 3 ? 0.78 : 1}><RankEmblem family={family} /></g>
    {division === 2 && <path d="M32 2.5l4.5 5.5-4.5 5.5-4.5-5.5Z" fill="currentColor" stroke="#0b1013" strokeWidth="1.2" />}
    {division === 1 && <path d="M20.5 16 18 5l7 4.5 7-7 7 7 7-4.5-2.5 11Z" fill="currentColor" stroke="#0b1013" strokeWidth="1.3" />}
  </>;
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
