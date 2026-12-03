/**
 * Map manifest types (src/data/generated/maps-manifest.json, written by scripts/maps/build-manifest.mjs),
 * catalogue filtering and statistics formatting for the « Map » tab.
 */

export type MapLayout = "interior" | "mixed" | "exterior";
export type MapStatus = "available" | "not-exported" | "no-level-package";

export interface LocalizedText { fr: string | null; en: string | null }

export interface MapLevelSummary { id: string; label: string; objects: number }

export interface DistanceSummary { pairs: number; meanPairwise: number | null; minPairwise: number | null; maxPairwise: number | null; meanNearest: number | null }

export interface MapVariantStats {
  counts: Record<string, number>;
  grid: { columns: number; rows: number; cellSize: number; tiles: number } | null;
  dimensions: { width: number | null; depth: number | null; area: number | null; perimeter: number | null } | null;
  generators: Partial<DistanceSummary> & { meanDistanceToCenter: number | null };
  distances: {
    hatchToNearestGenerator: number | null;
    basementToNearestGenerator: number | null;
    betweenExitGates: number | null;
    pallets: DistanceSummary | null;
  };
  levels: MapLevelSummary[];
  coverage?: { coveredObjects: number; totalObjects: number; ratio: number | null };
  /** Candidate locations declared by the tiles of this layout (null: not extracted). */
  potential?: { counts: Record<string, number>; unused: Record<string, number>; linkedObjects: number; totalObjects: number } | null;
}

export interface MapVariant {
  seed: number;
  path: string;
  levels: MapLevelSummary[];
  stats: MapVariantStats;
  counts: { instances: number; assets: number; materials: number; renderables: number; triangles: number };
  sizes: { geometry: number; instances: number };
}

/** Published 2D plan (public/map-plans/<id>/): pre-generated seeds drawn from schematic sprites. */
export interface MapPlanSummary {
  /** Content hash, appended to the plan URLs. */
  version: string;
  seeds: number;
  /** Seeds meeting the match rules as generated / after the tool's completion. */
  playableBefore: number;
  playableAfter: number;
  /** Distinct potential locations per category over every seed. */
  potential: Record<string, number>;
  bytes: number;
}

export interface MapEntry {
  id: string;
  name: LocalizedText;
  realm: LocalizedText;
  sortingIndex: number;
  dlc: string | null;
  licensed: boolean;
  package: string | null;
  thumbnail: string | null;
  generationLimits: { hooks: [number, number]; bookShelves: [number, number] };
  layout: MapLayout | null;
  multiFloor: boolean;
  hasBasement: boolean;
  status: MapStatus;
  variants: MapVariant[];
  plan?: MapPlanSummary | null;
}

export interface MapsManifest {
  schemaVersion: number;
  gameVersion: string;
  generatedAt: string;
  assetsNotice: string;
  maps: MapEntry[];
}

export interface MapFilters {
  query: string;
  realm: string;
  layout: "all" | MapLayout;
  floors: "all" | "multi" | "single";
  onlyAvailable: boolean;
  sort: MapSort;
}

/** Catalogue order: game order (manifest), name, or size (perimeter of the tiles, mean of the converted variants). */
export type MapSort = "default" | "name" | "perimeter-asc" | "perimeter-desc";

export const SORT_LABELS: Record<MapSort, string> = {
  default: "Ordre du jeu",
  name: "Nom (A → Z)",
  "perimeter-asc": "Taille : plus petites d'abord",
  "perimeter-desc": "Taille : plus grandes d'abord",
};

export const DEFAULT_MAP_FILTERS: MapFilters = { query: "", realm: "all", layout: "all", floors: "all", onlyAvailable: false, sort: "default" };

export const LAYOUT_LABELS: Record<MapLayout, string> = { interior: "Intérieur", mixed: "Mixte", exterior: "Extérieur" };

export const STATUS_LABELS: Record<MapStatus, string> = {
  available: "Disponible",
  "not-exported": "Pas encore convertie",
  "no-level-package": "Absente des fichiers du jeu",
};

