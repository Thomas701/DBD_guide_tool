import { useCallback, useEffect, useMemo, useRef, useState, type PointerEvent as ReactPointerEvent } from "react";
import { loadPlan, renderSeed, SeedImageCache, seedWalkGrid, type LoadedPlan, type PlanImage } from "../../../app/map-plan/loader.js";
import { gameConstant } from "../../../data/game-constants.js";
import { mapDisplayName, realmName, type MapEntry } from "../../../services/map-catalog.js";
import { countCategories, DEFAULT_PLAN_STYLE, OBSTACLE_CLASSES, PLAYABILITY_RULES, seedObjects, TREE_COLOR, type PlanObject, type PlanStyle } from "../../../services/map-plan/plan.js";
import { addLayout, areaMask, findPath, maskGrid, reachableCells, HEAT_STOPS, heatGrid, heatPixels, meanDistanceGrid, nearestDistances, pathLength, SAFE_STOPS, searchRoute, type HeatGrid, type RouteStop } from "../../../services/map-plan/search.js";
import { distanceMetres, fitView, pick, rotateView, rotationTransform, scaleBar, toPlan, toScreen, zoomAt, type PlanView, type Rotation } from "../../../services/map-plan/view.js";
import { CATEGORY_DEFAULT_COLORS } from "../../../services/map-viewer-settings.js";
import "./plan.css";

type Shape = "square" | "circle" | "diamond" | "bar" | "triangle" | "ring";

interface CategoryInfo { id: string; label: string; single: string; shape: Shape; potentialOnly?: boolean }

const CATEGORIES: readonly CategoryInfo[] = [
  { id: "generator", label: "Générateurs", single: "Générateur", shape: "square" },
  { id: "exitGate", label: "Portes de sortie", single: "Porte de sortie", shape: "bar" },
  { id: "hatch", label: "Trappe", single: "Trappe", shape: "diamond" },
  { id: "hook", label: "Crochets", single: "Crochet", shape: "circle" },
  { id: "pallet", label: "Palettes", single: "Palette", shape: "bar" },
  { id: "vault", label: "Fenêtres et passages", single: "Fenêtre ou passage", shape: "diamond" },
  { id: "locker", label: "Casiers", single: "Casier", shape: "square" },
  { id: "chest", label: "Coffres", single: "Coffre", shape: "square" },
  { id: "totem", label: "Totems", single: "Totem", shape: "triangle" },
  { id: "breakable", label: "Murs destructibles", single: "Mur destructible", shape: "bar" },
  { id: "basement", label: "Sous-sol", single: "Sous-sol", shape: "square" },
  { id: "survivorSpawn", label: "Apparition des survivants", single: "Apparition possible d'un survivant", shape: "ring", potentialOnly: true },
  { id: "killerSpawn", label: "Apparition du tueur", single: "Apparition possible du tueur", shape: "ring", potentialOnly: true },
];

const CATEGORY_BY_ID = new Map(CATEGORIES.map((category) => [category.id, category]));
const DEFAULT_HIDDEN = new Set(["locker", "chest", "survivorSpawn", "killerSpawn"]);

interface Marker { kind: "object" | "potential"; category: string; position: readonly [number, number, number]; yaw: number; added?: boolean | undefined; frequency?: number; label?: boolean }

/** Categories offered by the heat map (objects whose location varies between seeds). */
const HEAT_CATEGORIES = ["generator", "hatch", "chest", "totem", "exitGate", "hook", "pallet"] as const;

/** Heat map of the zones far from every hook (where going down leaves the most time to wiggle free). */
const NO_HOOK = "noHook";

/** Seeds sampled for the hook distance map (enough for a stable mean, computed in a few hundred ms). */
const HOOK_SAMPLE = 400;

const FLAME = <svg viewBox="0 0 16 16" aria-hidden="true"><path d="M8.7 1c.4 2.3-.6 3.5-1.7 4.7C5.9 6.9 4.6 8.2 4.6 10.4 4.6 13 6.2 15 8.4 15c2.4 0 4-1.9 4-4.5 0-1.6-.7-2.9-1.6-3.9.1 1.1-.3 2-1.1 2.5.3-2.8-.4-5.6-3-8.1Z" /></svg>;

function heatCanvas(pixels: Uint8ClampedArray, width: number, height: number): HTMLCanvasElement {
  const element = document.createElement("canvas");
  element.width = width;
  element.height = height;
  element.getContext("2d")?.putImageData(new ImageData(pixels as Uint8ClampedArray<ArrayBuffer>, width, height), 0, 0);
  return element;
}

/** Distances at which the hatch is assumed to be spotted (seen or heard), in metres. */
const ROUTE_RADII = [8, 16, 24] as const;

/** Share of the seeds shown next to a potential location. */
function formatShare(frequency: number): string {
  if (frequency <= 0) return "0 %";
  if (frequency < 0.005) return "<1 %";
  return `${Math.round(frequency * 100)} %`;
}

/** Screen rectangles already holding a label ([x0, y0, x1, y1]). */
type LabelBoxes = Array<[number, number, number, number]>;

/** Draws a label unless it would cover one already drawn (returns whether it was drawn). */
function drawLabel(context: CanvasRenderingContext2D, text: string, x: number, y: number, color = "#ffffff", boxes?: LabelBoxes): boolean {
  context.font = "800 11px system-ui, sans-serif";
  const width = context.measureText(text).width;
  const box: [number, number, number, number] = [x - 4, y - 9, x + width + 4, y + 8];
  if (boxes) {
    if (boxes.some((other) => box[0] < other[2] && box[2] > other[0] && box[1] < other[3] && box[3] > other[1])) return false;
    boxes.push(box);
  }
  context.fillStyle = "rgba(10,13,16,0.88)";
  context.beginPath();
  context.roundRect(x - 3, y - 8, width + 6, 15, 4);
  context.fill();
  context.fillStyle = color;
  context.textAlign = "left";
  context.textBaseline = "middle";
  context.fillText(text, x, y);
  return true;
}

const BAR_LENGTH: Record<string, number> = { pallet: 2.6, exitGate: 3.4, breakable: 2.6 };

/** Shape path of a marker centred on the origin (already rotated). */
function markerPath(context: CanvasRenderingContext2D, shape: Shape, category: string, size: number): void {
  const half = size / 2;
  context.beginPath();
  switch (shape) {
    case "square": context.rect(-half, -half, size, size); break;
    case "diamond": context.moveTo(0, -half * 1.25); context.lineTo(half * 1.25, 0); context.lineTo(0, half * 1.25); context.lineTo(-half * 1.25, 0); context.closePath(); break;
    case "triangle": context.moveTo(0, -half * 1.25); context.lineTo(half * 1.15, half * 0.95); context.lineTo(-half * 1.15, half * 0.95); context.closePath(); break;
    case "bar": {
      // Pallets and gates lie across the object's Y axis.
      const length = size * (BAR_LENGTH[category] ?? 2);
      context.rect(-size * 0.32, -length / 2, size * 0.64, length);
      break;
    }
    default: context.arc(0, 0, half * 0.9, 0, Math.PI * 2);
  }
}

