import { useEffect, useLayoutEffect, useRef, useState, type CSSProperties } from "react";
import { perkFor, statisticsCharacterPortrait, statisticsImage } from "./StatisticsRankings.js";
import { RichDescription } from "../../components/RichDescription.js";
import type { CommunityPlayer } from "../../services/community.js";
import { cachedLeaderboard, findLeaderboardPlayer, LEADERBOARD_MODES as MODES, LEADERBOARD_REFRESH_MS, loadLeaderboard, readLeaderboardFilters, saveLeaderboardFilters, type LeaderboardResult } from "../../services/leaderboard.js";
import { PlayerStatisticsButton } from "../../components/PlayerStatisticsButton.js";
import { CommunityPagination } from "../account/AdministrationView.js";
import { MmrHelp } from "./MmrHelp.js";
import { MmrRankBadge } from "../../components/MmrRankBadge.js";
import { LeaderboardRankPanel } from "./LeaderboardRankPanel.js";
import { getCloudClient, getViewedUserId } from "../../services/cloud-client.js";
import type { LeaderboardPlayer } from "../../services/community.js";

export function LeaderboardView({ onInspect, descriptionOverrides = {}, perkNames = {} }: { onInspect?: ((player: CommunityPlayer) => void) | undefined; descriptionOverrides?: Record<string, string>; perkNames?: Record<string, string> }) {
  const [selectedPerk, setSelectedPerk] = useState<{ url: string; label: string | null } | null>(null);
  const [filters, setFilters] = useState(readLeaderboardFilters);
  const { mode, killer, page } = filters;
  const [data, setData] = useState<LeaderboardResult>(() => cachedLeaderboard(filters)?.data ?? { total: 0, players: [], killers: [] });
  const [error, setError] = useState<string | null>(null), [loading, setLoading] = useState(() => !cachedLeaderboard(filters));
  const killerMode = mode.endsWith("-killer");
  const [updatedAt, setUpdatedAt] = useState<number | null>(() => cachedLeaderboard(filters)?.at ?? null);
  const [now, setNow] = useState(Date.now);
  const [refreshing, setRefreshing] = useState(false);
  useEffect(() => {
    let active = true, running = false;
    saveLeaderboardFilters(filters);
    const cached = cachedLeaderboard(filters);
    setData(cached?.data ?? { total: 0, players: [], killers: [] });
    setUpdatedAt(cached?.at ?? null);
    setLoading(!cached); setError(null);
    let due = cached ? cached.at + LEADERBOARD_REFRESH_MS : 0;
    // Automatic refresh: the page is reloaded every minute while the tab is visible (and at once when it becomes
    // visible again after the delay), without clearing the table.
    async function refresh(maxAge: number): Promise<void> {
      if (running) return;
      running = true; setRefreshing(true);
      try {
        const result = await loadLeaderboard(filters, maxAge);
        if (!active) return;
        const at = cachedLeaderboard(filters)?.at ?? Date.now();
        setData(result); setUpdatedAt(at); setNow(Date.now()); setError(null);
        due = at + LEADERBOARD_REFRESH_MS;
      } catch (cause) {
        if (!active) return;
        setError(cause instanceof Error ? cause.message : "Classement indisponible.");
        due = Date.now() + LEADERBOARD_REFRESH_MS;
      } finally {
        running = false;
        if (active) { setLoading(false); setRefreshing(false); }
      }
    }
    void refresh(LEADERBOARD_REFRESH_MS);
    const tick = (): void => {
      setNow(Date.now());
      if (document.visibilityState === "visible" && !running && Date.now() >= due) void refresh(5_000);
    };
    const timer = window.setInterval(tick, 1_000);
    document.addEventListener("visibilitychange", tick);
    return () => { active = false; window.clearInterval(timer); document.removeEventListener("visibilitychange", tick); };
  }, [mode, killer, page]);
  // The signed-in player (or the account being inspected), to center their rank in the rank panel.
  const pageElement = useRef<HTMLElement>(null);
  const [userId, setUserId] = useState<string | null>(getViewedUserId);
  const [me, setMe] = useState<{ key: string; player: LeaderboardPlayer | null } | null>(null);
  useEffect(() => {
    if (userId) return;
    void getCloudClient()?.auth.getSession().then(({ data }) => setUserId(data.session?.user.id ?? null)).catch(() => undefined);
  }, [userId]);
  const selectionKey = JSON.stringify([mode, killerMode ? killer : ""]);
  useEffect(() => {
    if (!userId || loading) return;
    if (killerMode && !killer) { setMe({ key: selectionKey, player: null }); return; }
    let active = true;
    void findLeaderboardPlayer(filters, userId, data).then(player => { if (active) setMe({ key: selectionKey, player }); }).catch(() => { if (active) setMe({ key: selectionKey, player: null }); });
    return () => { active = false; };
  }, [userId, loading, data, selectionKey]);
  const myEntry = me?.key === selectionKey ? me.player : null;
  const remaining = updatedAt === null ? null : Math.min(LEADERBOARD_REFRESH_MS / 1_000, Math.max(0, Math.ceil((updatedAt + LEADERBOARD_REFRESH_MS - now) / 1_000)));
  return <main ref={pageElement} className="community-page leaderboard-page" aria-label="Classement">
    <LeaderboardRankPanel container={pageElement} player={myEntry} loading={!userId || loading || me?.key !== selectionKey} />
    {selectedPerk && <LeaderboardPerk icon={selectedPerk} descriptionOverrides={descriptionOverrides} perkNames={perkNames} onClose={() => setSelectedPerk(null)} />}
    <div className="community-filters leaderboard-controls"><label><span>Mode de jeu</span><select aria-label="Mode de jeu" value={mode} onChange={event => setFilters({ ...filters, mode: event.target.value, page: 0 })}>{MODES.map(([value, label]) => <option key={value} value={value}>{label}</option>)}</select></label>
      {killerMode && <label className={!killer ? "community-killer-required" : ""}><span>Tueur</span><select aria-label="Tueur" value={killer} onChange={event => setFilters({ ...filters, killer: event.target.value, page: 0 })}><option value="">Choisir un tueur…</option>{[...new Set([...data.killers, ...(killer ? [killer] : [])])].map(name => <option key={name}>{name}</option>)}</select></label>}
      {!(killerMode && !killer) && <LeaderboardRefresh remaining={remaining} refreshing={refreshing} updatedAt={updatedAt} />}
    </div>
    {error && <p role="alert">{error}</p>}{loading ? <p role="status">Chargement du classement…</p> : <>
      {killerMode && !killer ? <p>Choisissez un tueur pour afficher son classement.</p> : <>
        <div className="community-table-scroll"><table><thead><tr><th>Position</th><th>Rang</th><th>Pseudo</th><th>Build le plus joué</th><th><span className="mmr-column-heading">MMR <MmrHelp killerMode={killerMode} /></span></th><th>MMR Streak</th><th>Win Streak</th><th>Victoires</th><th>Défaites</th><th>Statistiques</th></tr></thead>
          <tbody>{data.players.map(player => <tr key={player.user_id}><td>{player.rated_matches > 0 ? player.rank : "—"}</td><td className="leaderboard-rank"><MmrRankBadge rating={player.mmr} ratedMatches={player.rated_matches} iconOnly /></td><th scope="row"><div className="leaderboard-identity">
            {player.favorite_character && <img className="leaderboard-portrait" src={statisticsCharacterPortrait(player.favorite_character.name, player.favorite_character.image) ?? undefined} alt={player.favorite_character.name} title={player.favorite_character.name} loading="lazy" />}
            <span className="leaderboard-nickname" title={player.nickname}>{player.nickname}</span>
          </div></th><td><div className="leaderboard-build">{player.favorite_build?.length === 4 ? player.favorite_build.map(icon => {
            const perk = perkFor(icon.label ?? "", icon.url);
            const name = (perk && (perkNames[perk.id] ?? perk.name.fr ?? perk.name.en)) || icon.label || "Perk inconnue";
            return <button type="button" key={icon.url} title={name} aria-label={`Description de ${name}`} onClick={() => setSelectedPerk(icon)}><img src={statisticsImage(icon.url, icon.label ?? "") ?? undefined} alt="" loading="lazy" /><span className="leaderboard-perk-tooltip" role="tooltip">{name}</span></button>;
          }) : <span className="leaderboard-no-build">Aucun build complet</span>}</div></td><td>{player.mmr}</td><td><Streak value={player.mmr_streak} mmr /></td><td><Streak value={player.win_streak} /></td><td>{player.wins}</td><td>{player.losses}</td><td><PlayerStatisticsButton player={player} onInspect={onInspect} /></td></tr>)}</tbody></table></div>
        {!data.players.length && <p>Aucune partie classée dans cette sélection.</p>}
        <CommunityPagination page={page} total={data.total} onChange={page => setFilters({ ...filters, page })} />
      </>}
    </>}
  </main>;
}