/** Accent- and case-insensitive comparison key. */
export function searchKey(value: string): string {
  return value.normalize("NFD").replace(/\p{Diacritic}/gu, "").toLowerCase().trim();
}

export function mapDisplayName(map: MapEntry): string {
  const name = map.name.fr ?? map.name.en ?? map.id;
  return name.startsWith("@") ? map.id : name;
}

export function realmName(map: MapEntry): string {
  return map.realm.fr ?? map.realm.en ?? "Royaume inconnu";
}

/** Maps sharing a name in the same realm (e.g. "Ind_CoalTower" / "Ind_CoalTower02") are numbered. */
export function variantLabel(map: MapEntry, all: readonly MapEntry[]): string | null {
  const twins = all.filter((other) => other.realm.fr === map.realm.fr && mapDisplayName(other) === mapDisplayName(map));
  if (twins.length < 2) return null;
  const ordered = [...twins].sort((a, b) => a.id.localeCompare(b.id, "en", { numeric: true }));
  return `Version ${ordered.indexOf(map) + 1}`;
}

export function realms(maps: readonly MapEntry[]): string[] {
  return [...new Set(maps.map(realmName))].sort((a, b) => a.localeCompare(b, "fr"));
}

/** Mean perimeter (m) of the converted variants of a map, null when no variant was measured. */
export function mapPerimeter(map: MapEntry): number | null {
  const values = map.variants.map((variant) => variant.stats.dimensions?.perimeter).filter((value): value is number => typeof value === "number" && value > 0);
  return values.length ? values.reduce((sum, value) => sum + value, 0) / values.length : null;
}

export function sortMaps(maps: readonly MapEntry[], sort: MapSort): MapEntry[] {
  if (sort === "default") return [...maps];
  if (sort === "name") return [...maps].sort((a, b) => mapDisplayName(a).localeCompare(mapDisplayName(b), "fr"));
  const direction = sort === "perimeter-asc" ? 1 : -1;
  // Maps without measured size stay at the end in both directions.
  return [...maps].sort((a, b) => {
    const [first, second] = [mapPerimeter(a), mapPerimeter(b)];
    if (first === null || second === null) return first === second ? 0 : first === null ? 1 : -1;
    return (first - second) * direction;
  });
}

export function filterMaps(maps: readonly MapEntry[], filters: MapFilters): MapEntry[] {
  const query = searchKey(filters.query);
  return sortMaps(maps.filter((map) => {
    if (filters.realm !== "all" && realmName(map) !== filters.realm) return false;
    if (filters.onlyAvailable && !map.plan && map.status !== "available") return false;
    if (filters.layout !== "all" && map.layout !== filters.layout) return false;
    if (filters.floors === "multi" && !map.multiFloor) return false;
    if (filters.floors === "single" && (map.multiFloor || map.status !== "available")) return false;
    if (!query) return true;
    return [map.name.fr, map.name.en, map.realm.fr, map.realm.en, map.id].some((text) => text && searchKey(text).includes(query));
  }), filters.sort ?? "default");
}

const numberFormat = new Intl.NumberFormat("fr-FR", { maximumFractionDigits: 1 });

export function formatMetres(value: number | null | undefined, unit = "m"): string {
  return value === null || value === undefined ? "—" : `${numberFormat.format(value)} ${unit}`;
}

export function formatBytes(bytes: number): string {
  if (bytes >= 1e6) return `${numberFormat.format(bytes / 1e6)} Mo`;
  return `${numberFormat.format(Math.max(1, bytes / 1e3))} ko`;
}

export interface StatRow { label: string; value: string; hint?: string }

/** A standard trial (4 survivors) has 7 generators. */
export const STANDARD_GENERATOR_COUNT = 7;

/**
 * Reliability warnings of a variant, computed from its own data: the statistics are never corrected, but a
 * variant whose export is incomplete is flagged.
 */