/**
 * Markers stay readable on any terrain: a dark halo and a light rim around a saturated fill (objects); potential
 * locations take the shape of their category, hatched in a dashed outline over a translucent fill (spawn points:
 * a cross), with their share of the seeds when `label` is set.
 */
function drawMarker(context: CanvasRenderingContext2D, marker: Marker, sx: number, sy: number, size: number, rotation: Rotation): void {
  const info = CATEGORY_BY_ID.get(marker.category);
  const color = CATEGORY_DEFAULT_COLORS[marker.category] ?? "#ffffff";
  context.save();
  context.translate(sx, sy);
  if (marker.kind === "potential") {
    const shape = info?.shape ?? "circle";
    context.lineJoin = "round";
    context.lineCap = "round";
    if (shape === "ring") {
      // Spawn points: a cross.
      const arm = Math.max(4, size * 0.45);
      context.beginPath();
      context.moveTo(-arm, -arm); context.lineTo(arm, arm);
      context.moveTo(arm, -arm); context.lineTo(-arm, arm);
      context.lineWidth = 6;
      context.strokeStyle = "rgba(0,0,0,0.9)";
      context.stroke();
      context.lineWidth = 3;
      context.strokeStyle = color;
      context.stroke();
    } else {
      context.rotate((rotation * Math.PI) / 2);
      markerPath(context, shape === "bar" ? "diamond" : shape, marker.category, size * 0.95);
      context.globalAlpha = 0.35;
      context.fillStyle = color;
      context.fill();
      context.globalAlpha = 1;
      context.lineWidth = 5;
      context.strokeStyle = "rgba(0,0,0,0.9)";
      context.stroke();
      context.lineWidth = 2.5;
      context.setLineDash([3.5, 2.5]);
      context.strokeStyle = color;
      context.stroke();
      context.setLineDash([]);
    }
    context.restore();
    return;
  }
  // Screen y points down: a counter-clockwise plan yaw is a clockwise canvas rotation; the plan's own quarter turns
  // are clockwise on screen.
  context.rotate(-marker.yaw + (rotation * Math.PI) / 2);
  const shape = info?.shape ?? "circle";
  markerPath(context, shape, marker.category, size);
  context.lineJoin = "round";
  // Halo: dark outer line, then a light rim, then the fill.
  context.lineWidth = 5;
  context.strokeStyle = "rgba(0,0,0,0.9)";
  context.stroke();
  context.lineWidth = 2.5;
  context.strokeStyle = marker.added ? color : "#ffffff";
  if (marker.added) context.setLineDash([3, 2]);
  context.stroke();
  context.setLineDash([]);
  context.fillStyle = marker.added ? "rgba(0,0,0,0.55)" : color;
  context.fill();
  context.restore();
}

/** Drawing order: most important objects last (on top). */
const MARKER_ORDER: Record<string, number> = { generator: 9, exitGate: 8, hatch: 8, basement: 7, hook: 6, pallet: 5, vault: 4, totem: 4, breakable: 3, chest: 2, locker: 1 };

/** Marker size factor (screen pixels at the default zoom grow with the zoom). */
const MARKER_SCALE = { min: 0.5, max: 2.5, default: 1.15 } as const;

const ROTATION_KEY = "dbd-build-tool.map-plan-rotation";

/** Orientation chosen for each map (quarter turns), kept between visits. */
function readRotation(mapId: string): Rotation {
  try {
    const value = Number((JSON.parse(localStorage.getItem(ROTATION_KEY) ?? "{}") as Record<string, unknown>)[mapId]);
    return value === 1 || value === 2 || value === 3 ? value : 0;
  } catch { return 0; }
}

function saveRotation(mapId: string, rotation: Rotation): void {
  try {
    const all = JSON.parse(localStorage.getItem(ROTATION_KEY) ?? "{}") as Record<string, number>;
    if (rotation) all[mapId] = rotation; else delete all[mapId];
    localStorage.setItem(ROTATION_KEY, JSON.stringify(all));
  } catch { /* The rotation still applies without storage. */ }
}

const styleKey = (style: PlanStyle) => `${Number(style.colors)}${Number(style.relief)}${Number(style.foliage)}${Number(style.upperFloors)}`;

