/**
 * Where the converted map files are served from.
 *
 * Models, textures and illustrations come from the game and are not published with the site:
 *  - development (`npm run dev`): the Vite server serves `.data/maps/web` under `/map-assets/` (see vite.config.ts);
 *  - production: only when VITE_MAP_ASSETS_URL points to an asset host whose reuse rights have been validated.
 * Without either, the Map tab still lists the maps and their statistics, without illustrations or 3D.
 */
export function mapAssetsBaseUrl(): string | null {
  const configured = import.meta.env.VITE_MAP_ASSETS_URL as string | undefined;
  if (configured) return configured.endsWith("/") ? configured : `${configured}/`;
  return import.meta.env.DEV ? `${import.meta.env.BASE_URL}map-assets/` : null;
}

/** Map icon: published with the site (map-thumbnails/…) or served with the local map files (_thumbnails/…). */
export function mapThumbnailUrl(path: string | null): string | null {
  if (path?.startsWith("map-thumbnails/")) return `${import.meta.env.BASE_URL}${path}`;
  return mapAssetUrl(path);
}

export function mapAssetUrl(path: string | null): string | null {
  const base = mapAssetsBaseUrl();
  return base && path ? `${base}${path}` : null;
}