function LeaderboardRefresh({ remaining, refreshing, updatedAt }: { remaining: number | null; refreshing: boolean; updatedAt: number | null }) {
  const total = LEADERBOARD_REFRESH_MS / 1_000;
  const progress = remaining === null ? 0 : (total - Math.min(total, remaining)) / total;
  return <div className="leaderboard-refresh" aria-live="off">
    <span className="leaderboard-refresh-ring" style={{ "--progress": `${progress * 360}deg` } as CSSProperties} aria-hidden="true" />
    <span>{refreshing || remaining === 0 ? "Actualisation en cours…" : remaining === null ? "Chargement…" : <>Prochaine actualisation dans <strong>{`${Math.floor(remaining / 60)}:${String(remaining % 60).padStart(2, "0")}`}</strong></>}</span>
    {updatedAt !== null && <small>Mis à jour à {new Date(updatedAt).toLocaleTimeString("fr-FR")} · actualisation automatique toutes les minutes</small>}
  </div>;
}

function LeaderboardPerk({ icon, descriptionOverrides, perkNames, onClose }: { icon: { url: string; label: string | null }; descriptionOverrides: Record<string, string>; perkNames: Record<string, string>; onClose: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const perk = perkFor(icon.label ?? "", icon.url);
  const name = (perk && (perkNames[perk.id] ?? perk.name.fr ?? perk.name.en)) || icon.label || "Perk inconnue";
  useLayoutEffect(() => { const element = dialog.current!; element.showModal(); return () => element.close(); }, []);
  return <dialog ref={dialog} className="app-modal leaderboard-perk-dialog" aria-label={`Description de ${name}`} onCancel={event => { event.preventDefault(); onClose(); }}>
    <header><h2>{name}</h2><button type="button" aria-label="Fermer la description" onClick={onClose}>×</button></header>
    <div className="leaderboard-perk-description"><img src={statisticsImage(icon.url, icon.label ?? "") ?? undefined} alt="" />
      <RichDescription description={perk?.description.fr ?? perk?.description.en ?? null} editableHtml={perk ? descriptionOverrides[perk.id] ?? perk.nativeDescriptionHtml ?? null : null} />
    </div>
  </dialog>;
}

function Streak({ value, mmr = false }: { value: number | undefined; mmr?: boolean }) {
  if (value === undefined) return <span aria-label="Série indisponible">—</span>;
  return <span className={`leaderboard-streak ${value > 0 ? "positive" : value < 0 ? "negative" : "neutral"}`} aria-label={mmr ? `${value > 0 ? "+" : ""}${value} MMR consécutifs` : `${Math.abs(value)} ${value < 0 ? "défaites" : "victoires"} consécutives`}>{value > 0 ? "+" : ""}{value}</span>;
}
