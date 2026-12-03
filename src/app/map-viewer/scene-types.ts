/** Shape of scene.json written by scripts/maps/build-map.mjs (only the fields used by the viewer). */

export interface SceneMaterial {
  name: string;
  baseColor?: string | null;
  normal?: string | null;
  orm?: string | null;
  emissive?: string | null;
  alphaTest?: number | null;
  transparent?: boolean;
  color?: number[] | null;
  emissiveColor?: number[] | null;
}

export interface SceneAsset {
  id: string;
  name: string;
  triangles: number;
  lod: boolean;
  lodTriangles?: number;
  sections: string[];
  bounds: { min: [number, number, number]; max: [number, number, number] };
}

export interface SceneRenderable { asset: number; materials: number[]; layer: number }

export interface SceneObject {
  id: string;
  category: string;
  actorClass: string;
  /** Tile grid cell [column, row] of the procedural map, null outside tiles. */
  tile: [number, number] | null;
  level: string | null;
  position: [number, number, number];
  yaw: number;
  assets?: number;
  path: string;
  mergedDuplicates?: number;
}

/** Candidate location declared by a tile Blueprint (ActorSpawner / TileSpawnPoint). */
export interface ScenePotential {
  category: string;
  source: "ActorSpawner" | "TileSpawnPoint";
  name: string;
  tile: [number, number];
  position: [number, number, number];
  /** Index of the object present at this location in this variant, null when unused. */
  realized: number | null;
  candidates?: string[];
  inactive?: string[];
  /** Nested spawners: the location exists only if each listed spawner picks the listed candidate. */
  conditions?: Array<{ spawner: string; candidate: string }>;
  level: string | null;
  weight?: number | null;
}

export type SelectedItem = (SceneObject & { kind: "object"; index: number }) | (ScenePotential & { kind: "potential"; index: number });

export interface SceneLevel { id: string; label: string; minZ: number | null; maxZ: number | null }

export interface SceneCategory { id: string; label: string; color: string }

export interface SceneDocument {
  schemaVersion: number;
  mapId: string;
  seed: number;
  units: { length: "cm"; up: "Z" };
  layers: string[];
  categories: SceneCategory[];
  files: { geometry: string; instances: string; instanceStride: number; textures: string; textureSizes: number[] };
  sizes: { geometry: number; instances: number };
  counts: { instances: number; assets: number; materials: number; renderables: number; triangles: number };
  gridBounds: { minX: number; maxX: number; minY: number; maxY: number } | null;
  levels: SceneLevel[];
  stats: { dimensions: { width: number | null; depth: number | null } | null; grid: { cellSize: number } | null } & Record<string, unknown>;
  materials: SceneMaterial[];
  assets: SceneAsset[];
  renderables: SceneRenderable[];
  objects: SceneObject[];
  potential?: ScenePotential[];
}
