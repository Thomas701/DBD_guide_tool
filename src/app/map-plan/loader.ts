/**
 * Loading and drawing of a published 2D plan (public/map-plans/<id>/, see scripts/maps/publish-plans.mjs).
 *
 * The atlas is decoded once into raw pixels; a seed is then composed and coloured in JavaScript (composeData +
 * colorizePlan, ~100 ms for a 1 280 × 1 152 plan) and kept in a small cache, so changing seed needs no download.
 */
import { colorizePlan, composeData, gridRect, PLAN_SCHEMA_VERSION, type PlanFile, type PlanSeed, type PlanStyle } from "../../services/map-plan/plan.js";
import { walkGrid, type WalkGrid } from "../../services/map-plan/search.js";

export interface LoadedPlan {
  plan: PlanFile;
  /** Data atlas, with the colour atlas (same layout) when the plan has the game's colours. */
  atlas: { data: Uint8ClampedArray; width: number; height: number; colors: Uint8ClampedArray | null };
}

export function planUrl(mapId: string, file: string, version: string): string {
  return `${import.meta.env.BASE_URL}map-plans/${encodeURIComponent(mapId)}/${file}?v=${encodeURIComponent(version)}`;
}

export async function loadPlan(mapId: string, version: string, signal?: AbortSignal): Promise<LoadedPlan> {
  const [planResponse, atlasResponse] = await Promise.all([
    fetch(planUrl(mapId, "plan.json", version), { signal: signal ?? null }),
    fetch(planUrl(mapId, "atlas.png", version), { signal: signal ?? null }),
  ]);
  if (!planResponse.ok || !atlasResponse.ok) throw new Error(`Plan introuvable (${planResponse.status}/${atlasResponse.status}).`);
  const plan = (await planResponse.json()) as PlanFile;
  if (plan.schemaVersion !== PLAN_SCHEMA_VERSION) throw new Error(`Format de plan ${plan.schemaVersion} non pris en charge.`);
  const pixels = await decode(await atlasResponse.blob());
  // Colours are optional: a plan without them (or a failed download) keeps the schematic palette.
  let colors: Uint8ClampedArray | null = null;
  if (plan.atlas.colors) {
    try {
      const response = await fetch(planUrl(mapId, plan.atlas.colors, version), { signal: signal ?? null });
      if (response.ok) {
        const decoded = await decode(await response.blob());
        if (decoded.width === pixels.width && decoded.height === pixels.height) colors = decoded.data;
      }
    } catch (error) {
      if (signal?.aborted) throw error;
    }
  }
  return { plan, atlas: { data: pixels.data, width: pixels.width, height: pixels.height, colors } };
}

/** Raw pixels of an atlas. Values are data (heights, classes) or flat colours: no colour management, no premultiplication. */
async function decode(blob: Blob): Promise<ImageData> {
  const bitmap = await createImageBitmap(blob, { premultiplyAlpha: "none", colorSpaceConversion: "none" });
  const canvas = createCanvas(bitmap.width, bitmap.height);
  const context = canvas.getContext("2d", { willReadFrequently: true }) as CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D | null;
  if (!context) throw new Error("Canvas 2D indisponible.");
  context.drawImage(bitmap, 0, 0);
  bitmap.close();
  return context.getImageData(0, 0, canvas.width, canvas.height, { colorSpace: "srgb" });
}

function createCanvas(width: number, height: number): HTMLCanvasElement | OffscreenCanvas {
  if (typeof OffscreenCanvas !== "undefined") return new OffscreenCanvas(width, height);
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  return canvas;
}

export type PlanImage = HTMLCanvasElement | OffscreenCanvas;

/** Coloured plan image of a seed. */
export function renderSeed(loaded: LoadedPlan, seed: PlanSeed, style: PlanStyle): PlanImage {
  const composed = composeData(loaded.plan, loaded.atlas, seed);
  const colored = colorizePlan(composed.data, composed.width, composed.height, { ...style, focus: gridRect(loaded.plan) }, composed.colors);
  const canvas = createCanvas(composed.width, composed.height);
  const context = canvas.getContext("2d") as CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D | null;
  if (!context) throw new Error("Canvas 2D indisponible.");
  context.putImageData(new ImageData(colored as Uint8ClampedArray<ArrayBuffer>, composed.width, composed.height), 0, 0);
  return canvas;
}

/**
 * Walkable cells of a seed (walking paths of the search route; with `requireFloor`, only cells with a floor: the
 * playable area): its layout without the colours.
 */
export function seedWalkGrid(loaded: LoadedPlan, seed: PlanSeed, requireFloor = false): WalkGrid {
  const composed = composeData(loaded.plan, { data: loaded.atlas.data, width: loaded.atlas.width }, seed);
  return walkGrid(composed.data, composed.width, composed.height, gridRect(loaded.plan), 4, requireFloor);
}

/** Last rendered seeds (a few MB each at most). */
export class SeedImageCache {
  private readonly entries = new Map<string, PlanImage>();

  constructor(private readonly capacity = 10) {}

  get(key: string): PlanImage | undefined {
    const image = this.entries.get(key);
    if (image) { this.entries.delete(key); this.entries.set(key, image); }
    return image;
  }

  set(key: string, image: PlanImage): void {
    this.entries.delete(key);
    this.entries.set(key, image);
    while (this.entries.size > this.capacity) this.entries.delete(this.entries.keys().next().value!);
  }

  clear(): void {
    this.entries.clear();
  }
}
