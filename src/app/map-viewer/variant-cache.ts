/**
 * Downloaded and decoded variants (scene.json, geometry.glb parsed by the glTF loader, instances.bin), kept in
 * memory so that switching between the seeds of a map does not download or decode anything again. The other seeds
 * of the open map are prefetched in the background once the first one is shown. At most MAX_ENTRIES variants are
 * kept (the least recently used ones are released).
 */
import * as THREE from "three";
import { GLTFLoader } from "three/addons/loaders/GLTFLoader.js";
import { MeshoptDecoder } from "three/addons/libs/meshopt_decoder.module.js";
import type { SceneDocument } from "./scene-types.js";

export interface LoadedVariant {
  document: SceneDocument;
  /**
   * Geometry per glTF node name ("12" = asset 12, "12_lod1" its simplified level), one entry per section, with the
   * node transform applied and float attributes (copied by the engine's BatchedMesh, never uploaded themselves).
   */
  geometries: Map<string, THREE.BufferGeometry[]>;
  instances: Float32Array;
  /** Bytes downloaded for this variant. */
  bytes: number;
}

export interface VariantProgress { phase: string; loaded: number; total: number }

const MAX_ENTRIES = 2;
const entries = new Map<string, Promise<LoadedVariant>>();
/** Progress listeners of loads in flight (the first caller and any caller that joins later). */
const listeners = new Map<string, Set<(progress: VariantProgress) => void>>();

async function fetchBytes(url: string, onProgress: (loaded: number) => void): Promise<ArrayBuffer> {
  const response = await fetch(url);
  if (!response.ok) throw new Error(response.status === 404 ? `Fichier introuvable : ${url.split("/").at(-1)}` : `Téléchargement impossible (${response.status}) : ${url.split("/").at(-1)}`);
  if (!response.body) return response.arrayBuffer();
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let loaded = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    chunks.push(value);
    loaded += value.byteLength;
    onProgress(loaded);
  }
  const bytes = new Uint8Array(loaded);
  let offset = 0;
  for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.byteLength; }
  return bytes.buffer;
}

async function download(variantUrl: string): Promise<LoadedVariant> {
  const emit = (progress: VariantProgress) => { for (const listener of listeners.get(variantUrl) ?? []) listener(progress); };
  emit({ phase: "Description de la scène", loaded: 0, total: 1 });
  const sceneBytes = await fetchBytes(new URL("scene.json", variantUrl).href, () => undefined);
  const document = JSON.parse(new TextDecoder().decode(sceneBytes)) as SceneDocument;
  if (document.schemaVersion !== 1) throw new Error(`Format de scène ${document.schemaVersion} non pris en charge.`);
  const geometry = await fetchBytes(new URL(document.files.geometry, variantUrl).href, (loaded) => emit({ phase: "Géométrie", loaded, total: document.sizes.geometry }));
  const instances = await fetchBytes(new URL(document.files.instances, variantUrl).href, (loaded) => emit({ phase: "Placement des objets", loaded, total: document.sizes.instances }));
  emit({ phase: "Décompression de la géométrie", loaded: 0, total: 1 });
  MeshoptDecoder.useWorkers?.(Math.min(4, Math.max(1, (navigator.hardwareConcurrency ?? 2) - 1)));
  const gltf = await new GLTFLoader().setMeshoptDecoder(MeshoptDecoder).parseAsync(geometry, "");
  gltf.scene.updateMatrixWorld(true);
  // Baking in slices of ~8 ms: a prefetch never freezes the view.
  const geometries = new Map<string, THREE.BufferGeometry[]>();
  let sliceStart = performance.now();
  for (const node of gltf.scene.children) {
    const meshes: THREE.Mesh[] = node instanceof THREE.Mesh ? [node] : node.children.filter((child): child is THREE.Mesh => child instanceof THREE.Mesh);
    geometries.set(node.name, meshes.map((mesh) => bakeGeometry(mesh.geometry, mesh.matrixWorld)));
    if (performance.now() - sliceStart > 8) { await new Promise((resolve) => setTimeout(resolve, 0)); sliceStart = performance.now(); }
  }
  return { document, geometries, instances: new Float32Array(instances), bytes: sceneBytes.byteLength + geometry.byteLength + instances.byteLength };
}

/** Variant files (absolute URL of the variant folder, ending with "/"), downloaded once. */
export function loadVariant(variantUrl: string, onProgress?: (progress: VariantProgress) => void): Promise<LoadedVariant> {
  if (onProgress) {
    const set = listeners.get(variantUrl) ?? new Set();
    set.add(onProgress);
    listeners.set(variantUrl, set);
  }
  let entry = entries.get(variantUrl);
  if (entry) {
    // Most recently used last.
    entries.delete(variantUrl);
    entries.set(variantUrl, entry);
  } else {
    entry = download(variantUrl);
    entries.set(variantUrl, entry);
    entry.catch(() => entries.delete(variantUrl));
    while (entries.size > MAX_ENTRIES) {
      const oldest = entries.keys().next().value as string;
      entries.delete(oldest);
    }
  }
  const release = () => { if (onProgress) listeners.get(variantUrl)?.delete(onProgress); };
  entry.then(release, release);
  return entry;
}

/** Starts downloading a variant in the background (no error reported: the real load will report it). */
export function prefetchVariant(variantUrl: string): void {
  if (entries.has(variantUrl)) return;
  loadVariant(variantUrl).catch(() => undefined);
}

export function isVariantCached(variantUrl: string): boolean {
  return entries.has(variantUrl);
}

/** Drops every cached variant (e.g. when the viewer is closed). */
export function clearVariantCache(): void {
  entries.clear();
}
/** Copies a (possibly quantized) glTF primitive to float attributes with the node transform applied. */
function bakeGeometry(source: THREE.BufferGeometry, matrix: THREE.Matrix4): THREE.BufferGeometry {
  const geometry = new THREE.BufferGeometry();
  const position = source.getAttribute("position");
  const count = position.count;
  const positions = new Float32Array(count * 3);
  const vector = new THREE.Vector3();
  for (let index = 0; index < count; index += 1) {
    vector.fromBufferAttribute(position, index).applyMatrix4(matrix);
    positions[index * 3] = vector.x; positions[index * 3 + 1] = vector.y; positions[index * 3 + 2] = vector.z;
  }
  geometry.setAttribute("position", new THREE.BufferAttribute(positions, 3));
  const normal = source.getAttribute("normal");
  const normals = new Float32Array(count * 3);
  if (normal) {
    const normalMatrix = new THREE.Matrix3().getNormalMatrix(matrix);
    for (let index = 0; index < count; index += 1) {
      vector.fromBufferAttribute(normal, index).applyMatrix3(normalMatrix).normalize();
      normals[index * 3] = vector.x; normals[index * 3 + 1] = vector.y; normals[index * 3 + 2] = vector.z;
    }
  }
  geometry.setAttribute("normal", new THREE.BufferAttribute(normals, 3));
  const uv = source.getAttribute("uv");
  const uvs = new Float32Array(count * 2);
  if (uv) for (let index = 0; index < count; index += 1) { uvs[index * 2] = uv.getX(index); uvs[index * 2 + 1] = uv.getY(index); }
  geometry.setAttribute("uv", new THREE.BufferAttribute(uvs, 2));
  const index = source.getIndex();
  geometry.setIndex(new THREE.BufferAttribute(index ? Uint32Array.from(index.array as ArrayLike<number>) : Uint32Array.from({ length: count }, (_, item) => item), 1));
  if (!normal) geometry.computeVertexNormals();
  return geometry;
}

