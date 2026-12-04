import { useEffect, useRef, useState, type CSSProperties, type RefObject } from "react";
import { MmrRankIcon } from "../../components/MmrRankBadge.js";
import { appStorage } from "../../services/account-storage.js";
import { MMR_PLACEMENT_MATCHES, MMR_RANKS, mmrRankForRating, mmrRankRange } from "../../services/mmr-ranks.js";

const OPEN_KEY = "dbd-build-tool.leaderboard-ranks-open";
/** Starting MMR of every mode and killer: the rank shown to a player without rated match. */
const STARTING_MMR = 600;
const HIGHEST_FIRST = [...MMR_RANKS].reverse();

export interface RankPanelPlayer { mmr: number; rated_matches: number }

function readOpen(): boolean {
  try { return appStorage.getItem(OPEN_KEY) === "true"; } catch { return false; }
}

/**
 * Side panel of the leaderboard listing every rank vertically (highest at the top) with large icons and MMR ranges.
 * It can be collapsed to a tab on the right edge and overlaps the table when open. When it opens (or when the
 * selection changes), its list scrolls so that the rank of the signed-in player sits in the middle.
 */
export function LeaderboardRankPanel({ container, player, loading }: { container: RefObject<HTMLElement | null>; player: RankPanelPlayer | null; loading: boolean }) {
  const [open, setOpen] = useState(readOpen);
  const [box, setBox] = useState<CSSProperties>({});
  const list = useRef<HTMLOListElement>(null);
  const rated = Boolean(player && player.rated_matches > 0);
  const rank = mmrRankForRating(rated ? player!.mmr : STARTING_MMR)!;

  // The panel is fixed to the visible box of the leaderboard page (which scrolls internally). An effect, not a layout
  // effect: the page's ref is attached after the layout effects of its children.
  useEffect(() => {
    const element = container.current;
    if (!element) return;
    const place = (): void => {
      const rect = element.getBoundingClientRect();
      setBox({ top: Math.max(8, rect.top + 12), bottom: Math.max(8, window.innerHeight - rect.bottom + 12), right: Math.max(8, window.innerWidth - rect.right + 12) });
    };
    place();
    const observer = new ResizeObserver(place);
    observer.observe(element);
    window.addEventListener("resize", place);
    return () => { observer.disconnect(); window.removeEventListener("resize", place); };
  }, [container]);

  useEffect(() => {
    if (!open || loading || box.top === undefined) return;
    const target = list.current?.querySelector<HTMLElement>(`[data-rank="${rank.id}"]`);
    if (!list.current || !target) return;
    list.current.scrollTo({ top: target.offsetTop - list.current.clientHeight / 2 + target.offsetHeight / 2, behavior: "smooth" });
  }, [open, loading, rank.id, box.top === undefined]);

  function toggle(next: boolean): void {
    setOpen(next);
    try { appStorage.setItem(OPEN_KEY, String(next)); } catch { /* The panel still opens without storage. */ }
  }

  if (!open) return <button type="button" className="leaderboard-ranks-tab" style={{ top: typeof box.top === "number" ? box.top + 24 : undefined, right: box.right, "--rank-color": rank.color } as CSSProperties}
    aria-expanded="false" aria-controls="leaderboard-ranks" title="Afficher les rangs et leurs MMR" onClick={() => toggle(true)}>
    <span className={`mmr-rank-badge rank-${rated ? rank.family : "unrated"}${rated && rank.division ? ` division-${rank.division}` : ""}`} style={{ "--rank-color": rated ? rank.color : "#929da5" } as CSSProperties}><MmrRankIcon rank={rated ? rank : null} /></span>
    <span>Rangs</span>
  </button>;

  return <aside id="leaderboard-ranks" className="leaderboard-ranks" style={box} aria-label="Rangs et intervalles de MMR">
    <header>
      <div><strong>Rangs</strong><small>{rated ? `Votre rang : ${rank.name} · ${player!.mmr} MMR${player!.rated_matches < MMR_PLACEMENT_MATCHES ? " (provisoire)" : ""}` : loading ? "Recherche de votre rang…" : `Pas encore classé ici · départ à ${STARTING_MMR} MMR`}</small></div>
      <button type="button" aria-expanded="true" aria-controls="leaderboard-ranks" aria-label="Replier le panneau des rangs" title="Replier" onClick={() => toggle(false)}>›</button>
    </header>
    <ol ref={list}>
      {HIGHEST_FIRST.map(item => {
        const current = item.id === rank.id;
        return <li key={item.id} data-rank={item.id} className={`${current ? "current" : ""} family-start-${item.division === 1 || !item.division ? "yes" : "no"}`.trim()} style={{ "--rank-color": item.color } as CSSProperties} aria-current={current && rated ? "true" : undefined}>
          <span className={`mmr-rank-badge rank-${item.family}${item.division ? ` division-${item.division}` : ""}`} style={{ "--rank-color": item.color } as CSSProperties}><MmrRankIcon rank={item} /></span>
          <span className="leaderboard-ranks-copy"><strong>{item.name}</strong><small>{mmrRankRange(item)} MMR</small>
            {current && <em>{rated ? "Votre rang" : "Rang de départ"}</em>}</span>
        </li>;
      })}
    </ol>
  </aside>;
}
