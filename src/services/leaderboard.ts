import { appStorage } from "./account-storage.js";
import { communityRpc, type LeaderboardPlayer } from "./community.js";

export const LEADERBOARD_MODES = [["1v4-survivor", "1 contre 4 · Survivant"], ["1v4-killer", "1 contre 4 · Tueur"], ["2v8-survivor", "2 contre 8 · Survivant"], ["2v8-killer", "2 contre 8 · Tueur"], ["lights-out-survivor", "Lights Out · Survivant"], ["lights-out-killer", "Lights Out · Tueur"]];
export interface LeaderboardFilters { mode: string; killer: string; page: number }
export interface LeaderboardResult { total: number; players: LeaderboardPlayer[]; killers: string[] }
const FILTERS_KEY = "dbd-build-tool.leaderboard-filters", CACHE_KEY = "dbd-build-tool.leaderboard-cache-v5";
type CacheEntry = { at: number; data: LeaderboardResult };

export function invalidateLeaderboard(): void {
  try { appStorage.removeItem(CACHE_KEY); } catch { /* A cache entry expires on its own. */ }
}

export function readLeaderboardFilters(): LeaderboardFilters {
  try {
    const value = JSON.parse(appStorage.getItem(FILTERS_KEY) ?? "null");
    if (LEADERBOARD_MODES.some(([mode]) => mode === value?.mode) && typeof value.killer === "string" && value.killer.length <= 160 && Number.isInteger(value.page) && value.page >= 0 && value.page <= 100000) return value;
  } catch { /* Use the default selection if browser storage is unavailable. */ }
  return { mode: "1v4-survivor", killer: "", page: 0 };
}
export function saveLeaderboardFilters(filters: LeaderboardFilters): void {
  try { appStorage.setItem(FILTERS_KEY, JSON.stringify(filters)); } catch { /* Filters still work when storage is full. */ }
}
const cacheKey = ({ mode, killer, page }: LeaderboardFilters) => JSON.stringify([mode, mode.endsWith("-killer") ? killer : "", page]);
function readCache(): Record<string, CacheEntry> {
  try {
    const cache = JSON.parse(appStorage.getItem(CACHE_KEY) ?? "{}");
    return cache && typeof cache === "object" && !Array.isArray(cache) ? cache : {};
  } catch { return {}; }
}
export function cachedLeaderboard(filters: LeaderboardFilters): CacheEntry | null {
  const item = readCache()[cacheKey(filters)];
  return item && Number.isFinite(item.at) && Date.now() - item.at < 86400_000 && Array.isArray(item.data?.players) && Array.isArray(item.data.killers) ? item : null;
}
/** Interval of the automatic refresh of the leaderboard tab; also the age under which the cached page is reused. */
export const LEADERBOARD_REFRESH_MS = 60_000;

export async function loadLeaderboard(filters: LeaderboardFilters, maxAge = LEADERBOARD_REFRESH_MS): Promise<LeaderboardResult> {
  const saved = cachedLeaderboard(filters);
  if (saved && Date.now() - saved.at < maxAge) return saved.data;
  const data = await communityRpc<LeaderboardResult>("player_leaderboard", { selected_mode: filters.mode, selected_killer: filters.mode.endsWith("-killer") ? filters.killer : "", page_index: filters.page });
  const cache = readCache(); cache[cacheKey(filters)] = { at: Date.now(), data };
  try { appStorage.setItem(CACHE_KEY, JSON.stringify(Object.fromEntries(Object.entries(cache).sort((a, b) => b[1].at - a[1].at).slice(0, 20)))); } catch { /* The fetched result remains usable without a persistent cache. */ }
  return data;
}

/**
 * The leaderboard entry of one player in a selection: on the given page when present, otherwise on the other pages
 * (each page comes from the same cache as the table; at most 20 pages are read).
 */
export async function findLeaderboardPlayer(filters: LeaderboardFilters, userId: string, current: LeaderboardResult): Promise<LeaderboardPlayer | null> {
  const found = current.players.find(player => player.user_id === userId);
  if (found) return found;
  const pages = Math.min(20, Math.ceil(current.total / 50));
  for (let page = 0; page < pages; page++) {
    if (page === filters.page) continue;
    const result = await loadLeaderboard({ ...filters, page });
    const player = result.players.find(item => item.user_id === userId);
    if (player) return player;
  }
  return null;
}
