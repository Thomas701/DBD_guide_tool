/**
 * Geometric line of sight over solid columns (same grid as the navigation).
 *
 * Two occluder fields come from the game's collision data:
 * - opaque: components whose collision blocks the "Visibility" trace channel (walls, rocks, structures…);
 * - soft: components that only overlap it (foliage profile BlockAllDynamicFoliage): they hide characters to the
 *   eye but do not stop a trace. They are reported separately (centimetres of foliage crossed), never as walls.
 * This is geometric visibility only: lighting, fog, aura reading and visual effects are not modelled.
 */
import { Heightfield, type GridSpec } from "./heightfield.js";

export interface SpanField {
  spec: GridSpec;
  columnStart: Uint32Array;
  zMin: Int16Array;
  zMax: Int16Array;
}

/** Packs every solid span of a heightfield (flags ignored). */
export function spanField(field: Heightfield): SpanField {
  const { width, height } = field.spec;
  const columns = width * height;
  const columnStart = new Uint32Array(columns + 1);
  const zMin: number[] = [];
  const zMax: number[] = [];
  for (let column = 0; column < columns; column += 1) {
    columnStart[column] = zMin.length;
    for (let span = field.heads[column]!; span !== -1; span = field.next[span]!) {
      zMin.push(Math.max(-32768, Math.floor(field.smin[span]!)));
      zMax.push(Math.min(32767, Math.ceil(field.smax[span]!)));
    }
  }
  columnStart[columns] = zMin.length;
  return { spec: field.spec, columnStart, zMin: Int16Array.from(zMin), zMax: Int16Array.from(zMax) };
}

const MAGIC = "DBDVIS01";
const pad4 = (value: number) => (value + 3) & ~3;

export function encodeSpanFields(fields: readonly { name: string; field: SpanField }[]): Uint8Array {
  const encoder = new TextEncoder();
  const names = fields.map((entry) => encoder.encode(entry.name));
  let size = 12;
  fields.forEach((entry, index) => {
    const columns = entry.field.spec.width * entry.field.spec.height;
    size += 4 + pad4(names[index]!.length) + 24 + pad4(columns) + pad4(entry.field.zMin.length * 2) * 2;
  });
  const bytes = new Uint8Array(size);
  const view = new DataView(bytes.buffer);
  let offset = 0;
  for (let index = 0; index < MAGIC.length; index += 1) bytes[offset++] = MAGIC.charCodeAt(index);
  view.setUint32(offset, fields.length, true); offset += 4;
  fields.forEach((entry, index) => {
    const { spec, columnStart, zMin, zMax } = entry.field;
    const name = names[index]!;
    view.setUint32(offset, name.length, true); offset += 4;
    bytes.set(name, offset); offset += pad4(name.length);
    view.setFloat32(offset, spec.originX, true); offset += 4;
    view.setFloat32(offset, spec.originY, true); offset += 4;
    view.setFloat32(offset, spec.cellSize, true); offset += 4;
    view.setUint32(offset, spec.width, true); offset += 4;
    view.setUint32(offset, spec.height, true); offset += 4;
    view.setUint32(offset, zMin.length, true); offset += 4;
    const columns = spec.width * spec.height;
    for (let c = 0; c < columns; c += 1) bytes[offset + c] = Math.min(255, columnStart[c + 1]! - columnStart[c]!);
    offset += pad4(columns);
    for (let index2 = 0; index2 < zMin.length; index2 += 1) view.setInt16(offset + index2 * 2, zMin[index2]!, true);
    offset += pad4(zMin.length * 2);
    for (let index2 = 0; index2 < zMax.length; index2 += 1) view.setInt16(offset + index2 * 2, zMax[index2]!, true);
    offset += pad4(zMax.length * 2);
  });
  return bytes;
}

export function decodeSpanFields(bytes: Uint8Array): Map<string, SpanField> {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (String.fromCharCode(...bytes.subarray(0, 8)) !== MAGIC) throw new Error("Fichier de visibilité invalide.");
  let offset = 8;
  const count = view.getUint32(offset, true); offset += 4;
  const decoder = new TextDecoder();
  const result = new Map<string, SpanField>();
  for (let index = 0; index < count; index += 1) {
    const length = view.getUint32(offset, true); offset += 4;
    const name = decoder.decode(bytes.subarray(offset, offset + length)); offset += pad4(length);
    const originX = view.getFloat32(offset, true); offset += 4;
    const originY = view.getFloat32(offset, true); offset += 4;
    const cellSize = view.getFloat32(offset, true); offset += 4;
    const width = view.getUint32(offset, true); offset += 4;
    const height = view.getUint32(offset, true); offset += 4;
    const spans = view.getUint32(offset, true); offset += 4;
    const columns = width * height;
    const columnStart = new Uint32Array(columns + 1);
    for (let c = 0; c < columns; c += 1) columnStart[c + 1] = columnStart[c]! + bytes[offset + c]!;
    offset += pad4(columns);
    const zMin = new Int16Array(spans);
    for (let span = 0; span < spans; span += 1) zMin[span] = view.getInt16(offset + span * 2, true);
    offset += pad4(spans * 2);
    const zMax = new Int16Array(spans);
    for (let span = 0; span < spans; span += 1) zMax[span] = view.getInt16(offset + span * 2, true);
    offset += pad4(spans * 2);
    result.set(name, { spec: { originX, originY, cellSize, width, height }, columnStart, zMin, zMax });
  }
  return result;
}

