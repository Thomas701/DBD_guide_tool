/**
 * View geometry of the 2D plan viewer (pure functions): plan frame (cm) ↔ plan image pixels ↔ screen pixels,
 * zoom around a point, scale bar and picking.
 *
 * Plan image pixel (u, v) = ((x − minX) / r, (maxY − y) / r); screen = (u · scale + x0, v · scale + y0).
 */

export interface PlanView {
  /** Screen pixels per plan image pixel. */
  scale: number;
  x0: number;
  y0: number;
}

export interface PlanFrame {
  resolution: number;
  bounds: { minX: number; maxX: number; minY: number; maxY: number };
}

export const MIN_SCALE = 0.15;
export const MAX_SCALE = 16;

export function clampScale(scale: number): number {
  return Math.max(MIN_SCALE, Math.min(MAX_SCALE, scale));
}

/** Plan frame (cm) → plan image pixel. */
export function toImage(frame: PlanFrame, x: number, y: number): [number, number] {
  return [(x - frame.bounds.minX) / frame.resolution, (frame.bounds.maxY - y) / frame.resolution];
}

/** Plan frame (cm) → screen pixel. */
export function toScreen(frame: PlanFrame, view: PlanView, x: number, y: number): [number, number] {
  const [u, v] = toImage(frame, x, y);
  return [u * view.scale + view.x0, v * view.scale + view.y0];
}

/** Screen pixel → plan frame (cm). */
export function toPlan(frame: PlanFrame, view: PlanView, sx: number, sy: number): [number, number] {
  const u = (sx - view.x0) / view.scale;
  const v = (sy - view.y0) / view.scale;
  return [frame.bounds.minX + u * frame.resolution, frame.bounds.maxY - v * frame.resolution];
}

/** View showing a whole image of `width` × `height` pixels centred in a viewport, with a margin (screen px). */
export function fitView(width: number, height: number, viewport: { width: number; height: number }, margin = 16): PlanView {
  const scale = clampScale(Math.min((viewport.width - 2 * margin) / width, (viewport.height - 2 * margin) / height));
  return { scale, x0: (viewport.width - width * scale) / 2, y0: (viewport.height - height * scale) / 2 };
}

/** Zoom by `factor` keeping the screen point (sx, sy) fixed. */
export function zoomAt(view: PlanView, factor: number, sx: number, sy: number): PlanView {
  const scale = clampScale(view.scale * factor);
  const ratio = scale / view.scale;
  return { scale, x0: sx - (sx - view.x0) * ratio, y0: sy - (sy - view.y0) * ratio };
}

/** Length of a round scale bar (metres) close to `targetPixels` on screen, and its length in pixels. */
export function scaleBar(frame: PlanFrame, view: PlanView, targetPixels = 120): { metres: number; pixels: number } {
  const pixelsPerMetre = (100 / frame.resolution) * view.scale;
  const steps = [1, 2, 5, 10, 20, 25, 50, 100, 200, 500];
  const wanted = targetPixels / pixelsPerMetre;
  const metres = steps.reduce((best, step) => (Math.abs(step - wanted) < Math.abs(best - wanted) ? step : best), steps[0]!);
  return { metres, pixels: metres * pixelsPerMetre };
}

/** Index of the item closest to a screen point within `radius` screen pixels (−1: none). */
export function pick(frame: PlanFrame, view: PlanView, positions: ReadonlyArray<readonly [number, number, ...number[]]>, sx: number, sy: number, radius = 10): number {
  let best = -1;
  let bestDistance = radius * radius;
  positions.forEach((position, index) => {
    const [px, py] = toScreen(frame, view, position[0], position[1]);
    const distance = (px - sx) ** 2 + (py - sy) ** 2;
    if (distance <= bestDistance) { bestDistance = distance; best = index; }
  });
  return best;
}

/** Flat distance (metres) between two plan points (cm). */
export function distanceMetres(a: readonly number[], b: readonly number[]): number {
  return Math.hypot(a[0]! - b[0]!, a[1]! - b[1]!) / 100;
}
