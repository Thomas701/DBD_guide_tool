/**
 * Layered heightfield (Recast-style voxelisation) and extraction of standable surfaces.
 *
 * 1. Every blocking collision triangle is clipped against the columns of a regular XY grid; each column keeps a
 *    sorted list of solid intervals [zMin, zMax] ("spans"). Overlapping intervals are merged.
 * 2. The top of a span is standable when the triangle that provides it is flat enough AND belongs to a walkable
 *    surface (see collision-profiles.ts).
 * 3. An open span (navigation node) is the free space above a standable top, up to the next solid span; it is
 *    kept when the free height fits the capsule of the role.
 *
 * Coordinates: scene frame, centimetres (X, Y horizontal, Z up).
 */
import type { TriangleSoup } from "./collision-geometry.js";

export interface GridSpec {
  originX: number;
  originY: number;
  /** Columns along X and rows along Y. */
  width: number;
  height: number;
  cellSize: number;
}

/** Triangle flag: the surface may be stood on (walkable profile). */
export const SURFACE_WALKABLE = 1;

export class Heightfield {
  readonly heads: Int32Array;
  smin = new Float32Array(1 << 16);
  smax = new Float32Array(1 << 16);
  area = new Uint8Array(1 << 16);
  next = new Int32Array(1 << 16);
  private used = 0;
  private freeList = -1;

  constructor(readonly spec: GridSpec) {
    this.heads = new Int32Array(spec.width * spec.height).fill(-1);
  }

  get spanCount(): number {
    let count = 0;
    for (const head of this.heads) for (let span = head; span !== -1; span = this.next[span]!) count += 1;
    return count;
  }

  private allocate(): number {
    if (this.freeList !== -1) {
      const span = this.freeList;
      this.freeList = this.next[span]!;
      return span;
    }
    if (this.used === this.smin.length) {
      const grow = <T extends Float32Array | Uint8Array | Int32Array>(array: T): T => {
        const bigger = new (array.constructor as new (length: number) => T)(array.length * 2);
        bigger.set(array);
        return bigger;
      };
      this.smin = grow(this.smin); this.smax = grow(this.smax); this.area = grow(this.area); this.next = grow(this.next);
    }
    return this.used++;
  }

  /**
   * Inserts a solid interval in a column, merging with overlapping ones. The merged top keeps the walkable flag
   * of the interval that provides it; when both tops are within `mergeThreshold`, either flag suffices.
   */
  addSpan(column: number, zMin: number, zMax: number, area: number, mergeThreshold: number): void {
    let min = zMin;
    let max = zMax;
    let flag = area;
    let previous = -1;
    let current = this.heads[column]!;
    while (current !== -1) {
      if (this.smin[current]! > max) break;
      if (this.smax[current]! < min) {
        previous = current;
        current = this.next[current]!;
        continue;
      }
      const currentMax = this.smax[current]!;
      const currentArea = this.area[current]!;
      if (Math.abs(currentMax - max) <= mergeThreshold) flag = Math.max(flag, currentArea);
      else if (currentMax > max) flag = currentArea;
      min = Math.min(min, this.smin[current]!);
      max = Math.max(max, currentMax);
      const following = this.next[current]!;
      this.next[current] = this.freeList;
      this.freeList = current;
      if (previous === -1) this.heads[column] = following;
      else this.next[previous] = following;
      current = following;
    }
    const span = this.allocate();
    this.smin[span] = min;
    this.smax[span] = max;
    this.area[span] = flag;
    if (previous === -1) {
      this.next[span] = this.heads[column]!;
      this.heads[column] = span;
    } else {
      this.next[span] = this.next[previous]!;
      this.next[previous] = span;
    }
  }

