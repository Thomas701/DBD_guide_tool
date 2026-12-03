/**
 * Binary navigation file (nav.bin), shared by the pipeline (writer) and the browser worker (reader).
 *
 *   "DBDNAV01" · u32 version · u32 layer count · per layer:
 *     u32 role-name length · role name (UTF-8, padded to 4) ·
 *     f32 originX · f32 originY · f32 cellSize · u32 width · u32 height · u32 nodeCount ·
 *     u8[width·height] nodes per column (padded to 4) · i16[nodeCount] floor (cm) · i16[nodeCount] ceiling (cm, 32767 = open)
 *
 * Little-endian. Heights are rounded to the centimetre (the grid is 20 cm wide).
 */
import { OPEN_SKY, type OpenSpans } from "./heightfield.js";

export const NAV_FORMAT_VERSION = 1;
const MAGIC = "DBDNAV01";

export interface NavLayerData {
  role: string;
  spans: OpenSpans;
}

const pad4 = (value: number) => (value + 3) & ~3;

export function encodeNavLayers(layers: readonly NavLayerData[]): Uint8Array {
  const encoder = new TextEncoder();
  const names = layers.map((layer) => encoder.encode(layer.role));
  let size = 8 + 8;
  layers.forEach((layer, index) => {
    const columns = layer.spans.spec.width * layer.spans.spec.height;
    size += 4 + pad4(names[index]!.length) + 24 + pad4(columns) + pad4(layer.spans.floor.length * 2) * 2;
  });
  const bytes = new Uint8Array(size);
  const view = new DataView(bytes.buffer);
  let offset = 0;
  for (let index = 0; index < MAGIC.length; index += 1) bytes[offset++] = MAGIC.charCodeAt(index);
  view.setUint32(offset, NAV_FORMAT_VERSION, true); offset += 4;
  view.setUint32(offset, layers.length, true); offset += 4;
  layers.forEach((layer, index) => {
    const { spec, columnStart, floor, ceiling } = layer.spans;
    const name = names[index]!;
    view.setUint32(offset, name.length, true); offset += 4;
    bytes.set(name, offset); offset += pad4(name.length);
    view.setFloat32(offset, spec.originX, true); offset += 4;
    view.setFloat32(offset, spec.originY, true); offset += 4;
    view.setFloat32(offset, spec.cellSize, true); offset += 4;
    view.setUint32(offset, spec.width, true); offset += 4;
    view.setUint32(offset, spec.height, true); offset += 4;
    view.setUint32(offset, floor.length, true); offset += 4;
    const columns = spec.width * spec.height;
    for (let c = 0; c < columns; c += 1) {
      const count = columnStart[c + 1]! - columnStart[c]!;
      if (count > 255) throw new Error(`Trop de niveaux dans une colonne (${count}).`);
      bytes[offset + c] = count;
    }
    offset += pad4(columns);
    for (let node = 0; node < floor.length; node += 1) view.setInt16(offset + node * 2, Math.round(floor[node]!), true);
    offset += pad4(floor.length * 2);
    for (let node = 0; node < ceiling.length; node += 1) view.setInt16(offset + node * 2, Math.min(OPEN_SKY, Math.round(ceiling[node]!)), true);
    offset += pad4(ceiling.length * 2);
  });
  return bytes;
}

export function decodeNavLayers(bytes: Uint8Array): NavLayerData[] {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let offset = 0;
  const magic = String.fromCharCode(...bytes.subarray(0, 8));
  if (magic !== MAGIC) throw new Error("Fichier de navigation invalide.");
  offset = 8;
  const version = view.getUint32(offset, true); offset += 4;
  if (version !== NAV_FORMAT_VERSION) throw new Error(`Version de navigation non prise en charge : ${version}.`);
  const count = view.getUint32(offset, true); offset += 4;
  const decoder = new TextDecoder();
  const layers: NavLayerData[] = [];
  for (let layer = 0; layer < count; layer += 1) {
    const length = view.getUint32(offset, true); offset += 4;
    const role = decoder.decode(bytes.subarray(offset, offset + length)); offset += pad4(length);
    const originX = view.getFloat32(offset, true); offset += 4;
    const originY = view.getFloat32(offset, true); offset += 4;
    const cellSize = view.getFloat32(offset, true); offset += 4;
    const width = view.getUint32(offset, true); offset += 4;
    const height = view.getUint32(offset, true); offset += 4;
    const nodeCount = view.getUint32(offset, true); offset += 4;
    const columns = width * height;
    const columnStart = new Uint32Array(columns + 1);
    for (let c = 0; c < columns; c += 1) columnStart[c + 1] = columnStart[c]! + bytes[offset + c]!;
    offset += pad4(columns);
    const floor = new Float32Array(nodeCount);
    for (let node = 0; node < nodeCount; node += 1) floor[node] = view.getInt16(offset + node * 2, true);
    offset += pad4(nodeCount * 2);
    const ceiling = new Float32Array(nodeCount);
    for (let node = 0; node < nodeCount; node += 1) ceiling[node] = view.getInt16(offset + node * 2, true);
    offset += pad4(nodeCount * 2);
    layers.push({ role, spans: { spec: { originX, originY, cellSize, width, height }, columnStart, floor, ceiling } });
  }
  return layers;
}