export function variantWarnings(stats: MapVariantStats): string[] {
  const warnings: string[] = [];
  const generators = stats.counts.generator ?? 0;
  if (generators !== STANDARD_GENERATOR_COUNT) {
    warnings.push(`L'export n'a placé que ${generators} générateur${generators > 1 ? "s" : ""} (une partie standard en compte ${STANDARD_GENERATOR_COUNT}) : les distances entre générateurs ne sont pas représentatives d'une partie réelle.${stats.potential?.counts.generator ? ` Les ${stats.potential.counts.generator} emplacements possibles restent affichés.` : ""}`);
  }
  if (stats.potential && stats.potential.totalObjects > 0 && stats.potential.linkedObjects / stats.potential.totalObjects < 0.9) {
    warnings.push(`Emplacements potentiels partiels : seuls ${stats.potential.linkedObjects} des ${stats.potential.totalObjects} objets présents sont reliés à un emplacement déclaré par les tuiles.`);
  }
  return warnings;
}

export interface StatGroup { id: string; title: string; rows: StatRow[] }

/** Same rows as variantStatRows, grouped for the preview (objects, size, distances). */
export function variantStatGroups(stats: MapVariantStats): StatGroup[] {
  const rows = variantStatRows(stats);
  const objects = rows.slice(0, 10);
  const size = stats.dimensions ? rows.slice(10, 13) : [];
  const distances = rows.slice(10 + size.length);
  return [
    { id: "objects", title: "Objets", rows: objects },
    ...(size.length ? [{ id: "size", title: "Dimensions", rows: size }] : []),
    { id: "distances", title: "Distances", rows: distances },
  ];
}

/** Rows of the statistics table shown for one variant. Every value comes from the measured scene. */
export function variantStatRows(stats: MapVariantStats): StatRow[] {
  const possible = (id: string) => stats.potential?.counts[id];
  const count = (id: string) => `${stats.counts[id] ?? 0}${possible(id) !== undefined ? ` sur ${possible(id)} emplacements` : ""}`;
  const rows: StatRow[] = [
    { label: "Générateurs", value: count("generator") },
    { label: "Casiers", value: count("locker") },
    { label: "Palettes", value: count("pallet") },
    { label: "Fenêtres et passages", value: count("vault") },
    { label: "Crochets", value: count("hook") },
    { label: "Coffres", value: count("chest") },
    { label: "Totems", value: count("totem") },
    { label: "Murs destructibles", value: count("breakable") },
    { label: "Trappe", value: count("hatch") },
    { label: "Portes de sortie", value: count("exitGate") },
  ];
  if (stats.dimensions) {
    rows.push(
      { label: "Dimensions de la grille", value: `${formatMetres(stats.dimensions.width)} × ${formatMetres(stats.dimensions.depth)}`, hint: stats.grid ? `${stats.grid.columns} × ${stats.grid.rows} cases de ${stats.grid.cellSize} m, ${stats.grid.tiles} tuiles` : "" },
      { label: "Surface jouable (cases occupées)", value: formatMetres(stats.dimensions.area, "m²") },
      { label: "Périmètre de la map", value: formatMetres(stats.dimensions.perimeter), hint: "Contour des cases occupées par des tuiles" },
    );
  }
  rows.push(
    { label: "Distance moyenne entre générateurs", value: formatMetres(stats.generators.meanPairwise), hint: "Moyenne de toutes les paires, à plat" },
    { label: "Générateur le plus proche (moyenne)", value: formatMetres(stats.generators.meanNearest) },
    { label: "Générateurs les plus proches / éloignés", value: `${formatMetres(stats.generators.minPairwise)} / ${formatMetres(stats.generators.maxPairwise)}` },
    { label: "Distance moyenne générateur → centre", value: formatMetres(stats.generators.meanDistanceToCenter) },
    { label: "Distance entre les portes de sortie", value: formatMetres(stats.distances.betweenExitGates) },
    { label: "Trappe → générateur le plus proche", value: formatMetres(stats.distances.hatchToNearestGenerator) },
    { label: "Sous-sol → générateur le plus proche", value: formatMetres(stats.distances.basementToNearestGenerator) },
    { label: "Distance moyenne entre palettes", value: formatMetres(stats.distances.pallets?.meanPairwise) },
    { label: "Palette la plus proche (moyenne)", value: formatMetres(stats.distances.pallets?.meanNearest) },
  );
  return rows;
}