  /**
   * Rasterises every triangle of the soup. `walkableSlopeCos` = cos(max floor angle); a triangle is standable
   * when it carries SURFACE_WALKABLE and |normal.z| ≥ walkableSlopeCos.
   */
  rasterize(soup: TriangleSoup, options: { walkableSlopeCos: number; mergeThreshold: number }): void {
    const vertices = soup.vertices;
    const polygon = new Float64Array(7 * 3 * 2);
    const row = new Float64Array(7 * 3 * 2);
    const rest = new Float64Array(7 * 3 * 2);
    const cell = new Float64Array(7 * 3 * 2);
    const scratch = new Float64Array(7 * 3 * 2);
    const { originX, originY, cellSize, width, height } = this.spec;
    for (let triangle = 0; triangle < soup.count; triangle += 1) {
      const offset = triangle * 9;
      const ax = vertices[offset]!, ay = vertices[offset + 1]!, az = vertices[offset + 2]!;
      const bx = vertices[offset + 3]!, by = vertices[offset + 4]!, bz = vertices[offset + 5]!;
      const cx = vertices[offset + 6]!, cy = vertices[offset + 7]!, cz = vertices[offset + 8]!;
      const minX = Math.min(ax, bx, cx), maxX = Math.max(ax, bx, cx);
      const minY = Math.min(ay, by, cy), maxY = Math.max(ay, by, cy);
      if (maxX < originX || maxY < originY || minX > originX + width * cellSize || minY > originY + height * cellSize) continue;
      const ux = bx - ax, uy = by - ay, uz = bz - az;
      const vx = cx - ax, vy = cy - ay, vz = cz - az;
      const nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
      const length = Math.hypot(nx, ny, nz);
      if (length === 0) continue;
      const area = (soup.flags[triangle]! & SURFACE_WALKABLE) && Math.abs(nz) / length >= options.walkableSlopeCos ? 1 : 0;

      polygon.set([ax, ay, az, bx, by, bz, cx, cy, cz]);
      let count = 3;
      const y0 = Math.max(0, Math.floor((minY - originY) / cellSize));
      const y1 = Math.min(height - 1, Math.floor((maxY - originY) / cellSize));
      for (let y = y0; y <= y1 && count >= 3; y += 1) {
        const [rowCount, restCount] = dividePolygon(polygon, count, row, rest, originY + (y + 1) * cellSize, 1);
        polygon.set(rest.subarray(0, restCount * 3));
        count = restCount;
        if (rowCount < 3) continue;
        let rowMinX = Infinity, rowMaxX = -Infinity;
        for (let vertex = 0; vertex < rowCount; vertex += 1) {
          rowMinX = Math.min(rowMinX, row[vertex * 3]!);
          rowMaxX = Math.max(rowMaxX, row[vertex * 3]!);
        }
        const x0 = Math.max(0, Math.floor((rowMinX - originX) / cellSize));
        const x1 = Math.min(width - 1, Math.floor((rowMaxX - originX) / cellSize));
        let remaining = rowCount;
        scratch.set(row.subarray(0, rowCount * 3));
        for (let x = x0; x <= x1 && remaining >= 3; x += 1) {
          const [cellCount, restOfRow] = dividePolygon(scratch, remaining, cell, rest, originX + (x + 1) * cellSize, 0);
          scratch.set(rest.subarray(0, restOfRow * 3));
          remaining = restOfRow;
          if (cellCount < 3) continue;
          let zMin = Infinity, zMax = -Infinity;
          for (let vertex = 0; vertex < cellCount; vertex += 1) {
            zMin = Math.min(zMin, cell[vertex * 3 + 2]!);
            zMax = Math.max(zMax, cell[vertex * 3 + 2]!);
          }
          this.addSpan(y * width + x, zMin, zMax, area, options.mergeThreshold);
        }
      }
    }
  }
}

/**
 * Splits a convex polygon by the line `coordinate = value` on `axis` (0 = X, 1 = Y): vertices below go to
 * `inside`, the others to `outside` (Recast's dividePoly). Returns both vertex counts.
 */
function dividePolygon(input: Float64Array, count: number, inside: Float64Array, outside: Float64Array, value: number, axis: number): [number, number] {
  const distance = new Float64Array(count);
  for (let index = 0; index < count; index += 1) distance[index] = value - input[index * 3 + axis]!;
  let insideCount = 0;
  let outsideCount = 0;
  for (let index = 0, previous = count - 1; index < count; previous = index, index += 1) {
    const inA = distance[previous]! >= 0;
    const inB = distance[index]! >= 0;
    if (inA !== inB) {
      const t = distance[previous]! / (distance[previous]! - distance[index]!);
      for (let k = 0; k < 3; k += 1) {
        const v = input[previous * 3 + k]! + (input[index * 3 + k]! - input[previous * 3 + k]!) * t;
        inside[insideCount * 3 + k] = v;
        outside[outsideCount * 3 + k] = v;
      }
      insideCount += 1;
      outsideCount += 1;
      if (distance[index]! > 0) {
        for (let k = 0; k < 3; k += 1) inside[insideCount * 3 + k] = input[index * 3 + k]!;
        insideCount += 1;
      } else if (distance[index]! < 0) {
        for (let k = 0; k < 3; k += 1) outside[outsideCount * 3 + k] = input[index * 3 + k]!;
        outsideCount += 1;
      }
      continue;
    }
    if (distance[index]! >= 0) {
      for (let k = 0; k < 3; k += 1) inside[insideCount * 3 + k] = input[index * 3 + k]!;
      insideCount += 1;
      if (distance[index]! !== 0) continue;
    }
    for (let k = 0; k < 3; k += 1) outside[outsideCount * 3 + k] = input[index * 3 + k]!;
    outsideCount += 1;
  }
  return [insideCount, outsideCount];
}

/** Free space above standable tops: one entry per navigation node, grouped by column. */
export interface OpenSpans {
  spec: GridSpec;
  /** columnStart[c]..columnStart[c + 1] = nodes of column c (c = row * width + column), sorted by floor. */
  columnStart: Uint32Array;
  floor: Float32Array;
  /** Bottom of the next solid span; OPEN_SKY when nothing is above. */
  ceiling: Float32Array;
}

export const OPEN_SKY = 32767;

/** Extracts the nodes whose free height is at least `minHeight` (capsule height of the role). */
export function openSpans(field: Heightfield, minHeight: number): OpenSpans {
  const { width, height } = field.spec;
  const columns = width * height;
  const columnStart = new Uint32Array(columns + 1);
  const floors: number[] = [];
  const ceilings: number[] = [];
  for (let column = 0; column < columns; column += 1) {
    columnStart[column] = floors.length;
    for (let span = field.heads[column]!; span !== -1; span = field.next[span]!) {
      if (!field.area[span]) continue;
      const next = field.next[span]!;
      const floor = field.smax[span]!;
      const ceiling = next === -1 ? OPEN_SKY : field.smin[next]!;
      if (ceiling - floor < minHeight) continue;
      floors.push(floor);
      ceilings.push(Math.min(ceiling, OPEN_SKY));
    }
  }
  columnStart[columns] = floors.length;
  return { spec: field.spec, columnStart, floor: Float32Array.from(floors), ceiling: Float32Array.from(ceilings) };
}