export function MapPlanViewer({ map, onClose }: { map: MapEntry; onClose: () => void }) {
  const summary = map.plan!;
  const [loaded, setLoaded] = useState<LoadedPlan | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [seedIndex, setSeedIndex] = useState(0);
  const [seedDraft, setSeedDraft] = useState<string | null>(null);
  // Categories whose potential locations (all seeds) are shown: toggled by a right click on the legend.
  const [potentialFor, setPotentialFor] = useState<ReadonlySet<string>>(new Set());
  const [markerScale, setMarkerScale] = useState<number>(MARKER_SCALE.default);
  const [hidden, setHidden] = useState<ReadonlySet<string>>(DEFAULT_HIDDEN);
  const [style, setStyle] = useState<PlanStyle>(DEFAULT_PLAN_STYLE);
  const [legendOpen, setLegendOpen] = useState(() => typeof window === "undefined" || window.innerWidth > 720);
  const [measuring, setMeasuring] = useState(false);
  const [measure, setMeasure] = useState<Array<[number, number]>>([]);
  const [hover, setHover] = useState<{ marker: Marker; x: number; y: number } | null>(null);
  const [renderTime, setRenderTime] = useState<number | null>(null);
  const [image, setImage] = useState<PlanImage | null>(null);
  const [rotation, setRotation] = useState<Rotation>(() => readRotation(map.id));
  const [heat, setHeat] = useState<string>("");
  const [route, setRoute] = useState(false);
  const [routeRadius, setRouteRadius] = useState<number>(16);

  const stage = useRef<HTMLDivElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const view = useRef<PlanView | null>(null);
  const cache = useMemo(() => new SeedImageCache(12), []);
  const frame = useRef(0);
  const drawRef = useRef<() => void>(() => undefined);
  const scheduleDraw = useCallback(() => {
    if (frame.current) return;
    frame.current = requestAnimationFrame(() => { frame.current = 0; drawRef.current(); });
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    loadPlan(map.id, summary.version, controller.signal)
      .then((result) => setLoaded(result))
      .catch((reason: unknown) => { if (!controller.signal.aborted) setError(reason instanceof Error ? reason.message : "Le plan n'a pas pu être chargé."); });
    return () => controller.abort();
  }, [map.id, summary.version]);

  const plan = loaded?.plan ?? null;
  const seed = plan?.seeds[seedIndex] ?? null;

  // Seed image: composed on demand, then the neighbours are prepared in idle time (instant previous / next).
  useEffect(() => {
    if (!loaded || !seed) return;
    const key = `${seed.seed}|${styleKey(style)}`;
    let current = cache.get(key);
    if (!current) {
      const started = performance.now();
      current = renderSeed(loaded, seed, style);
      setRenderTime(Math.round(performance.now() - started));
      cache.set(key, current);
    } else {
      setRenderTime(0);
    }
    setImage(current);
    let cancelled = false;
    const neighbours = [seedIndex + 1, seedIndex - 1].map((index) => loaded.plan.seeds[index]).filter((item) => item !== undefined);
    const prepare = () => {
      const next = neighbours.shift();
      if (cancelled || !next) return;
      const nextKey = `${next.seed}|${styleKey(style)}`;
      if (!cache.get(nextKey)) cache.set(nextKey, renderSeed(loaded, next, style));
      schedule();
    };
    const idle = (window as Window & { requestIdleCallback?: (callback: () => void) => number }).requestIdleCallback;
    const schedule = () => { if (!cancelled && neighbours.length) { if (idle) idle(prepare); else window.setTimeout(prepare, 50); } };
    schedule();
    return () => { cancelled = true; };
  }, [loaded, seed, seedIndex, style, cache]);

  // The generators added by the tool are always shown: every seed is played with 7 generators.
  const objects = useMemo<PlanObject[]>(() => (plan && seed ? seedObjects(plan, seed, { playable: true }) : []), [plan, seed]);
  const counts = useMemo(() => countCategories(objects, plan ?? undefined), [objects, plan]);

  // Mean distance to the nearest hook over sampled seeds, computed in small batches (the page stays responsive).
  const [hookField, setHookField] = useState<{ planId: string; grid: HeatGrid; seeds: number } | null>(null);
  const [hookProgress, setHookProgress] = useState(0);
  useEffect(() => {
    if (!plan || heat !== NO_HOOK || hookField?.planId === plan.mapId) return;
    const cell = 200;
    const area = areaMask(plan.bounds, Object.values(plan.summary.potential).flat().map((point) => [point.p[0], point.p[1]] as const), cell, 2000);
    const field = nearestDistances(plan.bounds, cell, area);
    const step = Math.max(1, Math.floor(plan.seeds.length / HOOK_SAMPLE));
    const indices = plan.seeds.map((_, index) => index).filter((index) => index % step === 0);
    let position = 0;
    let timer = 0;
    const batch = () => {
      const end = Math.min(indices.length, position + 25);
      for (; position < end; position += 1) {
        const hooks = seedObjects(plan, plan.seeds[indices[position]!]!).filter((object) => object.category === "hook").map((object) => [object.position[0], object.position[1]] as const);
        addLayout(field, plan.bounds, hooks);
      }
      setHookProgress(position / indices.length);
      if (position < indices.length) timer = window.setTimeout(batch, 0);
      else setHookField({ planId: plan.mapId, grid: meanDistanceGrid(field), seeds: field.layouts });
    };
    timer = window.setTimeout(batch, 0);
    return () => window.clearTimeout(timer);
  }, [plan, heat, hookField]);

  // Walkable cells of the seed shown: legs of the hatch route; with a floor only: playable area of the hook map.
  const walk = useMemo(() => (loaded && seed && route ? seedWalkGrid(loaded, seed) : null), [loaded, seed, route]);
  const floorGrid = useMemo(() => (loaded && seed && heat === NO_HOOK ? seedWalkGrid(loaded, seed, true) : null), [loaded, seed, heat]);

  // Heat map: frequency of a category (1 m cells), or distance to the nearest hook (2 m cells), drawn under the
  // markers with the plan's transform.
  const heatImage = useMemo(() => {
    if (!plan || !heat) return null;
    if (heat === NO_HOOK) {
      if (hookField?.planId !== plan.mapId) return null;
      // Only the playable area of the seed shown: walk cells reachable from the survivors' spawn points.
      let grid = hookField.grid;
      if (floorGrid) {
        const spawns = (plan.summary.potential.survivorSpawn ?? []).map((point) => [point.p[0], point.p[1]] as const);
        const reachable = reachableCells(floorGrid, plan.bounds, plan.resolution, spawns);
        grid = maskGrid(grid, floorGrid, reachable, Math.round(grid.cell / (floorGrid.cell * plan.resolution)));
      }
      return { element: heatCanvas(heatPixels(grid, 1.6, SAFE_STOPS, 0.15), grid.width, grid.height), cell: grid.cell, best: grid.max, count: hookField.seeds, total: plan.seeds.length };
    }
    const points = plan.summary.potential[heat] ?? [];
    const grid = heatGrid(plan.bounds, points);
    const best = points.reduce((max, point) => Math.max(max, point.f), 0);
    return { element: heatCanvas(heatPixels(grid), grid.width, grid.height), cell: grid.cell, best, count: points.filter((point) => point.f > 0).length, total: points.length };
  }, [plan, heat, hookField, floorGrid]);

  // Advised hatch route: its stops hold for every seed; the walking legs follow the layout of the seed shown.
  const routeStops = useMemo<RouteStop[]>(() => (plan && route ? searchRoute(plan.summary.potential.hatch ?? [], routeRadius * 100) : []), [plan, route, routeRadius]);
  const routeLegs = useMemo(() => {
    if (!plan || !walk || routeStops.length < 2) return [];
    const legs: Array<Array<[number, number]>> = [];
    for (let index = 1; index < routeStops.length; index += 1) {
      const a = routeStops[index - 1]!.p, b = routeStops[index]!.p;
      legs.push(findPath(walk, plan.bounds, plan.resolution, [a[0], a[1]], [b[0], b[1]]) ?? [[a[0], a[1]], [b[0], b[1]]]);
    }
    return legs;
  }, [plan, walk, routeStops]);
  const routeMetres = routeLegs.reduce((sum, leg) => sum + pathLength(leg), 0) / 100;

  const markers = useMemo<Marker[]>(() => {
    if (!plan) return [];
    const list: Marker[] = [];
    // Potential locations whose share is written next to them: the heat map's category.
    const labelled = new Set<string>(heat && heat !== NO_HOOK ? [heat] : []);
    // Shown: the heat map's category, the hatch on its route (without shares: the stops carry the probabilities),
    // the categories chosen with a right click and the spawn points (only potential locations).
    const shown = new Set<string>([
      ...labelled,
      ...(route ? ["hatch"] : []),
      ...[...potentialFor, "survivorSpawn", "killerSpawn"].filter((category) => !hidden.has(category)),
    ]);
    for (const category of shown) {
      for (const point of plan.summary.potential[category] ?? []) list.push({ kind: "potential", category, position: point.p, yaw: 0, frequency: point.f, label: labelled.has(category) });
    }
    // Potential locations first (under the objects), the most frequent on top.
    list.sort((a, b) => (a.frequency ?? 0) - (b.frequency ?? 0));
    const visible = objects.filter((object) => !hidden.has(object.category)).sort((a, b) => (MARKER_ORDER[a.category] ?? 0) - (MARKER_ORDER[b.category] ?? 0));
    for (const object of visible) list.push({ kind: "object", category: object.category, position: object.position, yaw: object.yaw, added: object.added });
    return list;
  }, [plan, objects, potentialFor, hidden, heat, route]);

  const draw = useCallback(() => {
    const element = canvas.current;
    const container = stage.current;
    if (!element || !container || !plan) return;
    const ratio = window.devicePixelRatio || 1;
    const width = container.clientWidth;
    const height = container.clientHeight;
    if (element.width !== Math.round(width * ratio) || element.height !== Math.round(height * ratio)) {
      element.width = Math.round(width * ratio);
      element.height = Math.round(height * ratio);
    }
    const context = element.getContext("2d");
    if (!context) return;
    if (!view.current) view.current = fitImage(plan, width, height, rotation);
    const current = view.current;
    context.setTransform(ratio, 0, 0, ratio, 0, 0);
    context.fillStyle = "#0b0e11";
    context.fillRect(0, 0, width, height);
    if (image) {
      context.save();
      context.translate(current.x0, current.y0);
      context.scale(current.scale, current.scale);
      context.transform(...rotationTransform(plan, current.rotation));
      context.imageSmoothingEnabled = current.scale < 3;
      context.imageSmoothingQuality = "high";
      context.drawImage(image, 0, 0);
      // Terrain slightly darkened so the markers stand out.
      context.fillStyle = heatImage || route ? "rgba(6,8,10,0.5)" : "rgba(6,8,10,0.3)";
      context.fillRect(0, 0, image.width, image.height);
      if (heatImage) {
        // One heat cell = cell / resolution image pixels.
        const k = heatImage.cell / plan.resolution;
        context.imageSmoothingEnabled = true;
        context.drawImage(heatImage.element, 0, 0, heatImage.element.width * k, heatImage.element.height * k);
      }
      context.restore();
    }
    // Grid of the tiles (16 m cells), faint.
    context.strokeStyle = "rgba(255,255,255,0.06)";
    context.lineWidth = 1;
    const tile = plan.grid.tileSize;
    context.beginPath();
    // Lines are axis-aligned on screen whatever the rotation: snapped to the pixel grid to stay crisp.
    const line = (ax: number, ay: number, bx: number, by: number) => {
      const [x0, y0] = toScreen(plan, current, ax, ay);
      const [x1, y1] = toScreen(plan, current, bx, by);
      const snapX = Math.abs(x0 - x1) < 0.5, snapY = Math.abs(y0 - y1) < 0.5;
      context.moveTo(snapX ? Math.round(x0) + 0.5 : x0, snapY ? Math.round(y0) + 0.5 : y0);
      context.lineTo(snapX ? Math.round(x0) + 0.5 : x1, snapY ? Math.round(y0) + 0.5 : y1);
    };
    const halfWidth = (plan.grid.width / 2) * tile, halfHeight = (plan.grid.height / 2) * tile;
    for (let x = -plan.grid.width / 2; x <= plan.grid.width / 2; x += 1) line(x * tile, halfHeight, x * tile, -halfHeight);
    for (let y = -plan.grid.height / 2; y <= plan.grid.height / 2; y += 1) line(-halfWidth, y * tile, halfWidth, y * tile);
    context.stroke();
    const size = markerScale * Math.max(9, Math.min(22, 7 + current.scale * 3.5));
    // Hatch route: spotting zones, then the walking legs (dark halo, light line, arrows).
    if (routeStops.length) {
      context.save();
      const radiusPixels = (routeRadius * 100 / plan.resolution) * current.scale;
      for (const stop of routeStops) {
        const [sx, sy] = toScreen(plan, current, stop.p[0], stop.p[1]);
        context.beginPath();
        context.arc(sx, sy, radiusPixels, 0, Math.PI * 2);
        context.fillStyle = "rgba(196,150,255,0.08)";
        context.fill();
        context.setLineDash([6, 5]);
        context.lineWidth = 1.5;
        context.strokeStyle = "rgba(214,182,255,0.55)";
        context.stroke();
        context.setLineDash([]);
      }
      context.lineJoin = "round";
      context.lineCap = "round";
      for (const leg of routeLegs) {
        const points = leg.map(([x, y]) => toScreen(plan, current, x, y));
        context.beginPath();
        points.forEach(([x, y], index) => (index ? context.lineTo(x, y) : context.moveTo(x, y)));
        context.lineWidth = 7;
        context.strokeStyle = "rgba(0,0,0,0.85)";
        context.stroke();
        context.lineWidth = 3.5;
        context.strokeStyle = "#e3ccff";
        context.stroke();
        // Arrow at the middle of the leg's longest segment.
        let best = 1, bestLength = -1;
        for (let index = 1; index < points.length; index += 1) {
          const length = Math.hypot(points[index]![0] - points[index - 1]![0], points[index]![1] - points[index - 1]![1]);
          if (length > bestLength) { bestLength = length; best = index; }
        }
        if (bestLength > 30) {
          const [ax, ay] = points[best - 1]!, [bx, by] = points[best]!;
          const angle = Math.atan2(by - ay, bx - ax);
          context.save();
          context.translate((ax + bx) / 2, (ay + by) / 2);
          context.rotate(angle);
          context.beginPath();
          context.moveTo(7, 0); context.lineTo(-5, -6); context.lineTo(-5, 6); context.closePath();
          context.lineWidth = 3;
          context.strokeStyle = "rgba(0,0,0,0.85)";
          context.stroke();
          context.fillStyle = "#e3ccff";
          context.fill();
          context.restore();
        }
      }
      context.restore();
    }
    for (const marker of markers) {
      const [sx, sy] = toScreen(plan, current, marker.position[0], marker.position[1]);
      if (sx < -40 || sy < -40 || sx > width + 40 || sy > height + 40) continue;
      drawMarker(context, marker, sx, sy, size, current.rotation ?? 0);
    }
    // Labels: route stops first, then the shares of the most frequent locations, skipping those that would overlap.
    const boxes: LabelBoxes = [];
    for (const stop of routeStops) {
      const [sx, sy] = toScreen(plan, current, stop.p[0], stop.p[1]);
      boxes.push([sx - 12, sy - 12, sx + 12, sy + 12]);
    }
    routeStops.forEach((stop) => {
      const [sx, sy] = toScreen(plan, current, stop.p[0], stop.p[1]);
      drawLabel(context, `${Math.round(stop.cumulative * 100)} %`, sx + 17, sy - 12, "#e3ccff", boxes);
    });
    const labelled = markers.filter((marker) => marker.label && marker.frequency !== undefined).sort((a, b) => b.frequency! - a.frequency!);
    for (const marker of labelled) {
      const [sx, sy] = toScreen(plan, current, marker.position[0], marker.position[1]);
      if (sx < -40 || sy < -40 || sx > width + 40 || sy > height + 40) continue;
      drawLabel(context, formatShare(marker.frequency!), sx + size * 0.7, sy - size * 0.45, "#ffffff", boxes);
    }
    // Numbered stops of the route, with the probability of having found the hatch once there.
    routeStops.forEach((stop, index) => {
      const [sx, sy] = toScreen(plan, current, stop.p[0], stop.p[1]);
      context.save();
      context.beginPath();
      context.arc(sx, sy, 11, 0, Math.PI * 2);
      context.fillStyle = "#7d3fe0";
      context.fill();
      context.lineWidth = 2.5;
      context.strokeStyle = "#ffffff";
      context.stroke();
      context.fillStyle = "#ffffff";
      context.font = "800 12px system-ui, sans-serif";
      context.textAlign = "center";
      context.textBaseline = "middle";
      context.fillText(String(index + 1), sx, sy + 0.5);
      context.restore();
    });
    // Measure.
    if (measure.length) {
      context.save();
      context.strokeStyle = "#ffffff";
      context.fillStyle = "#ffffff";
      context.lineWidth = 2;
      const points = measure.map(([x, y]) => toScreen(plan, current, x, y));
      context.beginPath();
      points.forEach(([x, y], index) => (index ? context.lineTo(x, y) : context.moveTo(x, y)));
      context.stroke();
      for (const [x, y] of points) { context.beginPath(); context.arc(x, y, 4, 0, Math.PI * 2); context.fill(); }
      if (measure.length === 2) {
        const [[ax, ay], [bx, by]] = points as [[number, number], [number, number]];
        const label = `${distanceMetres(measure[0]!, measure[1]!).toLocaleString("fr-FR", { maximumFractionDigits: 1 })} m`;
        context.font = "700 13px system-ui, sans-serif";
        const textWidth = context.measureText(label).width;
        const mx = (ax + bx) / 2, my = (ay + by) / 2 - 12;
        context.fillStyle = "#0d1114e6";
        context.fillRect(mx - textWidth / 2 - 6, my - 11, textWidth + 12, 20);
        context.fillStyle = "#ffffff";
        context.textAlign = "center";
        context.fillText(label, mx, my + 4);
      }
      context.restore();
    }
    // Scale bar.
    const bar = scaleBar(plan, current);
    context.save();
    context.translate(width - bar.pixels - 22, height - 22);
    context.fillStyle = "#0d1114cc";
    context.fillRect(-6, -18, bar.pixels + 12, 28);
    context.strokeStyle = "#eef0f1";
    context.lineWidth = 2;
    context.beginPath();
    context.moveTo(0, -4); context.lineTo(0, 2); context.lineTo(bar.pixels, 2); context.lineTo(bar.pixels, -4);
    context.stroke();
    context.fillStyle = "#eef0f1";
    context.font = "700 11px system-ui, sans-serif";
    context.fillText(`${bar.metres} m`, 4, -6);
    context.restore();
  }, [plan, image, markers, measure, markerScale, rotation, heatImage, route, routeStops, routeLegs, routeRadius]);

  useEffect(() => { drawRef.current = draw; scheduleDraw(); }, [draw, scheduleDraw]);

  useEffect(() => {
    const container = stage.current;
    if (!container) return;
    const observer = new ResizeObserver(() => scheduleDraw());
    observer.observe(container);
    return () => observer.disconnect();
  }, [scheduleDraw]);

  const resetView = useCallback(() => {
    const container = stage.current;
    if (!plan || !container) return;
    view.current = fitImage(plan, container.clientWidth, container.clientHeight, view.current?.rotation ?? rotation);
    scheduleDraw();
  }, [plan, scheduleDraw, rotation]);

  /** Quarter turn of the plan around the centre of the screen (1: to the right, −1: to the left). */
  const rotate = useCallback((turns: 1 | -1) => {
    const container = stage.current;
    if (!plan || !container) return;
    const next = (((rotation + turns) % 4) + 4) % 4 as Rotation;
    if (view.current) view.current = rotateView(plan, view.current, turns, container.clientWidth / 2, container.clientHeight / 2);
    setRotation(next);
    saveRotation(map.id, next);
    setHover(null);
    scheduleDraw();
  }, [plan, rotation, map.id, scheduleDraw]);

  const zoom = useCallback((factor: number, sx?: number, sy?: number) => {
    const container = stage.current;
    if (!view.current || !container) return;
    view.current = zoomAt(view.current, factor, sx ?? container.clientWidth / 2, sy ?? container.clientHeight / 2);
    scheduleDraw();
  }, [scheduleDraw]);

  // Wheel zoom (non-passive listener: the page must not scroll).
  useEffect(() => {
    const element = canvas.current;
    if (!element) return;
    const onWheel = (event: WheelEvent) => {
      event.preventDefault();
      const rect = element.getBoundingClientRect();
      zoom(Math.exp(-event.deltaY * (event.deltaMode === 1 ? 0.05 : 0.0015)), event.clientX - rect.left, event.clientY - rect.top);
    };
    element.addEventListener("wheel", onWheel, { passive: false });
    return () => element.removeEventListener("wheel", onWheel);
  }, [zoom, loaded]);

  const seedCount = plan?.seeds.length ?? 0;
  const goTo = useCallback((index: number) => {
    if (!seedCount) return;
    setSeedIndex(((index % seedCount) + seedCount) % seedCount);
    setSeedDraft(null);
  }, [seedCount]);
  const randomSeed = useCallback(() => goTo(Math.floor(Math.random() * seedCount)), [goTo, seedCount]);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      const target = event.target as HTMLElement | null;
      if (target && /^(INPUT|SELECT|TEXTAREA)$/.test(target.tagName)) return;
      if (event.ctrlKey || event.metaKey || event.altKey) return;
      if (event.key === "ArrowRight") { goTo(seedIndex + 1); event.preventDefault(); }
      else if (event.key === "ArrowLeft") { goTo(seedIndex - 1); event.preventDefault(); }
      else if (event.key === "r" || event.key === "R") randomSeed();
      else if (event.key === "+" || event.key === "=") zoom(1.25);
      else if (event.key === "-") zoom(0.8);
      else if (event.key === "0") resetView();
      else if (event.key === "[") rotate(-1);
      else if (event.key === "]") rotate(1);
      else if (event.key === "Escape" && (measuring || measure.length)) { setMeasuring(false); setMeasure([]); event.preventDefault(); }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [goTo, seedIndex, randomSeed, zoom, resetView, rotate, measuring, measure.length]);

  // Pointer: drag to pan, pinch to zoom, click to measure; hover shows the object under the cursor.
  const pointers = useRef(new Map<number, { x: number; y: number }>());
  const gesture = useRef<{ moved: boolean; startX: number; startY: number; distance: number } | null>(null);
  const local = (event: ReactPointerEvent) => {
    const rect = canvas.current!.getBoundingClientRect();
    return { x: event.clientX - rect.left, y: event.clientY - rect.top };
  };
  const onPointerDown = (event: ReactPointerEvent<HTMLCanvasElement>) => {
    event.currentTarget.setPointerCapture(event.pointerId);
    const point = local(event);
    pointers.current.set(event.pointerId, point);
    const all = [...pointers.current.values()];
    gesture.current = { moved: all.length > 1, startX: point.x, startY: point.y, distance: all.length > 1 ? Math.hypot(all[0]!.x - all[1]!.x, all[0]!.y - all[1]!.y) : 0 };
  };
  const onPointerMove = (event: ReactPointerEvent<HTMLCanvasElement>) => {
    const point = local(event);
    const previous = pointers.current.get(event.pointerId);
    if (previous && view.current && gesture.current) {
      pointers.current.set(event.pointerId, point);
      const all = [...pointers.current.values()];
      if (all.length > 1) {
        const distance = Math.hypot(all[0]!.x - all[1]!.x, all[0]!.y - all[1]!.y);
        const middle = { x: (all[0]!.x + all[1]!.x) / 2, y: (all[0]!.y + all[1]!.y) / 2 };
        if (gesture.current.distance > 0) view.current = zoomAt(view.current, distance / gesture.current.distance, middle.x, middle.y);
        gesture.current.distance = distance;
        gesture.current.moved = true;
      } else {
        const dx = point.x - previous.x, dy = point.y - previous.y;
        if (Math.hypot(point.x - gesture.current.startX, point.y - gesture.current.startY) > 4) gesture.current.moved = true;
        if (gesture.current.moved) view.current = { ...view.current, x0: view.current.x0 + dx, y0: view.current.y0 + dy };
      }
      setHover(null);
      scheduleDraw();
      return;
    }
    if (!plan || !view.current || event.pointerType !== "mouse") return;
    const index = pick(plan, view.current, markers.map((marker) => marker.position), point.x, point.y, 10);
    setHover(index >= 0 ? { marker: markers[index]!, x: point.x, y: point.y } : null);
  };
  const onPointerUp = (event: ReactPointerEvent<HTMLCanvasElement>) => {
    const point = local(event);
    pointers.current.delete(event.pointerId);
    const current = gesture.current;
    if (pointers.current.size === 0) gesture.current = null;
    if (!current || current.moved || !plan || !view.current) return;
    if (measuring) {
      const planPoint = toPlan(plan, view.current, point.x, point.y);
      setMeasure((previous) => (previous.length >= 2 ? [planPoint] : [...previous, planPoint]));
      return;
    }
    if (event.pointerType !== "mouse") {
      const index = pick(plan, view.current, markers.map((marker) => marker.position), point.x, point.y, 18);
      setHover(index >= 0 ? { marker: markers[index]!, x: point.x, y: point.y } : null);
    }
  };

  const toggleCategory = (id: string) => setHidden((current) => {
    const next = new Set(current);
    if (next.has(id)) next.delete(id); else next.add(id);
    return next;
  });

  const added = seed?.add?.length ?? 0;
  const gameColors = Boolean(loaded?.atlas.colors && style.colors);
  const issues = seed?.issues ?? [];
  const togglePotential = (id: string) => {
    setPotentialFor((current) => {
      const next = new Set(current);
      if (next.has(id)) next.delete(id); else next.add(id);
      return next;
    });
    // Showing a category's locations also shows the category.
    if (!potentialFor.has(id)) setHidden((current) => { const next = new Set(current); next.delete(id); return next; });
  };

  return <main className="map-viewer map-plan">
    <div className="map-viewer-stage" ref={stage}>
      <canvas
        ref={canvas}
        className={`map-viewer-canvas${measuring ? " is-measuring" : ""}`}
        aria-label={`Plan 2D de ${mapDisplayName(map)}`}
        role="img"
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={onPointerUp}
        onPointerCancel={(event) => { pointers.current.delete(event.pointerId); gesture.current = null; }}
        onPointerLeave={() => setHover(null)}
        onDoubleClick={(event) => { const point = local(event as unknown as ReactPointerEvent); zoom(1.6, point.x, point.y); }}
      />
      {hover ? <div className="map-plan-tooltip" style={{ left: hover.x + 14, top: hover.y + 14 }} role="status">
        <strong>{CATEGORY_BY_ID.get(hover.marker.category)?.single ?? hover.marker.category}</strong>
        {hover.marker.kind === "potential" ? <span>Emplacement possible · occupé dans {Math.round((hover.marker.frequency ?? 0) * 100)} % des graines</span> : null}
        {hover.marker.added ? <span>Ajouté par l'outil pour atteindre 7 générateurs</span> : null}
        {hover.marker.position[2] > 250 ? <span>En hauteur ({(hover.marker.position[2] / 100).toLocaleString("fr-FR", { maximumFractionDigits: 1 })} m)</span> : hover.marker.position[2] < -250 ? <span>En sous-sol</span> : null}
      </div> : null}
    </div>

    <div className="map-overlay">
      <header className="map-viewer-toolbar">
        <button type="button" className="map-tool" onClick={onClose}>← Maps</button>
        <div className="map-viewer-title">
          <strong>{mapDisplayName(map)} · plan 2D</strong>
          <span>{realmName(map)}{renderTime !== null && renderTime > 0 ? ` · rendu en ${renderTime} ms` : ""}</span>
        </div>
        <div className="map-plan-seed" role="group" aria-label="Graine">
          <button type="button" className="map-tool" onClick={() => goTo(seedIndex - 1)} disabled={!plan} aria-label="Graine précédente" title="Graine précédente (←)">◀</button>
          <label>
            <span>Graine</span>
            <input
              type="number"
              inputMode="numeric"
              min={plan?.seeds[0]?.seed}
              max={plan?.seeds[seedCount - 1]?.seed}
              value={seedDraft ?? String(seed?.seed ?? "")}
              disabled={!plan}
              onChange={(event) => {
                setSeedDraft(event.target.value);
                const wanted = Number(event.target.value);
                const index = plan?.seeds.findIndex((item) => item.seed === wanted) ?? -1;
                if (index >= 0) setSeedIndex(index);
              }}
              onBlur={() => setSeedDraft(null)}
            />
          </label>
          <button type="button" className="map-tool" onClick={() => goTo(seedIndex + 1)} disabled={!plan} aria-label="Graine suivante" title="Graine suivante (→)">▶</button>
          <button type="button" className="map-tool" onClick={randomSeed} disabled={!plan} title="Graine au hasard (R)">Au hasard</button>
        </div>
        <div className="map-segmented" role="group" aria-label="Zoom">
          <button type="button" onClick={() => zoom(0.8)} aria-label="Dézoomer" title="Dézoomer (−)">−</button>
          <button type="button" onClick={resetView} title="Ajuster à l'écran (0)">Ajuster</button>
          <button type="button" onClick={() => zoom(1.25)} aria-label="Zoomer" title="Zoomer (+)">+</button>
        </div>
        <div className="map-segmented map-plan-rotate" role="group" aria-label="Rotation du plan">
          <button type="button" onClick={() => rotate(-1)} disabled={!plan} aria-label="Pivoter de 90° vers la gauche" title="Pivoter de 90° vers la gauche ([)">⟲ 90°</button>
          <button type="button" onClick={() => rotate(1)} disabled={!plan} aria-label="Pivoter de 90° vers la droite" title="Pivoter de 90° vers la droite (])">90° ⟳</button>
        </div>
        <button type="button" className="map-tool" aria-pressed={measuring} onClick={() => { setMeasuring(!measuring); setMeasure([]); }} title="Cliquez deux points pour mesurer une distance à plat (Échap pour annuler)">Mesurer</button>
      </header>

      <div className="map-overlay-body">
        <div className={`map-legend-drawer${legendOpen ? " is-open" : ""}`}>
          <aside className="map-legend" aria-label="Légende du plan" aria-hidden={!legendOpen} inert={!legendOpen}>
            <header><strong>Plan 2D</strong><small>{seed ? `Graine ${seed.seed} · ${seedCount} pré-générées` : ""}</small></header>
            {error ? <p className="map-warning" role="alert">{error}</p> : !plan ? <p className="map-legend-note">Chargement du plan…</p> : <>
              <section className="map-legend-section">
                <div className="map-legend-actions">
                  <button type="button" onClick={() => setHidden(new Set())}>Tout afficher</button>
                  <button type="button" onClick={() => setHidden(new Set(CATEGORIES.map((category) => category.id)))}>Tout masquer</button>
                </div>
                <label className="map-plan-scale">
                  <span>Taille des repères</span>
                  <input type="range" min={MARKER_SCALE.min} max={MARKER_SCALE.max} step={0.05} value={markerScale} onChange={(event) => setMarkerScale(Number(event.target.value))} />
                </label>
                <p className="map-legend-note">Clic droit sur un élément : ses emplacements possibles sur toutes les graines (pointillés, survolez-les pour leur fréquence). <span className="map-plan-flame-inline">{FLAME}</span> : carte de chaleur.</p>
                <ul>
                  {CATEGORIES.filter((category) => category.potentialOnly || counts[category.id] || plan.summary.potential[category.id]?.length).map((category) => {
                    const canShowPotential = !category.potentialOnly && Boolean(plan.summary.potential[category.id]?.length);
                    const canHeat = (HEAT_CATEGORIES as readonly string[]).includes(category.id) && Boolean(plan.summary.potential[category.id]?.some((point) => point.f > 0));
                    return <li key={category.id} className={[hidden.has(category.id) ? "is-hidden" : "", potentialFor.has(category.id) ? "has-potential" : ""].filter(Boolean).join(" ") || undefined}>
                      <label
                        title={canShowPotential ? "Clic droit : afficher ou masquer ses emplacements possibles (toutes graines)" : undefined}
                        onContextMenu={(event) => { if (!canShowPotential) return; event.preventDefault(); togglePotential(category.id); }}
                      >
                        <input type="checkbox" checked={!hidden.has(category.id)} onChange={() => toggleCategory(category.id)} />
                        {category.shape === "ring" ? <span className="map-plan-cross" style={{ color: CATEGORY_DEFAULT_COLORS[category.id] }} aria-hidden="true">✕</span> : <span className={`map-swatch${category.shape === "diamond" ? " diamond" : ""}`} style={{ background: CATEGORY_DEFAULT_COLORS[category.id] }} />}
                        <span className="map-legend-label">{category.label}{potentialFor.has(category.id) ? <small className="map-plan-potential-tag">possibles</small> : null}</span>
                        <span className="map-legend-count" title={category.potentialOnly ? "Emplacements possibles sur l'ensemble des graines" : "Dans cette graine / emplacements possibles sur l'ensemble des graines"}>
                          {category.potentialOnly ? plan.summary.potential[category.id]?.length ?? 0 : `${counts[category.id] ?? 0}${plan.summary.potential[category.id] ? ` / ${plan.summary.potential[category.id]!.length}` : ""}`}
                        </span>
                      </label>
                      {canHeat
                        ? <button type="button" className="map-legend-heat" aria-pressed={heat === category.id} aria-label={`Carte de chaleur : ${category.label}`} title={`Carte de chaleur : ${category.label}`} onClick={() => setHeat(heat === category.id ? "" : category.id)}>{FLAME}</button>
                        : <span className="map-legend-heat-spacer" aria-hidden="true" />}
                    </li>;
                  })}
                </ul>
                {added ? <p className="map-plan-note">{`La génération reproduite a placé ${seed!.g} générateurs : ${added} ajouté${added > 1 ? "s" : ""} par l'outil (contour pointillé), aux emplacements libres les plus éloignés des autres.`}</p> : null}
                {issues.map((issue) => <p key={issue} className="map-warning" role="note">{PLAYABILITY_RULES[issue] ?? issue}</p>)}
              </section>
              {heat && heat !== NO_HOOK ? <section className="map-legend-section">
                <strong className="map-plan-heading">Carte de chaleur · {CATEGORY_BY_ID.get(heat)?.label ?? heat}</strong>
                <div className="map-plan-heat-scale" style={{ background: gradient(HEAT_STOPS) }} aria-hidden="true" />
                <div className="map-plan-heat-labels"><span>Rarement</span><span>Le plus souvent</span></div>
                {heatImage ? <p className="map-legend-note">Où se trouve le plus souvent {heatLabel(heat)} sur les {plan.summary.seeds} graines : plus la zone est rouge, plus elle en reçoit souvent ; sans couleur, presque jamais. Chaque emplacement possible affiche la part des graines où il est occupé (le plus fréquent : {formatShare(heatImage.best)} ; {heatImage.count} emplacements utilisés sur {heatImage.total}).</p> : null}
              </section> : null}
              <section className="map-legend-section">
                <strong className="map-plan-heading">Où tomber</strong>
                <label className="map-switch"><input type="checkbox" checked={heat === NO_HOOK} onChange={(event) => setHeat(event.target.checked ? NO_HOOK : "")} /> Meilleurs endroits où tomber (loin des crochets)</label>
                {heat === NO_HOOK ? <>
                  <div className="map-plan-heat-scale" style={{ background: gradient(SAFE_STOPS) }} aria-hidden="true" />
                  <div className="map-plan-heat-labels"><span>Crochet proche</span><span>Crochet le plus loin</span></div>
                  {heatImage ? <p className="map-legend-note">Distance moyenne jusqu'au crochet le plus proche, à vol d'oiseau, sur {heatImage.count} graines : plus la zone est verte, plus le tueur doit vous porter loin (jusqu'à {Math.round(heatImage.best)} m en moyenne ici). Il vous porte à {formatNumber(gameConstant("killer.carry_speed"))} m/s et vous vous libérez après {gameConstant("hook.wiggle_time")} s de lutte, soit environ {Math.round(gameConstant("killer.carry_speed") * gameConstant("hook.wiggle_time"))} m de transport : tomber loin des crochets vous laisse le plus de chances de vous dégager. Les murs rallongent encore le trajet réel.</p> : <p className="map-legend-note">Calcul des distances aux crochets… {Math.round(hookProgress * 100)} %</p>}
                </> : null}
              </section>
              {plan.summary.potential.hatch?.length ? <section className="map-legend-section">
                <strong className="map-plan-heading">Trouver la trappe</strong>
                <label className="map-switch"><input type="checkbox" checked={route} onChange={(event) => setRoute(event.target.checked)} /> Parcours de recherche conseillé</label>
                {route ? <>
                  <div className="map-plan-sizes" role="group" aria-label="Distance de repérage de la trappe">
                    <span title="Distance à laquelle vous voyez ou entendez la trappe (valeur non officielle, à adapter)">Repérée à</span>
                    <div className="map-segmented">
                      {ROUTE_RADII.map((radius) => <button key={radius} type="button" aria-pressed={routeRadius === radius} onClick={() => setRouteRadius(radius)}>{radius} m</button>)}
                    </div>
                  </div>
                  {routeStops.length ? <p className="map-legend-note">Partez du point 1 (ou du point du parcours le plus proche de vous) et suivez les numéros : les zones où la trappe apparaît le plus souvent sont visitées en premier, avant que le tueur ne s'y rende. Le pourcentage de chaque étape est la probabilité d'avoir trouvé la trappe en y arrivant (trappe repérée à moins de {routeRadius} m, positions pondérées sur {plan.summary.seeds} graines). {routeStops.length} étapes, {Math.round(routeMetres)} m de marche sur cette graine, soit environ {Math.round(routeMetres / gameConstant("survivor.run_speed"))} s en courant.</p> : <p className="map-legend-note">Pas de position de trappe connue sur cette map.</p>}
                  <p className="map-legend-note">L'ordre des étapes vaut pour toutes les graines ; le tracé entre deux étapes contourne les murs de la graine affichée. Distance de repérage non officielle : réglez-la selon ce que vous entendez en partie.</p>
                </> : null}
              </section> : null}
              <section className="map-legend-section">
                <strong className="map-plan-heading">Terrain</strong>
                {gameColors ? null : <ul className="map-plan-terrain">
                  <li><span className="map-plan-chip ground" /> Sol (plus clair = plus haut)</li>
                  {OBSTACLE_CLASSES.map((item) => <li key={item.id}><span className="map-plan-chip" style={{ background: `rgb(${item.color.join(",")})` }} /> {item.label}</li>)}
                  <li><span className="map-plan-chip" style={{ background: `rgb(${TREE_COLOR.join(",")})` }} /> Arbre</li>
                  <li><span className="map-plan-chip foliage" /> Feuillage (bloque la vue, pas le passage)</li>
                  <li><span className="map-plan-chip upper" /> Étage au-dessus</li>
                </ul>}
                {loaded?.atlas.colors ? <label className="map-switch"><input type="checkbox" checked={style.colors} onChange={(event) => setStyle({ ...style, colors: event.target.checked })} /> Couleurs de la map</label> : null}
                <label className="map-switch"><input type="checkbox" checked={style.relief} onChange={(event) => setStyle({ ...style, relief: event.target.checked })} /> Relief ombré</label>
                {gameColors ? null : <label className="map-switch"><input type="checkbox" checked={style.foliage} onChange={(event) => setStyle({ ...style, foliage: event.target.checked })} /> Feuillage</label>}
                <label className="map-switch"><input type="checkbox" checked={style.upperFloors} onChange={(event) => setStyle({ ...style, upperFloors: event.target.checked })} /> Étages supérieurs</label>
              </section>
            </>}
          </aside>
          <button type="button" className="map-legend-tab" aria-expanded={legendOpen} aria-label={legendOpen ? "Masquer la légende" : "Afficher la légende"} title={legendOpen ? "Masquer la légende" : "Afficher la légende"} onClick={() => setLegendOpen(!legendOpen)}>{legendOpen ? "‹" : "›"}</button>
        </div>
      </div>
    </div>
  </main>;
}

/** CSS gradient of a heat colour ramp (faint stops kept visible). */
function gradient(stops: ReadonlyArray<readonly [number, number, number, number, number]>): string {
  return `linear-gradient(90deg, ${stops.map(([t, r, g, b, a]) => `rgba(${r},${g},${b},${Math.max(0.15, a / 255)}) ${t * 100}%`).join(", ")})`;
}

function formatNumber(value: number): string {
  return value.toLocaleString("fr-FR", { maximumFractionDigits: 2 });
}

/** "un générateur", "la trappe"… for the heat map's note. */
function heatLabel(category: string): string {
  const labels: Record<string, string> = { generator: "un générateur", hatch: "la trappe", chest: "un coffre", totem: "un totem", exitGate: "une porte de sortie", hook: "un crochet", pallet: "une palette" };
  return labels[category] ?? category;
}

function fitImage(plan: NonNullable<LoadedPlan["plan"]>, width: number, height: number, rotation: Rotation): PlanView {
  return fitView((plan.bounds.maxX - plan.bounds.minX) / plan.resolution, (plan.bounds.maxY - plan.bounds.minY) / plan.resolution, { width, height }, 24, rotation);
}
