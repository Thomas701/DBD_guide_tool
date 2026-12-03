/**
 * Collision shapes of the game → triangles in the scene frame.
 *
 * Input transforms are Unreal matrices (row-major, row vectors: p' = p · M, centimetres, X forward, Y right,
 * Z up). The scene frame of the map viewer is the USD export frame: (x, −y, z) in centimetres, Z up. All
 * navigation data uses that scene frame so it lines up with `scene.json` positions.
 */

export type Matrix = readonly number[];

/** p · M for an Unreal row-major matrix. */
export function transformPoint(matrix: Matrix, x: number, y: number, z: number): [number, number, number] {
  return [
    x * matrix[0]! + y * matrix[4]! + z * matrix[8]! + matrix[12]!,
    x * matrix[1]! + y * matrix[5]! + z * matrix[9]! + matrix[13]!,
    x * matrix[2]! + y * matrix[6]! + z * matrix[10]! + matrix[14]!,
  ];
}

/** A · B (apply A, then B) for Unreal row-major matrices. */
export function multiply(a: Matrix, b: Matrix): number[] {
  const out = new Array<number>(16).fill(0);
  for (let row = 0; row < 4; row += 1) {
    for (let column = 0; column < 4; column += 1) {
      let sum = 0;
      for (let k = 0; k < 4; k += 1) sum += a[row * 4 + k]! * b[k * 4 + column]!;
      out[row * 4 + column] = sum;
    }
  }
  return out;
}

export const IDENTITY: Matrix = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];

/** Unreal frame → scene frame (Y mirrored). */
export function toScene(point: readonly [number, number, number]): [number, number, number] {
  return [point[0], -point[1], point[2]];
}

/** Growable list of triangles (9 floats each) with one flag byte per triangle. */
export class TriangleSoup {
  vertices = new Float32Array(9 * 1024);
  flags = new Uint8Array(1024);
  count = 0;

  push(a: readonly number[], b: readonly number[], c: readonly number[], flag: number): void {
    if (this.count === this.flags.length) {
      const vertices = new Float32Array(this.vertices.length * 2);
      vertices.set(this.vertices);
      this.vertices = vertices;
      const flags = new Uint8Array(this.flags.length * 2);
      flags.set(this.flags);
      this.flags = flags;
    }
    const offset = this.count * 9;
    this.vertices[offset] = a[0]!; this.vertices[offset + 1] = a[1]!; this.vertices[offset + 2] = a[2]!;
    this.vertices[offset + 3] = b[0]!; this.vertices[offset + 4] = b[1]!; this.vertices[offset + 5] = b[2]!;
    this.vertices[offset + 6] = c[0]!; this.vertices[offset + 7] = c[1]!; this.vertices[offset + 8] = c[2]!;
    this.flags[this.count] = flag;
    this.count += 1;
  }
}

/** Adds an indexed local mesh transformed by `matrix` (Unreal frame) to the soup, in the scene frame. */
export function addMesh(soup: TriangleSoup, positions: ArrayLike<number>, indices: ArrayLike<number>, matrix: Matrix, flag: number): void {
  const transformed = new Float64Array(positions.length);
  for (let index = 0; index < positions.length; index += 3) {
    const point = toScene(transformPoint(matrix, positions[index]!, positions[index + 1]!, positions[index + 2]!));
    transformed[index] = point[0]; transformed[index + 1] = point[1]; transformed[index + 2] = point[2];
  }
  const vertex = (index: number) => [transformed[index * 3]!, transformed[index * 3 + 1]!, transformed[index * 3 + 2]!];
  for (let index = 0; index + 2 < indices.length; index += 3) soup.push(vertex(indices[index]!), vertex(indices[index + 1]!), vertex(indices[index + 2]!), flag);
}

const BOX_INDICES = [
  0, 2, 1, 1, 2, 3, // -z
  4, 5, 6, 5, 7, 6, // +z
  0, 1, 4, 1, 5, 4, // -y
  2, 6, 3, 3, 6, 7, // +y
  0, 4, 2, 2, 4, 6, // -x
  1, 3, 5, 3, 7, 5, // +x
];

/** Axis-aligned box of half extents (hx, hy, hz) centred on the origin. */
export function boxMesh(hx: number, hy: number, hz: number): { positions: number[]; indices: number[] } {
  const positions: number[] = [];
  for (let corner = 0; corner < 8; corner += 1) positions.push(corner & 1 ? hx : -hx, corner & 2 ? hy : -hy, corner & 4 ? hz : -hz);
  return { positions, indices: BOX_INDICES };
}

/**
 * Capsule along Z: hemispheres of `radius` centred at ±halfSegment (a sphere when halfSegment = 0).
 * Low resolution (12 sides) is enough for a 20 cm navigation grid.
 */
export function capsuleMesh(radius: number, halfSegment: number, sides = 12, rings = 3): { positions: number[]; indices: number[] } {
  const positions: number[] = [];
  const indices: number[] = [];
  const rows: number[][] = [];
  // From the bottom pole to the top pole.
  const latitudes: [number, number][] = [];
  for (let ring = rings; ring >= 1; ring -= 1) latitudes.push([-Math.PI / 2 * ring / rings, -halfSegment]);
  latitudes.push([0, -halfSegment]);
  latitudes.push([0, halfSegment]);
  for (let ring = 1; ring <= rings; ring += 1) latitudes.push([Math.PI / 2 * ring / rings, halfSegment]);
  for (const [latitude, offset] of latitudes) {
    const row: number[] = [];
    const ringRadius = Math.cos(latitude) * radius;
    const z = Math.sin(latitude) * radius + offset;
    const count = ringRadius < 1e-6 ? 1 : sides;
    for (let side = 0; side < count; side += 1) {
      const angle = side / sides * Math.PI * 2;
      row.push(positions.length / 3);
      positions.push(Math.cos(angle) * ringRadius, Math.sin(angle) * ringRadius, z);
    }
    rows.push(row);
  }
  for (let ring = 0; ring + 1 < rows.length; ring += 1) {
    const lower = rows[ring]!;
    const upper = rows[ring + 1]!;
    for (let side = 0; side < sides; side += 1) {
      const a = lower[side % lower.length]!;
      const b = lower[(side + 1) % lower.length]!;
      const c = upper[side % upper.length]!;
      const d = upper[(side + 1) % upper.length]!;
      if (a !== b) indices.push(a, b, d);
      if (c !== d) indices.push(a, d, c);
      else if (a === b) continue;
    }
  }
  return { positions, indices };
}

/** Translation-only Unreal matrix. */
export function translation(x: number, y: number, z: number): number[] {
  return [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, x, y, z, 1];
}
