/**
 * Operations exposed by the analysis worker (same code in the tests). Each returns a structured-clone-friendly
 * value and the typed-array buffers to transfer.
 */
import { chaseRoutes, type ChaseStrategy } from "./chase.js";
import { analyseGenerators, patrol, type PatrolObjective, type PatrolTarget } from "./generators.js";
import { runKillerModule } from "./killer-modules.js";
import { mapStatistics } from "./map-stats.js";
import { deadZones, hookField, hookQuery } from "./heatmaps.js";
import { analyseLoops, DEFAULT_LEADS, type LoopClass } from "./loops.js";
import type { NavLayerId, ProfileKind } from "./profiles.js";
import type { AnalysisSession, MeasureMode, Point3, RangeRequest } from "./session.js";

/** Navigation grid of one layer, as used by the viewer's walk mode (scene frame, cm). */
export interface WalkLayerData {
  spec: { originX: number; originY: number; width: number; height: number; cellSize: number };
  agent: { radius: number; height: number; stepHeight: number };
  columnStart: Uint32Array;
  floor: Float32Array;
  ceiling: Float32Array;
  walkable: Uint8Array;
  playable: Uint8Array | null;
}

export interface OperationResult {
  value: unknown;
  transfer: Transferable[];
}

type Handler = (session: AnalysisSession, args: never) => OperationResult;

const plain = (value: unknown): OperationResult => ({ value, transfer: [] });

const HANDLERS: Record<string, Handler> = {
  measure: (session, args: { points: Point3[]; mode: MeasureMode; closed?: boolean }) => plain(session.measure(args.points, args.mode, args.closed ?? false)),
  travel: (session, args: { from: Point3; to: Point3; profile: ProfileKind }) => {
    const result = session.travel(args.from, args.to, args.profile);
    return plain(result ? { points: result.points, horizontal: result.horizontal, length3d: result.length3d, time: result.time, edges: result.edges, assumptions: result.profile.assumptions } : null);
  },
  range: (session, args: RangeRequest) => {
    const result = session.range(args);
    return { value: result, transfer: [result.values.buffer] };
  },
  "range-sight": (session, args: RangeRequest) => {
    const result = session.range({ ...args, kind: "sight" });
    return { value: result, transfer: [result.values.buffer] };
  },
  viewshed: (session, args: { observer: Point3; eyeHeight: number; targetHeight: number; radius: number }) => {
    const result = session.viewshed(args.observer, args.eyeHeight, args.targetHeight, args.radius);
    return { value: result, transfer: [result.values.buffer] };
  },
  sight: (session, args: { a: Point3; b: Point3 }) => plain(session.sight(args.a, args.b)),
  loops: (session, args: { leads?: { low: number; high: number } }) => {
    const hints = new Map(session.scene.objects.filter((object) => object.hint).map((object) => [object.id, object.hint!]));
    return plain(analyseLoops(session, session.scene.objects, hints, args.leads ?? DEFAULT_LEADS));
  },
  hooks: (session, args: { basementOnly?: boolean; withPerks?: boolean }) => {
    const field = hookField(session, args);
    return { value: field, transfer: [field.values.values.buffer, field.second.buffer] };
  },
  hookQuery: (session, args: { point: Point3; basementOnly?: boolean }) => plain(hookQuery(session, args.point, args)),
  deadZones: (session, args: { leadMetres?: number; minClass?: LoopClass }) => {
    const field = deadZones(session, args);
    return { value: field, transfer: [field.values.values.buffer] };
  },
  chase: (session, args: { survivor: Point3; killer: Point3; strategies: ChaseStrategy[] }) => plain(chaseRoutes(session, args.survivor, args.killer, args.strategies)),
  generators: (session) => plain(analyseGenerators(session)),
  patrol: (session, args: { targets: PatrolTarget[]; objective: PatrolObjective; budget?: number }) => plain(patrol(session, args.targets, args.objective, args.budget)),
  killerModule: (session, args: { id: string; point: Point3 | null }) => {
    const result = runKillerModule(session, args.id, args.point);
    return { value: result, transfer: result.values ? [result.values.values.buffer] : [] };
  },
  mapStats: (session, args: { tilesArea?: number | null; perimeter?: number | null; width?: number | null; depth?: number | null }) => plain(mapStatistics(session, args)),
  // Walk mode of the viewer: copies of the open spans and of the walkable / play-area masks of both layers.
  walkData: (session) => {
    const layers = {} as Record<NavLayerId, WalkLayerData>;
    const transfer: Transferable[] = [];
    for (const role of ["survivor", "killer"] as const) {
      const graph = session.graphs[role];
      const layer: WalkLayerData = {
        spec: { ...graph.spec }, agent: { ...graph.agent },
        columnStart: graph.spans.columnStart.slice(), floor: graph.spans.floor.slice(), ceiling: graph.spans.ceiling.slice(),
        walkable: graph.walkable.slice(), playable: graph.playable ? graph.playable.slice() : null,
      };
      layers[role] = layer;
      transfer.push(layer.columnStart.buffer, layer.floor.buffer, layer.ceiling.buffer, layer.walkable.buffer, ...(layer.playable ? [layer.playable.buffer] : []));
    }
    return { value: layers, transfer };
  },
};

export function registerOperation(name: string, handler: Handler): void {
  HANDLERS[name] = handler;
}

export function runOperation(session: AnalysisSession, op: string, args: unknown): OperationResult {
  const handler = HANDLERS[op];
  if (!handler) throw new Error(`Opération inconnue : ${op}`);
  return handler(session, args as never);
}