export interface SightResult {
  visible: boolean;
  /** First opaque hit (scene frame, cm) when blocked. */
  hit: [number, number, number] | null;
  /**
   * Horizontal centimetres of the ray passing through foliage (soft occluders). Volumes are stored by their
   * surface, so contacts closer than FOLIAGE_GAP are grouped and each group counts from its first to its last contact.
   */
  foliage: number;
}

/**
 * Walks the columns crossed by the segment a→b (Amanatides–Woo) and tests, in each column, the height interval
 * of the segment against the solid spans. `tolerance` ignores grazing contacts (cm).
 */
export const FOLIAGE_GAP = 300;

export function lineOfSight(opaque: SpanField, a: readonly number[], b: readonly number[], soft: SpanField | null = null, tolerance = 2): SightResult {
  const { originX, originY, cellSize, width, height } = opaque.spec;
  const dx = b[0]! - a[0]!, dy = b[1]! - a[1]!, dz = b[2]! - a[2]!;
  let cx = Math.floor((a[0]! - originX) / cellSize);
  let cy = Math.floor((a[1]! - originY) / cellSize);
  const ex = Math.floor((b[0]! - originX) / cellSize);
  const ey = Math.floor((b[1]! - originY) / cellSize);
  const stepX = Math.sign(dx), stepY = Math.sign(dy);
  let tMaxX = dx !== 0 ? ((cx + (stepX > 0 ? 1 : 0)) * cellSize + originX - a[0]!) / dx : Infinity;
  let tMaxY = dy !== 0 ? ((cy + (stepY > 0 ? 1 : 0)) * cellSize + originY - a[1]!) / dy : Infinity;
  const tDeltaX = dx !== 0 ? cellSize / Math.abs(dx) : Infinity;
  const tDeltaY = dy !== 0 ? cellSize / Math.abs(dy) : Infinity;
  const horizontal = Math.hypot(dx, dy);
  let t0 = 0;
  let foliage = 0;
  let groupStart = -1;
  let groupEnd = -1;
  const closeGroup = () => { if (groupStart >= 0) foliage += (groupEnd - groupStart) * horizontal; groupStart = -1; };
  for (let guard = 0; guard < 100000; guard += 1) {
    const t1 = Math.min(1, tMaxX, tMaxY);
    if (cx >= 0 && cy >= 0 && cx < width && cy < height) {
      const za = a[2]! + dz * t0;
      const zb = a[2]! + dz * t1;
      const low = Math.min(za, zb) + tolerance;
      const high = Math.max(za, zb) - tolerance;
      const column = cy * width + cx;
      for (let span = opaque.columnStart[column]!; span < opaque.columnStart[column + 1]!; span += 1) {
        if (opaque.zMax[span]! >= low && opaque.zMin[span]! <= high) {
          const t = Math.max(t0, Math.min(t1, dz !== 0 ? (opaque.zMax[span]! - a[2]!) / dz : t0));
          closeGroup();
          return { visible: false, hit: [a[0]! + dx * t, a[1]! + dy * t, a[2]! + dz * t], foliage };
        }
      }
      if (soft) {
        for (let span = soft.columnStart[column]!; span < soft.columnStart[column + 1]!; span += 1) {
          if (soft.zMax[span]! >= low && soft.zMin[span]! <= high) {
            if (groupStart >= 0 && (t0 - groupEnd) * horizontal > FOLIAGE_GAP) closeGroup();
            if (groupStart < 0) groupStart = t0;
            groupEnd = t1;
            break;
          }
        }
      }
    }
    if (t1 >= 1 || (cx === ex && cy === ey)) break;
    t0 = t1;
    if (tMaxX < tMaxY) { cx += stepX; tMaxX += tDeltaX; } else { cy += stepY; tMaxY += tDeltaY; }
  }
  closeGroup();
  return { visible: true, hit: null, foliage };
}
