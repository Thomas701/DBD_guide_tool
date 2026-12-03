/** Assembly helpers: triangles → heightfield → open spans → navigation graph. */
import type { TriangleSoup } from "./collision-geometry.js";
import { Heightfield, openSpans, type GridSpec, type OpenSpans } from "./heightfield.js";
import { buildNavGraph, type AgentShape, type NavGraph } from "./nav-graph.js";

/** Tops within this distance merge their walkable flag (coplanar edges of a floor); higher tops stay distinct. */
export const FLAG_MERGE_THRESHOLD = 5;

export function buildOpenSpans(soup: TriangleSoup, spec: GridSpec, agent: AgentShape, walkableSlopeCos: number): OpenSpans {
  const field = new Heightfield(spec);
  field.rasterize(soup, { walkableSlopeCos, mergeThreshold: FLAG_MERGE_THRESHOLD });
  return openSpans(field, agent.height);
}

export function buildGraph(soup: TriangleSoup, spec: GridSpec, agent: AgentShape, walkableSlopeCos: number): NavGraph {
  return buildNavGraph(buildOpenSpans(soup, spec, agent, walkableSlopeCos), agent);
}
