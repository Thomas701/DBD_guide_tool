/**
 * View geometry of the 2D plan viewer (pure functions): plan frame (cm) ↔ plan image pixels ↔ screen pixels,
 * zoom around a point, scale bar and picking.
 *
 * Plan image pixel (u, v) = ((x − minX) / r, (maxY − y) / r), turned by the view's quarter turns (clockwise) into
 * (u′, v′); screen = (u′ · scale + x0, v′ · scale + y0).
 */

export interface PlanView {
  /** Screen pixels per plan image pixel. */
  scale: number;
  x0: number;
  y0: number;
  /** Clockwise quarter turns of the plan on screen (0: north up as exported). */
  rotation?: Rotation;
}

export type Rotation = 0 | 1 | 2 | 3;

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

/** Size of the plan image (pixels), before rotation. */
export function imageSize(frame: PlanFrame): { width: number; height: number } {
  return { width: (frame.bounds.maxX - frame.bounds.minX) / frame.resolution, height: (frame.bounds.maxY - frame.bounds.minY) / frame.resolution };
}

/**
 * Affine transform (canvas order a, b, c, d, e, f) from plan image pixels to rotated image pixels: an image of
 * W × H turned clockwise by `rotation` quarter turns, its top-left corner kept at the origin.
 */
export function rotationTransform(frame: PlanFrame, rotation: Rotation = 0): [number, number, number, number, number, number] {
  const { width, height } = imageSize(frame);
  switch (rotation) {
    case 1: return [0, 1, -1, 0, height, 0];
    case 2: return [-1, 0, 0, -1, width, height];
    case 3: return [0, -1, 1, 0, 0, width];
    default: return [1, 0, 0, 1, 0, 0];
  }
}

/** Plan frame (cm) → screen pixel. */
export function toScreen(frame: PlanFrame, view: PlanView, x: number, y: number): [number, number] {
  const [u, v] = toImage(frame, x, y);
  const [a, b, c, d, e, f] = rotationTransform(frame, view.rotation);
  return [(a * u + c * v + e) * view.scale + view.x0, (b * u + d * v + f) * view.scale + view.y0];
}

/** Screen pixel → plan frame (cm). */
export function toPlan(frame: PlanFrame, view: PlanView, sx: number, sy: number): [number, number] {
  const ru = (sx - view.x0) / view.scale;
  const rv = (sy - view.y0) / view.scale;
  // Inverse of the rotation (its matrix is orthogonal: the inverse is the transpose).
  const [a, b, c, d, e, f] = rotationTransform(frame, view.rotation);
  const du = ru - e, dv = rv - f;
  const u = a * du + b * dv;
  const v = c * du + d * dv;
  return [frame.bounds.minX + u * frame.resolution, frame.bounds.maxY - v * frame.resolution];
}

/** Rotates the view by quarter turns (1: clockwise, −1: counter-clockwise) around the screen point (sx, sy). */
export function rotateView(frame: PlanFrame, view: PlanView, turns: number, sx: number, sy: number): PlanView {
  const [x, y] = toPlan(frame, view, sx, sy);
  const rotation = ((((view.rotation ?? 0) + turns) % 4) + 4) % 4 as Rotation;
  const turned: PlanView = { scale: view.scale, x0: 0, y0: 0, rotation };
  const [px, py] = toScreen(frame, turned, x, y);
  return { ...turned, x0: sx - px, y0: sy - py };
}

/**
 * View showing a whole image of `width` × `height` pixels centred in a viewport, with a margin (screen px). With an
 * odd number of quarter turns the image is shown on its side (its width runs vertically).
 */
export function fitView(width: number, height: number, viewport: { width: number; height: number }, margin = 16, rotation: Rotation = 0): PlanView {
  const [shownWidth, shownHeight] = rotation % 2 ? [height, width] : [width, height];
  const scale = clampScale(Math.min((viewport.width - 2 * margin) / shownWidth, (viewport.height - 2 * margin) / shownHeight));
  return { scale, x0: (viewport.width - shownWidth * scale) / 2, y0: (viewport.height - shownHeight * scale) / 2, rotation };
}

/** Zoom by `factor` keeping the screen point (sx, sy) fixed. */
export function zoomAt(view: PlanView, factor: number, sx: number, sy: number): PlanView {
  const scale = clampScale(view.scale * factor);
  const ratio = scale / view.scale;
  return { ...view, scale, x0: sx - (sx - view.x0) * ratio, y0: sy - (sy - view.y0) * ratio };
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
