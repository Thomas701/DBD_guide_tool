/**
 * Three.js engine of the map viewer.
 *
 * Scene data (built by scripts/maps/build-map.mjs) is in centimetres, Z up, right-handed. A root group converts it
 * once to metres, Y up. Every material gets one BatchedMesh (multi-draw, per-instance frustum culling, per-instance
 * colour and visibility). Instances switch to their simplified geometry beyond the LOD distance, and foliage is
 * thinned and culled by distance according to the quality preset.
 */
import * as THREE from "three";
import {
  approach, nextAutoQuality, QUALITY_PROFILES, stepSpeed,
  type QualityPreset, type QualityProfile, type ViewerAction, type ViewerSettings,
} from "../../services/map-viewer-settings.js";
import { AnalysisOverlayLayer, type AnalysisOverlay } from "./analysis-overlay.js";
import type { SceneDocument, SceneLevel, SelectedItem } from "./scene-types.js";
import { loadVariant } from "./variant-cache.js";
import type { WalkInteraction, WalkState, Walker } from "../../services/map-analysis/walker.js";

/** Categories located by candidate points only (start locations), always shown when their category is visible. */
export const SPAWN_CATEGORIES = new Set(["survivorSpawn", "killerSpawn"]);

/** Display of an object according to the scenario (state chosen by the user). */
export interface ObjectStyle {
  /** Object removed (absent, destroyed): its meshes are hidden and its marker becomes a ring. */
  hidden?: boolean;
  /** Highlight colour replacing the category colour (dropped pallet, completed generator…). */
  tint?: string;
}

/** Walk mode settings on the navigation grid (see walker.ts). */
export interface WalkSetup {
  walker: Walker;
  /** cm/s; null = free speed of the camera. */
  speed: number | null;
  /** Eye height above the feet (cm). */
  eyeHeight: number;
}

/**
 * Active analysis tool: receives clicks on the map (scene point in cm, or null outside the geometry) instead of
 * the object selection, and may capture drags (moving a ruler point).
 */
export interface ToolHandler {
  onClick(point: [number, number, number] | null, event: PointerEvent): void;
  /** Return true to capture the drag that starts at this screen point. */
  onDragStart?(clientX: number, clientY: number): boolean;
  onDrag?(point: [number, number, number] | null): void;
  onDragEnd?(): void;
}

interface AuraRecord { asset: number; section: number; matrix: THREE.Matrix4; object: number }

interface MarkerEntry { kind: "object" | "potential"; ref: number; category: string; level: string | null; position: [number, number, number] }

/** Marker shapes of the point shader. */
const SHAPE_DISC = 0;
const SHAPE_RING = 1;
const SHAPE_HYPOTHETICAL = 2;
const SHAPE_DIAMOND = 3;

export type ViewMode = "3d" | "2d";
export interface LoadProgress { phase: string; loaded: number; total: number; detail?: string }
export interface FrameStats {
  fps: number; frameMs: number; drawCalls: number; triangles: number; visibleInstances: number;
  geometries: number; textures: number; quality: Exclude<QualityPreset, "auto">; downloadedBytes: number;
}
export interface LayerVisibility { foliage: boolean; props: boolean; roofs: boolean }
export interface ScaleInfo { metres: number; pixels: number }

export interface EngineCallbacks {
  onProgress: (progress: LoadProgress) => void;
  onStats: (stats: FrameStats) => void;
  onSelect: (item: SelectedItem | null) => void;
  onSpeed: (speed: number) => void;
  onPointerLock: (locked: boolean) => void;
  onCompass: (headingDegrees: number) => void;
  onScale: (scale: ScaleInfo) => void;
  onAction: (action: ViewerAction) => void;
  /** Walk mode: interaction available in front of the camera (null when none), shown as a prompt. */
  onWalkPrompt?: (prompt: { label: string; key: string } | null) => void;
  /** Walk mode: an interaction finished (pallet dropped, pallet or wall broken…). */
  onWalkInteraction?: (interaction: WalkInteraction) => void;
}

const CM = 0.01;
const EYE_HEIGHT = 1.6;
const LAYER_FOLIAGE = "foliage";
const UNTEXTURED_COLORS: Record<string, number> = { terrain: 0x6f6b60, structure: 0xa3a19c, prop: 0x8a8274, interactive: 0xc9c4bb, foliage: 0x587349 };
const HELD_ACTIONS: ViewerAction[] = ["forward", "back", "left", "right", "up", "down", "boost", "slow"];

interface Batch {
  mesh: THREE.BatchedMesh;
  textured: THREE.MeshStandardMaterial;
  plain: THREE.MeshStandardMaterial;
  materialIndex: number;
  layer: string;
  geometryIds: Map<string, number>;
}

/** One rendered instance (one section of one placed asset). */
interface Tracked {
  batch: Batch;
  id: number;
  lod0: number;
  lod1: number;
  center: THREE.Vector3;
  radius: number;
  object: number;
  layer: string;
  keep: number;
  visible: boolean;
  lod: 0 | 1;
  /** Hidden by the scenario (object absent or destroyed). */
  removed: boolean;
}

/** Converts a position in scene units (cm, Z up) to viewer units (m, Y up). */
export function toViewer([x, y, z]: readonly number[]): THREE.Vector3 {
  return new THREE.Vector3((x ?? 0) * CM, (z ?? 0) * CM, -(y ?? 0) * CM);
}

export class MapEngine {
  readonly renderer: THREE.WebGLRenderer;
  readonly scene = new THREE.Scene();
  readonly root = new THREE.Group();
  readonly perspective: THREE.PerspectiveCamera;
  readonly orthographic = new THREE.OrthographicCamera(-50, 50, 50, -50, 0.1, 2000);
  private document: SceneDocument | null = null;
  private baseUrl = "";
  private batches: Batch[] = [];
  private tracked: Tracked[] = [];
  private byBatchInstance = new Map<THREE.BatchedMesh, Int32Array>();
  private objectInstances: Tracked[][] = [];
  private markers: THREE.Points | null = null;
  /** « Surbrillance améliorée » : the real shapes of interactive objects drawn through walls with a glowing rim. */
  private aura: THREE.BatchedMesh | null = null;
  private auraInstances: number[][] = [];
  private selection: THREE.Mesh | null = null;
  private lights = new THREE.Group();
  private textures = new Map<string, THREE.Texture>();
  private abort = new AbortController();
  private readonly raycaster = new THREE.Raycaster();
  private readonly resizeObserver: ResizeObserver;
  private readonly analysis: AnalysisOverlayLayer;
  private tool: ToolHandler | null = null;
  private toolDragging = false;
  private disposed = false;

  private settings: ViewerSettings;
  private quality: Exclude<QualityPreset, "auto"> = "medium";
  private profile: QualityProfile = QUALITY_PROFILES.medium;
  private mode: ViewMode = "3d";
  private level = "all";
  private layers: LayerVisibility = { foliage: true, props: true, roofs: true };
  private layers2d: LayerVisibility = { foliage: false, props: true, roofs: false };
  private hiddenCategories = new Set<string>();
  private isolated: string | null = null;
  private highlights = true;
  private showPotential = false;
  private markerEntries: MarkerEntry[] = [];
  private objectStyles = new Map<number, ObjectStyle>();
  /** Potential locations promoted to "present" by the scenario (hypothetical objects). */
  private addedPotential = new Set<number>();
  private walk: WalkSetup | null = null;
  private walkState: WalkState | null = null;
  private walkPrompt: string | null = null;
  private walkEye = 0;
  private loadedOnce = false;
  private selected = -1;
  private bounds = new THREE.Box3();
  private start = { position: new THREE.Vector3(), yaw: 0, pitch: -0.35 };

  // Camera state (3D)
  private yaw = 0;
  private pitch = 0;
  private velocity = new THREE.Vector3();
  private speed: number;
  private held = new Set<ViewerAction>();
  private pressedCodes = new Set<string>();
  private dragging: { x: number; y: number; button: number; moved: boolean } | null = null;
  private touches = new Map<number, { x: number; y: number }>();
  private touchMove = { forward: 0, strafe: 0 };

  // Timing / statistics
  private clock = new THREE.Timer();
  private frames = 0;
  private frameTime = 0;
  private statsTimer = 0;
  private cullTimer = 0;
  private lastCull = new THREE.Vector3(Infinity, 0, 0);
  private autoSamples: number[] = [];
  private autoUntil = 0;
  private downloaded = 0;
  private visibleInstances = 0;

  constructor(private readonly container: HTMLElement, settings: ViewerSettings, private readonly callbacks: EngineCallbacks) {
    this.settings = settings;
    this.speed = settings.speed;
    this.renderer = new THREE.WebGLRenderer({ antialias: true, powerPreference: "high-performance" });
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.domElement.className = "map-viewer-canvas";
    this.renderer.domElement.tabIndex = 0;
    this.renderer.domElement.setAttribute("aria-label", "Vue 3D de la map. Touche E (par défaut) pour capturer la souris et piloter la caméra, Échap pour la libérer.");
    container.prepend(this.renderer.domElement);
    this.perspective = new THREE.PerspectiveCamera(settings.fov, 1, 0.05, 3000);
    this.perspective.rotation.order = "YXZ";
    this.orthographic.up.set(0, 0, -1);
    this.root.rotation.x = -Math.PI / 2;
    this.root.scale.setScalar(CM);
    this.scene.add(this.root, this.lights);
    this.analysis = new AnalysisOverlayLayer(this.root);
    this.clock.connect(document);
    this.resizeObserver = new ResizeObserver(() => this.resize());
    this.resizeObserver.observe(container);
    this.bindInput();
    this.applyQuality(settings.quality === "auto" ? "medium" : settings.quality);
    this.applyLighting();
    this.resize();
    this.renderer.setAnimationLoop(() => this.frame());
  }

  // ── Loading ───────────────────────────────────────────────────────────────────────────────

  /**
   * Loads a variant. The engine can load another variant of the same map later: the previous one is replaced in a
   * single frame (files come from the variant cache, textures already on the GPU are kept) and the camera stays
   * where it is, so switching seeds is almost instantaneous once the other seed is prefetched.
   */
  async load(baseUrl: string, variantPath: string): Promise<SceneDocument> {
    const url = new URL(variantPath, new URL(baseUrl, window.location.href)).href;
    this.baseUrl = url;
    // A newer load replaces this one: the previous one is aborted (its texture loads stop).
    this.abort.abort();
    this.abort = new AbortController();
    const signal = this.abort.signal;
    const progress = this.callbacks.onProgress;
    const loaded = await loadVariant(url, progress);
    if (this.disposed || signal.aborted || this.baseUrl !== url) throw new DOMException("Aborted", "AbortError");
    progress({ phase: "Construction de la scène", loaded: 0, total: 1 });
    this.clearScene();
    this.document = loaded.document;
    this.downloaded += loaded.bytes;
    this.build(loaded.document, loaded.geometries, loaded.instances);
    this.buildMarkers();
    if (!this.loadedOnce) this.resetCamera();
    this.loadedOnce = true;
    this.applyClipping();
    this.cullAndLod(true);
    progress({ phase: "Textures", loaded: 0, total: 1 });
    void this.loadTextures(signal).catch((error: unknown) => { if (!isAbort(error)) console.warn(error); });
    this.autoUntil = performance.now() + 20_000;
    return loaded.document;
  }

  /** Releases the meshes, markers and selection of the current variant (textures are shared and kept). */
  private clearScene() {
    for (const batch of this.batches) { this.root.remove(batch.mesh); batch.mesh.dispose(); batch.textured.dispose(); batch.plain.dispose(); }
    this.batches = [];
    this.tracked = [];
    this.byBatchInstance.clear();
    this.objectInstances = [];
    if (this.aura) { this.root.remove(this.aura); this.aura.dispose(); (this.aura.material as THREE.Material).dispose(); this.aura = null; }
    this.auraInstances = [];
    if (this.markers) { this.scene.remove(this.markers); this.markers.geometry.dispose(); (this.markers.material as THREE.Material).dispose(); this.markers = null; }
    this.markerEntries = [];
    if (this.selection) { this.scene.remove(this.selection); this.selection.geometry.dispose(); (this.selection.material as THREE.Material).dispose(); this.selection = null; }
    this.selected = -1;
    this.objectStyles.clear();
    this.addedPotential.clear();
    this.walk = null;
    this.walkState = null;
    this.setWalkPrompt(null);
    this.document = null;
  }

  private async fetchBytes(path: string, signal: AbortSignal, onProgress: (loaded: number) => void): Promise<ArrayBuffer> {
    const response = await fetch(new URL(path, this.baseUrl), { signal });
    if (!response.ok) throw new Error(response.status === 404 ? `Fichier introuvable : ${path}` : `Téléchargement impossible (${response.status}) : ${path}`);
    if (!response.body) { const buffer = await response.arrayBuffer(); this.downloaded += buffer.byteLength; return buffer; }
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
    this.downloaded += loaded;
    const bytes = new Uint8Array(loaded);
    let offset = 0;
    for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.byteLength; }
    return bytes.buffer;
  }

  /** `geometries`: baked geometry per node name ("12" = asset 12, "12_lod1" its simplified level), one per section. */
  private build(sceneDocument: SceneDocument, geometries: ReadonlyMap<string, THREE.BufferGeometry[]>, instances: Float32Array) {

    const stride = sceneDocument.files.instanceStride;
    const count = Math.floor(instances.length / stride);
    // First pass: size every batch (instances, vertices, indices).
    type Plan = { instances: number; vertices: number; indices: number; geometries: Set<string> };
    const plans = new Map<string, Plan>();
    const batchKey = (material: number, layer: string) => `${material}|${layer === LAYER_FOLIAGE ? LAYER_FOLIAGE : layer === "interactive" ? "interactive" : "solid"}`;
    const sectionGeometry = (asset: number, section: number, lod: 0 | 1) => geometries.get(lod ? `${asset}_lod1` : String(asset))?.[section];
    for (let index = 0; index < count; index += 1) {
      const renderable = sceneDocument.renderables[instances[index * stride] ?? -1];
      if (!renderable) continue;
      const layer = sceneDocument.layers[renderable.layer] ?? "prop";
      renderable.materials.forEach((material, section) => {
        const key = batchKey(material, layer);
        const plan = plans.get(key) ?? { instances: 0, vertices: 0, indices: 0, geometries: new Set<string>() };
        plans.set(key, plan);
        plan.instances += 1;
        for (const lod of [0, 1] as const) {
          const geometry = sectionGeometry(renderable.asset, section, lod);
          const id = `${renderable.asset}:${section}:${lod}`;
          if (!geometry || plan.geometries.has(id)) continue;
          plan.geometries.add(id);
          plan.vertices += geometry.getAttribute("position").count;
          plan.indices += geometry.getIndex()?.count ?? 0;
        }
      });
    }

    const batches = new Map<string, Batch>();
    for (const [key, plan] of plans) {
      const [materialText, kind] = key.split("|");
      const materialIndex = Number(materialText);
      const textured = createMaterial(sceneDocument.materials[materialIndex], kind === LAYER_FOLIAGE);
      const plain = new THREE.MeshStandardMaterial({ color: UNTEXTURED_COLORS[kind === "solid" ? "structure" : kind ?? "structure"] ?? 0xa0a0a0, roughness: 0.95, metalness: 0, side: textured.side, alphaTest: textured.alphaTest });
      const mesh = new THREE.BatchedMesh(plan.instances, Math.max(1, plan.vertices), Math.max(1, plan.indices), textured);
      mesh.name = `${sceneDocument.materials[materialIndex]?.name ?? materialIndex} (${kind})`;
      mesh.sortObjects = Boolean(textured.transparent);
      mesh.perObjectFrustumCulled = true;
      const batch: Batch = { mesh, textured, plain, materialIndex, layer: kind ?? "solid", geometryIds: new Map() };
      batches.set(key, batch);
      this.root.add(mesh);
    }

    const matrix = new THREE.Matrix4();
    const assetCenter = new THREE.Vector3();
    const scale = new THREE.Vector3();
    this.objectInstances = sceneDocument.objects.map(() => []);
    const instanceMaps = new Map<THREE.BatchedMesh, number[]>();
    const auraRecords: AuraRecord[] = [];
    this.bounds.makeEmpty();
    for (let index = 0; index < count; index += 1) {
      const base = index * stride;
      const renderable = sceneDocument.renderables[instances[base] ?? -1];
      if (!renderable) continue;
      const objectIndex = instances[base + 1] ?? -1;
      const layer = sceneDocument.layers[renderable.layer] ?? "prop";
      matrix.fromArray(instances, base + 2);
      const asset = sceneDocument.assets[renderable.asset];
      const center = asset ? assetCenter.fromArray(asset.bounds.min).add(new THREE.Vector3().fromArray(asset.bounds.max)).multiplyScalar(0.5) : assetCenter.set(0, 0, 0);
      const worldCenter = center.clone().applyMatrix4(matrix);
      matrix.decompose(new THREE.Vector3(), new THREE.Quaternion(), scale);
      const radius = asset ? new THREE.Vector3().fromArray(asset.bounds.max).sub(new THREE.Vector3().fromArray(asset.bounds.min)).length() * 0.5 * Math.max(scale.x, scale.y, scale.z) * CM : 1;
      const viewerCenter = toViewer([worldCenter.x, worldCenter.y, worldCenter.z]);
      if (layer !== LAYER_FOLIAGE && radius < 150) this.bounds.expandByPoint(viewerCenter);
      const keep = hash01(index);
      renderable.materials.forEach((_material, section) => {
        const batch = batches.get(batchKey(_material, layer));
        if (!batch) return;
        const ids: number[] = [];
        for (const lod of [0, 1] as const) {
          const geometry = sectionGeometry(renderable.asset, section, lod);
          const id = `${renderable.asset}:${section}:${lod}`;
          if (!geometry) { ids.push(-1); continue; }
          let geometryId = batch.geometryIds.get(id);
          if (geometryId === undefined) { geometryId = batch.mesh.addGeometry(geometry); batch.geometryIds.set(id, geometryId); }
          ids.push(geometryId);
        }
        if ((ids[0] ?? -1) < 0) return;
        const id = batch.mesh.addInstance(ids[0]!);
        batch.mesh.setMatrixAt(id, matrix);
        const item: Tracked = { batch, id, lod0: ids[0]!, lod1: ids[1] ?? -1, center: viewerCenter, radius, object: objectIndex, layer, keep, visible: true, lod: 0, removed: false };
        this.tracked.push(item);
        if (objectIndex >= 0) {
          this.objectInstances[objectIndex]?.push(item);
          auraRecords.push({ asset: renderable.asset, section, matrix: matrix.clone(), object: objectIndex });
        }
        const list = instanceMaps.get(batch.mesh) ?? [];
        list[id] = objectIndex;
        instanceMaps.set(batch.mesh, list);
      });
    }
    for (const [mesh, list] of instanceMaps) this.byBatchInstance.set(mesh, Int32Array.from(list, (value) => value ?? -1));
    this.buildAura(auraRecords, sectionGeometry);
    // The baked geometries stay in the variant cache (BatchedMesh copied them): switching back is immediate.
    this.batches = [...batches.values()];
    this.applyMaterials();
    this.applyHighlights();
    if (this.bounds.isEmpty()) this.bounds.setFromCenterAndSize(new THREE.Vector3(), new THREE.Vector3(100, 10, 100));
  }

  private async loadTextures(signal: AbortSignal) {
    const sceneDocument = this.document;
    if (!sceneDocument) return;
    const wanted = this.wantedTextures();
    let loaded = 0;
    const total = wanted.size;
    const queue = [...wanted.values()];
    const worker = async () => {
      for (let next = queue.shift(); next; next = queue.shift()) {
        const [key, url, color] = next;
        if (!this.textures.has(key)) {
          try {
            const bytes = await this.fetchBytes(url, signal, () => undefined);
            const bitmap = await createImageBitmap(new Blob([bytes], { type: "image/webp" }));
            if (this.disposed) { bitmap.close(); return; }
            const texture = new THREE.Texture(bitmap);
            texture.flipY = false;
            texture.wrapS = texture.wrapT = THREE.RepeatWrapping;
            texture.colorSpace = color ? THREE.SRGBColorSpace : THREE.NoColorSpace;
            texture.anisotropy = Math.min(this.profile.anisotropy, this.renderer.capabilities.getMaxAnisotropy());
            texture.needsUpdate = true;
            this.textures.set(key, texture);
          } catch (error) {
            if (isAbort(error)) throw error;
          }
        }
        loaded += 1;
        this.callbacks.onProgress({ phase: "Textures", loaded, total });
        if (loaded % 12 === 0) this.applyMaterials();
      }
    };
    await Promise.all(Array.from({ length: 6 }, worker));
    this.applyMaterials();
    this.callbacks.onProgress({ phase: "Prêt", loaded: 1, total: 1 });
  }

  /** Texture files needed by the current quality profile: [cache key, url, is colour]. */
  private wantedTextures(): Map<string, [string, string, boolean]> {
    const wanted = new Map<string, [string, string, boolean]>();
    const sceneDocument = this.document;
    if (!sceneDocument) return wanted;
    const add = (id: string | null | undefined, size: number, color: boolean) => {
      if (!id) return;
      const key = `${id}-${size}`;
      wanted.set(key, [key, sceneDocument.files.textures.replace("{id}", id).replace("{size}", String(size)), color]);
    };
    for (const batch of this.batches) {
      const material = sceneDocument.materials[batch.materialIndex];
      if (!material) continue;
      add(material.baseColor, this.profile.textureSize, true);
      add(material.emissive, 512, true);
      if (this.profile.detailMaps) { add(material.normal, 512, false); add(material.orm, 512, false); }
    }
    return wanted;
  }

  private applyMaterials() {
    const sceneDocument = this.document;
    if (!sceneDocument) return;
    const untextured = this.settings.lighting === "untextured";
    for (const batch of this.batches) {
      const definition = sceneDocument.materials[batch.materialIndex];
      const material = batch.textured;
      const texture = (id: string | null | undefined, size: number) => (id ? this.textures.get(`${id}-${size}`) ?? null : null);
      const map = texture(definition?.baseColor, this.profile.textureSize) ?? texture(definition?.baseColor, this.profile.textureSize === 1024 ? 512 : 1024);
      const normal = this.profile.detailMaps ? texture(definition?.normal, 512) : null;
      const orm = this.profile.detailMaps ? texture(definition?.orm, 512) : null;
      const emissive = texture(definition?.emissive, 512);
      if (material.map !== map || material.normalMap !== normal || material.roughnessMap !== orm || material.emissiveMap !== emissive) {
        material.map = map;
        if (map) material.color.set(0xffffff);
        material.normalMap = normal;
        material.roughnessMap = orm;
        material.metalnessMap = orm;
        material.aoMap = orm;
        material.emissiveMap = emissive;
        if (emissive) material.emissive.set(0xffffff);
        material.needsUpdate = true;
      }
      const target = untextured ? batch.plain : batch.textured;
      if (batch.mesh.material !== target) batch.mesh.material = target;
    }
  }

  // ── Aura (enhanced highlight) ─────────────────────────────────────────────────────────────

  /**
   * One BatchedMesh with every section of every interactive object (simplified level when available), drawn last,
   * without depth test and with additive blending: the object's silhouette shows through walls, its rim glows in
   * the category colour (per-instance colour), and the level clipping planes still apply.
   */
  private buildAura(records: AuraRecord[], sectionGeometry: (asset: number, section: number, lod: 0 | 1) => THREE.BufferGeometry | undefined) {
    if (!records.length || !this.document) return;
    const pick = (record: AuraRecord) => sectionGeometry(record.asset, record.section, 1) ?? sectionGeometry(record.asset, record.section, 0);
    const unique = new Map<THREE.BufferGeometry, number>();
    let vertices = 0;
    let indices = 0;
    for (const record of records) {
      const geometry = pick(record);
      if (!geometry || unique.has(geometry)) continue;
      unique.set(geometry, -1);
      vertices += geometry.getAttribute("position").count;
      indices += geometry.getIndex()?.count ?? 0;
    }
    const material = new THREE.ShaderMaterial({
      uniforms: { intensity: { value: this.settings.auraIntensity } },
      vertexShader: `
        #include <common>
        #include <batching_pars_vertex>
        #include <color_pars_vertex>
        #include <clipping_planes_pars_vertex>
        varying vec3 vNormal;
        varying vec3 vView;
        void main() {
          #include <color_vertex>
          #include <batching_vertex>
          vec4 local = vec4(position, 1.0);
          vec3 objectNormal = normal;
          #ifdef USE_BATCHING
            local = batchingMatrix * local;
            objectNormal = mat3(batchingMatrix) * objectNormal;
          #endif
          vec4 mvPosition = modelViewMatrix * local;
          vNormal = normalize(normalMatrix * objectNormal);
          vView = normalize(-mvPosition.xyz);
          gl_Position = projectionMatrix * mvPosition;
          #include <clipping_planes_vertex>
        }`,
      fragmentShader: `
        #include <color_pars_fragment>
        #include <clipping_planes_pars_fragment>
        uniform float intensity;
        varying vec3 vNormal;
        varying vec3 vView;
        void main() {
          #include <clipping_planes_fragment>
          vec3 tint = vec3(1.0);
          #if defined( USE_COLOR_ALPHA ) || defined( USE_COLOR )
            tint = vColor.rgb;
          #endif
          float facing = abs(dot(normalize(vNormal), normalize(vView)));
          float rim = pow(1.0 - facing, 2.0);
          // Coloured fill (readable on light ground, in 2D) and a brighter rim (the glow seen through walls).
          float alpha = clamp((0.38 + 0.62 * rim) * intensity, 0.0, 1.0);
          gl_FragColor = vec4(mix(tint, vec3(1.0), 0.35 * rim) * (0.85 + 0.5 * rim), alpha);
        }`,
      transparent: true,
      depthTest: false,
      depthWrite: false,
      blending: THREE.NormalBlending,
      side: THREE.DoubleSide,
      clipping: true,
    });
    const aura = new THREE.BatchedMesh(records.length, Math.max(1, vertices), Math.max(1, indices), material);
    aura.name = "aura";
    aura.renderOrder = 9;
    aura.perObjectFrustumCulled = true;
    this.auraInstances = this.document.objects.map(() => []);
    for (const record of records) {
      const geometry = pick(record);
      if (!geometry) continue;
      let geometryId = unique.get(geometry) ?? -1;
      if (geometryId < 0) { geometryId = aura.addGeometry(geometry); unique.set(geometry, geometryId); }
      const id = aura.addInstance(geometryId);
      aura.setMatrixAt(id, record.matrix);
      aura.setColorAt(id, new THREE.Color(1, 1, 1));
      this.auraInstances[record.object]?.push(id);
    }
    this.aura = aura;
    this.root.add(aura);
  }

  private auraActive(): boolean { return Boolean(this.aura) && this.settings.highlightStyle === "aura" && this.highlights; }

  private updateAura() {
    const aura = this.aura;
    const sceneDocument = this.document;
    if (!aura || !sceneDocument) return;
    const active = this.auraActive();
    aura.visible = active;
    (aura.material as THREE.ShaderMaterial).uniforms.intensity!.value = this.settings.auraIntensity;
    const color = new THREE.Color();
    const white = new THREE.Color(1, 1, 1);
    this.auraInstances.forEach((ids, index) => {
      const object = sceneDocument.objects[index];
      if (!object) return;
      const style = this.objectStyles.get(index);
      const visible = active && !style?.hidden && this.categoryVisible(object.category) && this.levelContains(object);
      color.set(style?.tint ?? this.settings.colors[object.category] ?? "#ffffff");
      if (index === this.selected) color.lerp(white, 0.45);
      for (const id of ids) { aura.setVisibleAt(id, visible); if (visible) aura.setColorAt(id, color); }
    });
  }

  // ── Markers, highlights, selection ────────────────────────────────────────────────────────

  /**
   * Markers: present objects first (marker index = object index), then the unused potential locations
   * (hollow rings). Potential locations already used by an object are represented by that object.
   */
  private buildMarkers() {
    const sceneDocument = this.document;
    if (!sceneDocument) return;
    this.markerEntries = [
      ...sceneDocument.objects.map((object, index) => ({ kind: "object" as const, ref: index, category: object.category, level: object.level, position: object.position })),
      ...(sceneDocument.potential ?? []).flatMap((point, index) => point.realized === null ? [{ kind: "potential" as const, ref: index, category: point.category, level: point.level, position: point.position }] : []),
    ];
    const count = this.markerEntries.length;
    const positions = new Float32Array(count * 3);
    const colors = new Float32Array(count * 3);
    const sizes = new Float32Array(count);
    const kinds = new Float32Array(count);
    this.markerEntries.forEach((entry, index) => {
      const position = toViewer(entry.position);
      positions.set([position.x, position.y + (entry.category === "basement" ? 2.5 : SPAWN_CATEGORIES.has(entry.category) ? 0.6 : 1.2), position.z], index * 3);
      kinds[index] = entry.kind === "potential" ? SHAPE_RING : SHAPE_DISC;
    });
    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute("position", new THREE.BufferAttribute(positions, 3));
    geometry.setAttribute("color", new THREE.BufferAttribute(colors, 3));
    geometry.setAttribute("size", new THREE.BufferAttribute(sizes, 1));
    geometry.setAttribute("kind", new THREE.BufferAttribute(kinds, 1));
    const material = new THREE.ShaderMaterial({
      uniforms: { pixelRatio: { value: this.renderer.getPixelRatio() } },
      vertexShader: `attribute float size; attribute float kind; attribute vec3 color; varying vec3 vColor; varying float vSize; varying float vKind; uniform float pixelRatio;
        void main() { vColor = color; vSize = size; vKind = kind; vec4 mv = modelViewMatrix * vec4(position, 1.0); gl_Position = projectionMatrix * mv; gl_PointSize = size * pixelRatio; }`,
      // 0 present object: filled disc with a dark outline. 1 potential location / removed object: hollow ring.
      // 2 hypothetical object (potential location promoted by the scenario): disc with a white centre.
      // 3 start location: diamond.
      fragmentShader: `varying vec3 vColor; varying float vSize; varying float vKind;
        void main() { vec2 p = gl_PointCoord * 2.0 - 1.0; float d = length(p); if (vSize <= 0.0) discard;
          if (vKind > 2.5) { float m = abs(p.x) + abs(p.y); if (m > 1.0) discard; vec3 c = mix(vColor, vec3(0.04), smoothstep(0.66, 0.74, m)); gl_FragColor = vec4(c, 1.0 - smoothstep(0.92, 1.0, m)); return; }
          if (d > 1.0) discard;
          if (vKind > 1.5) { vec3 c = mix(vec3(1.0), vColor, smoothstep(0.28, 0.36, d)); c = mix(c, vec3(0.04), smoothstep(0.66, 0.74, d)); gl_FragColor = vec4(c, 1.0 - smoothstep(0.92, 1.0, d)); return; }
          if (vKind > 0.5) { if (d < 0.5) discard; float edge = smoothstep(0.5, 0.58, d) * (1.0 - smoothstep(0.9, 1.0, d)); vec3 c = mix(vec3(0.04), vColor, smoothstep(0.6, 0.66, d) * (1.0 - smoothstep(0.84, 0.9, d))); gl_FragColor = vec4(c, edge); return; }
          float ring = smoothstep(0.62, 0.7, d); vec3 c = mix(vColor, vec3(0.04), ring); gl_FragColor = vec4(c, 1.0 - smoothstep(0.92, 1.0, d)); }`,
      transparent: true,
      depthWrite: false,
    });
    this.markers = new THREE.Points(geometry, material);
    this.markers.renderOrder = 10;
    this.markers.frustumCulled = false;
    this.scene.add(this.markers);
    this.updateMarkers();
  }

  private categoryVisible(category: string): boolean {
    if (this.isolated) return category === this.isolated;
    return !this.hiddenCategories.has(category);
  }

  private markerVisible(entry: MarkerEntry): boolean {
    const shown = entry.kind === "object" || this.showPotential || SPAWN_CATEGORIES.has(entry.category) || this.addedPotential.has(entry.ref);
    return this.highlights && shown && this.categoryVisible(entry.category) && this.levelContains(entry);
  }

  private markerShape(entry: MarkerEntry): number {
    if (entry.kind === "object") return this.objectStyles.get(entry.ref)?.hidden ? SHAPE_RING : SHAPE_DISC;
    if (SPAWN_CATEGORIES.has(entry.category)) return SHAPE_DIAMOND;
    return this.addedPotential.has(entry.ref) ? SHAPE_HYPOTHETICAL : SHAPE_RING;
  }

  /** Scenario display: objects removed or recoloured, potential locations promoted to hypothetical objects. */
  setObjectStyles(styles: ReadonlyMap<number, ObjectStyle>, addedPotential: readonly number[]) {
    this.objectStyles = new Map(styles);
    this.addedPotential = new Set(addedPotential);
    for (const item of this.tracked) {
      const removed = item.object >= 0 && Boolean(this.objectStyles.get(item.object)?.hidden);
      if (removed === item.removed) continue;
      item.removed = removed;
      if (removed && item.visible) { item.batch.mesh.setVisibleAt(item.id, false); item.visible = false; }
    }
    this.cullAndLod(true);
    this.applyHighlights();
  }

  private levelContains(item: { category: string; level: string | null }): boolean {
    if (this.level === "all") return true;
    if (item.category === "basement") return this.level === "basement";
    return item.level === this.level;
  }

  setShowPotential(show: boolean) { this.showPotential = show; this.updateMarkers(); }

  private updateMarkers() {
    const sceneDocument = this.document;
    const markers = this.markers;
    if (!sceneDocument || !markers) return;
    const colors = markers.geometry.getAttribute("color") as THREE.BufferAttribute;
    const sizes = markers.geometry.getAttribute("size") as THREE.BufferAttribute;
    const kinds = markers.geometry.getAttribute("kind") as THREE.BufferAttribute;
    const color = new THREE.Color();
    this.markerEntries.forEach((entry, index) => {
      color.set((entry.kind === "object" ? this.objectStyles.get(entry.ref)?.tint : undefined) ?? this.settings.colors[entry.category] ?? "#ffffff");
      colors.setXYZ(index, color.r, color.g, color.b);
      const shape = this.markerShape(entry);
      kinds.setX(index, shape);
      const base = shape === SHAPE_DIAMOND ? 13 : shape === SHAPE_HYPOTHETICAL ? 17 : entry.kind === "potential" ? 14 : entry.category === "basement" ? 22 : 15;
      // With the aura, an object with meshes is shown by its own shape: its dot is hidden (it stays clickable).
      const shownByAura = entry.kind === "object" && shape === SHAPE_DISC && this.auraActive() && (this.auraInstances[entry.ref]?.length ?? 0) > 0;
      sizes.setX(index, this.markerVisible(entry) && !shownByAura ? (index === this.selected ? base + 10 : base) : 0);
    });
    colors.needsUpdate = true;
    sizes.needsUpdate = true;
    kinds.needsUpdate = true;
    const material = markers.material as THREE.ShaderMaterial;
    material.depthTest = !this.settings.seeThrough;
    material.uniforms.pixelRatio!.value = this.renderer.getPixelRatio();
  }

  private applyHighlights() {
    const sceneDocument = this.document;
    if (!sceneDocument) return;
    const white = new THREE.Color(1, 1, 1);
    const tint = new THREE.Color();
    this.objectInstances.forEach((items, index) => {
      const object = sceneDocument.objects[index];
      if (!object) return;
      const style = this.objectStyles.get(index);
      const highlighted = (this.highlights && this.categoryVisible(object.category)) || Boolean(style?.tint);
      if (highlighted) tint.set(style?.tint ?? this.settings.colors[object.category] ?? "#ffffff").lerp(white, index === this.selected || style?.tint ? 0 : 0.35);
      for (const item of items) item.batch.mesh.setColorAt(item.id, highlighted ? tint : white);
    });
    this.updateAura();
    this.updateMarkers();
  }

  setHighlights(enabled: boolean) { this.highlights = enabled; this.applyHighlights(); }
  setCategoryHidden(hidden: ReadonlySet<string>) { this.hiddenCategories = new Set(hidden); this.applyHighlights(); }
  setIsolated(category: string | null) { this.isolated = category; this.applyHighlights(); }

  /** Selects a marker (object index, or a potential location after the objects), or clears the selection. */
  select(index: number | null, focus = false) {
    const sceneDocument = this.document;
    this.selected = index ?? -1;
    if (this.selection) { this.scene.remove(this.selection); this.selection.geometry.dispose(); (this.selection.material as THREE.Material).dispose(); this.selection = null; }
    const entry = index === null ? undefined : this.markerEntries[index];
    let item: SelectedItem | null = null;
    if (entry && index !== null && sceneDocument) {
      const box = new THREE.Box3();
      if (entry.kind === "object") {
        for (const instance of this.objectInstances[entry.ref] ?? []) box.union(new THREE.Box3().setFromCenterAndSize(instance.center, new THREE.Vector3().setScalar(instance.radius * 1.6)));
        const object = sceneDocument.objects[entry.ref];
        if (object) item = { ...object, kind: "object", index };
      } else {
        const point = sceneDocument.potential?.[entry.ref];
        if (point) item = { ...point, kind: "potential", index };
      }
      if (box.isEmpty()) box.setFromCenterAndSize(toViewer(entry.position).add(new THREE.Vector3(0, 1, 0)), new THREE.Vector3(1.2, 2, 1.2));
      const size = box.getSize(new THREE.Vector3());
      const outline = new THREE.Mesh(new THREE.BoxGeometry(size.x + 0.2, size.y + 0.2, size.z + 0.2), new THREE.MeshBasicMaterial({ color: this.settings.colors[entry.category] ?? "#ffffff", wireframe: true, depthTest: false, transparent: true, opacity: entry.kind === "potential" ? 0.6 : 0.9 }));
      outline.position.copy(box.getCenter(new THREE.Vector3()));
      outline.renderOrder = 11;
      this.selection = outline;
      this.scene.add(outline);
      if (focus) this.focus(box.getCenter(new THREE.Vector3()));
    }
    this.applyHighlights();
    this.callbacks.onSelect(item);
  }

  private focus(target: THREE.Vector3) {
    if (this.mode === "2d") {
      this.orthographic.position.x = target.x;
      this.orthographic.position.z = target.z;
      this.updateOrthographic();
      return;
    }
    const offset = new THREE.Vector3(0, 4, 7);
    this.walkState = null;
    this.perspective.position.copy(target).add(offset);
    this.lookAt(target);
  }

  private lookAt(target: THREE.Vector3) {
    const direction = target.clone().sub(this.perspective.position).normalize();
    this.yaw = Math.atan2(-direction.x, -direction.z);
    this.pitch = Math.asin(THREE.MathUtils.clamp(direction.y, -1, 1));
    this.velocity.set(0, 0, 0);
  }

  /** Object under a screen point: nearest visible marker within 18 px, otherwise the instance hit by a ray. */
  pick(clientX: number, clientY: number): number | null {
    const sceneDocument = this.document;
    if (!sceneDocument) return null;
    const rect = this.renderer.domElement.getBoundingClientRect();
    const camera = this.camera();
    const point = new THREE.Vector3();
    let best: number | null = null;
    let bestDistance = 18;
    const positions = this.markers?.geometry.getAttribute("position");
    this.markerEntries.forEach((entry, index) => {
      if (!positions || !this.markerVisible(entry)) return;
      point.fromBufferAttribute(positions, index).project(camera);
      if (point.z > 1) return;
      const distance = Math.hypot(rect.left + (point.x + 1) / 2 * rect.width - clientX, rect.top + (1 - point.y) / 2 * rect.height - clientY);
      if (distance < bestDistance) { bestDistance = distance; best = index; }
    });
    if (best !== null) return best;
    this.raycaster.setFromCamera(new THREE.Vector2(((clientX - rect.left) / rect.width) * 2 - 1, -((clientY - rect.top) / rect.height) * 2 + 1), camera);
    this.raycaster.far = 500;
    const hits = this.raycaster.intersectObjects(this.batches.filter((batch) => batch.mesh.visible && batch.layer !== LAYER_FOLIAGE).map((batch) => batch.mesh), false);
    for (const hit of hits) {
      if (!this.passesClip(hit.point)) continue;
      const objectIndex = hit.batchId === undefined ? -1 : this.byBatchInstance.get(hit.object as THREE.BatchedMesh)?.[hit.batchId] ?? -1;
      return objectIndex >= 0 ? objectIndex : null;
    }
    return null;
  }

  // ── Analysis overlay and tools ────────────────────────────────────────────────────────────

  setAnalysisOverlay(overlay: AnalysisOverlay | null) { this.analysis.set(overlay); }

  setToolHandler(handler: ToolHandler | null) {
    this.tool = handler;
    this.toolDragging = false;
    this.renderer.domElement.style.cursor = handler ? "crosshair" : "";
    if (handler && this.isLocked()) document.exitPointerLock();
  }

  /** Point of the visible geometry under a screen position (scene frame, cm), within the level filter. */
  surfacePoint(clientX: number, clientY: number): [number, number, number] | null {
    if (!this.document) return null;
    const rect = this.renderer.domElement.getBoundingClientRect();
    this.raycaster.setFromCamera(new THREE.Vector2(((clientX - rect.left) / rect.width) * 2 - 1, -((clientY - rect.top) / rect.height) * 2 + 1), this.camera());
    this.raycaster.far = 3000;
    const hits = this.raycaster.intersectObjects(this.batches.filter((batch) => batch.mesh.visible && batch.layer !== LAYER_FOLIAGE).map((batch) => batch.mesh), false);
    const hit = hits.find((intersection) => this.passesClip(intersection.point));
    if (!hit) return null;
    const local = this.root.worldToLocal(hit.point.clone());
    return [local.x, local.y, local.z];
  }

  /** Screen position (CSS pixels relative to the canvas) of a scene point, or null behind the camera. */
  projectToScreen(point: readonly number[]): { x: number; y: number } | null {
    const world = this.root.localToWorld(new THREE.Vector3(point[0], point[1], point[2]));
    const projected = world.project(this.camera());
    if (projected.z > 1 || projected.z < -1) return null;
    const rect = this.renderer.domElement.getBoundingClientRect();
    return { x: (projected.x + 1) / 2 * rect.width, y: (1 - projected.y) / 2 * rect.height };
  }

  /** Scene point (cm) under the screen centre in 2D, or in front of the camera in 3D (for « place here » buttons). */
  viewCentre(): [number, number, number] | null {
    const rect = this.renderer.domElement.getBoundingClientRect();
    return this.surfacePoint(rect.left + rect.width / 2, rect.top + rect.height / 2);
  }


  // ── Levels, layers, quality, lighting ─────────────────────────────────────────────────────

  levels(): SceneLevel[] { return this.document?.levels ?? []; }

  setLevel(level: string) { this.level = level; this.applyClipping(); this.applyHighlights(); this.cullAndLod(true); }

  setLayers(layers: LayerVisibility, mode: ViewMode) {
    if (mode === "2d") this.layers2d = { ...layers }; else this.layers = { ...layers };
    this.applyClipping();
    this.cullAndLod(true);
  }

  layerVisibility(mode: ViewMode): LayerVisibility { return { ...(mode === "2d" ? this.layers2d : this.layers) }; }

  /** Height range (viewer metres) kept by the level filter and the roof option. */
  private clipRange(): [number, number] {
    const sceneDocument = this.document;
    if (!sceneDocument) return [-Infinity, Infinity];
    const layers = this.mode === "2d" ? this.layers2d : this.layers;
    const level = sceneDocument.levels.find((item) => item.id === this.level);
    const objectsOf = (id: string | null) => sceneDocument.objects.filter((object) => id === null || object.level === id || (id === "basement" && object.category === "basement"));
    const top = (id: string | null) => Math.max(...objectsOf(id).map((object) => object.position[2]), -Infinity) + 300;
    if (!level) return [-Infinity, layers.roofs ? Infinity : top(null) * CM];
    const min = level.minZ === null ? -Infinity : (level.minZ - 30) * CM;
    const max = level.maxZ !== null ? (layers.roofs && this.mode === "3d" ? level.maxZ + 400 : level.maxZ) * CM : layers.roofs ? Infinity : top(level.id) * CM;
    return [min, max];
  }

  private applyClipping() {
    const [min, max] = this.clipRange();
    const planes: THREE.Plane[] = [];
    if (Number.isFinite(min)) planes.push(new THREE.Plane(new THREE.Vector3(0, 1, 0), -min));
    if (Number.isFinite(max)) planes.push(new THREE.Plane(new THREE.Vector3(0, -1, 0), max));
    this.renderer.clippingPlanes = planes;
  }

  private passesClip(point: THREE.Vector3): boolean {
    const [min, max] = this.clipRange();
    return point.y >= min && point.y <= max;
  }

  /** Distance culling, foliage density and LOD switch (run a few times per second, not every frame). */
  private cullAndLod(force = false) {
    const camera = this.camera();
    const eye = this.mode === "2d" ? new THREE.Vector3(this.orthographic.position.x, this.bounds.max.y + 30, this.orthographic.position.z) : camera.position;
    if (!force && eye.distanceToSquared(this.lastCull) < 1) return;
    this.lastCull.copy(eye);
    const layers = this.mode === "2d" ? this.layers2d : this.layers;
    const profile = this.profile;
    const lodDistance = this.mode === "2d" ? Infinity : profile.lodDistance;
    let visibleCount = 0;
    for (const item of this.tracked) {
      const distance = this.mode === "2d" ? 0 : Math.max(0, item.center.distanceTo(eye) - item.radius);
      let visible = !item.removed && distance < profile.drawDistance;
      if (item.layer === LAYER_FOLIAGE) visible = visible && layers.foliage && item.keep < profile.foliageDensity && distance < profile.foliageDistance;
      else if (item.layer === "prop") visible = visible && layers.props;
      if (visible !== item.visible) { item.batch.mesh.setVisibleAt(item.id, visible); item.visible = visible; }
      const lod: 0 | 1 = item.lod1 >= 0 && distance > lodDistance ? 1 : 0;
      if (visible && lod !== item.lod) { item.batch.mesh.setGeometryIdAt(item.id, lod ? item.lod1 : item.lod0); item.lod = lod; }
      if (visible) visibleCount += 1;
    }
    this.visibleInstances = visibleCount;
  }

  private applyQuality(quality: Exclude<QualityPreset, "auto">) {
    const textureChange = this.profile.textureSize !== QUALITY_PROFILES[quality].textureSize || this.profile.detailMaps !== QUALITY_PROFILES[quality].detailMaps;
    this.quality = quality;
    this.profile = QUALITY_PROFILES[quality];
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, this.profile.pixelRatio));
    this.resize();
    this.cullAndLod(true);
    if (textureChange && this.document) {
      // Release textures that the new profile does not use, then fetch the missing ones.
      const wanted = this.wantedTextures();
      for (const [key, texture] of this.textures) if (!wanted.has(key)) { texture.dispose(); (texture.image as ImageBitmap | undefined)?.close?.(); this.textures.delete(key); }
      this.applyMaterials();
      void this.loadTextures(this.abort.signal).catch((error: unknown) => { if (!isAbort(error)) console.warn(error); });
    }
  }

  private applyLighting() {
    for (const light of [...this.lights.children]) { this.lights.remove(light); (light as THREE.Light).dispose?.(); }
    const lighting = this.mode === "2d" && this.settings.lighting === "ambient" ? "neutral" : this.settings.lighting;
    const sun = new THREE.DirectionalLight(0xffffff, 1);
    sun.position.set(-0.5, 1, 0.35);
    if (lighting === "ambient") {
      this.scene.background = new THREE.Color(0x10151c);
      this.scene.fog = new THREE.FogExp2(0x10151c, 0.012);
      this.lights.add(new THREE.HemisphereLight(0x8ea4c8, 0x2a2118, 1.4));
      sun.color.set(0xb8c6e0); sun.intensity = 1.1;
      this.renderer.toneMappingExposure = 1.05;
    } else if (lighting === "bright") {
      this.scene.background = new THREE.Color(0x9fb3c8);
      this.scene.fog = null;
      this.lights.add(new THREE.HemisphereLight(0xffffff, 0x6b6458, 2.6));
      sun.intensity = 2.2;
      this.renderer.toneMappingExposure = 1.25;
    } else {
      this.scene.background = new THREE.Color(lighting === "untextured" ? 0x2a2e33 : 0x3a3f45);
      this.scene.fog = null;
      this.lights.add(new THREE.AmbientLight(0xffffff, 1.6));
      sun.intensity = 1.2;
      this.renderer.toneMappingExposure = 1;
    }
    this.lights.add(sun);
    this.applyMaterials();
  }

  updateSettings(settings: ViewerSettings) {
    const previous = this.settings;
    this.settings = settings;
    this.perspective.fov = settings.fov;
    this.perspective.updateProjectionMatrix();
    this.speed = Math.min(settings.maxSpeed, Math.max(settings.minSpeed, this.speed));
    if (previous.lighting !== settings.lighting) this.applyLighting();
    if (previous.quality !== settings.quality) {
      if (settings.quality === "auto") { this.autoUntil = performance.now() + 20_000; this.autoSamples = []; }
      else this.applyQuality(settings.quality);
    }
    if (previous.colors !== settings.colors || previous.seeThrough !== settings.seeThrough || previous.highlightStyle !== settings.highlightStyle || previous.auraIntensity !== settings.auraIntensity) this.applyHighlights();
    if (previous.cameraMode !== settings.cameraMode) {
      this.walkState = null;
      this.setWalkPrompt(null);
      if (settings.cameraMode === "walk") this.enterWalk();
    }
  }

  // ── Walk mode on the navigation grid ──────────────────────────────────────────────────────

  /** Navigation-based walk (null: walk on the visual meshes, as before the navigation data is loaded). */
  setWalk(setup: WalkSetup | null) {
    const sameWalker = setup?.walker === this.walk?.walker;
    this.walk = setup;
    if (!sameWalker) { this.walkState = null; this.setWalkPrompt(null); }
    if (setup && this.settings.cameraMode === "walk" && !this.walkState) this.enterWalk();
  }

  private sceneOfCamera(): [number, number, number] {
    const position = this.perspective.position;
    return [position.x / CM, -position.z / CM, (position.y - (this.walk ? this.walk.eyeHeight * CM : EYE_HEIGHT)) / CM];
  }

  private enterWalk() {
    if (!this.walk) { this.snapToGround(true); return; }
    const [x, y, z] = this.sceneOfCamera();
    const state = this.walk.walker.place(x, y, z);
    if (!state) { this.snapToGround(true); return; }
    this.walkState = state;
    this.walkEye = state.z + this.walk.eyeHeight;
    this.perspective.position.set(state.x * CM, this.walkEye * CM, -state.y * CM);
    this.velocity.set(0, 0, 0);
  }

  private setWalkPrompt(prompt: { label: string; key: string } | null) {
    const text = prompt ? `${prompt.key}|${prompt.label}` : null;
    if (text === this.walkPrompt) return;
    this.walkPrompt = text;
    this.callbacks.onWalkPrompt?.(prompt);
  }

  private interact() {
    const walk = this.walk;
    const state = this.walkState;
    if (!walk || !state) return;
    const facing = new THREE.Vector3(0, 0, -1).applyEuler(new THREE.Euler(0, this.yaw, 0, "YXZ"));
    const found = walk.walker.nearby(state, facing.x, -facing.z);
    if (!found) return;
    walk.walker.start(state, found.interaction, found.target);
    this.velocity.set(0, 0, 0);
  }

  private moveWalker(delta: number, input: THREE.Vector3) {
    const walk = this.walk!;
    let state = this.walkState;
    if (!state) { this.enterWalk(); state = this.walkState; if (!state) return; }
    const held = this.held;
    const base = walk.speed ?? this.speed / CM;
    const speed = walk.speed === null ? base * (held.has("boost") ? this.settings.boostMultiplier : 1) * (held.has("slow") ? 0.3 : 1) : base;
    const horizontal = new THREE.Vector3(input.x, 0, input.z);
    if (horizontal.lengthSq() > 1) horizontal.normalize();
    // Viewer (x, −z) = scene (x, y).
    const direction = horizontal.applyEuler(new THREE.Euler(0, this.yaw, 0, "YXZ"));
    const action = state.action;
    walk.walker.update(state, direction.x * speed, -direction.z * speed, delta);
    if (action && !state.action) this.callbacks.onWalkInteraction?.(action.interaction);
    // Eye follows the feet; steps are smoothed, falls and vaults are not.
    const target = state.z + walk.eyeHeight;
    this.walkEye = state.falling || state.action ? target : approach(this.walkEye, target, 14, delta);
    if (Math.abs(this.walkEye - target) > 60) this.walkEye = target;
    this.perspective.position.set(state.x * CM, this.walkEye * CM, -state.y * CM);
    const facing = new THREE.Vector3(0, 0, -1).applyEuler(new THREE.Euler(0, this.yaw, 0, "YXZ"));
    const found = state.action ? null : walk.walker.nearby(state, facing.x, -facing.z);
    const key = this.settings.bindings.up[0];
    this.setWalkPrompt(found ? { label: found.interaction.label, key: key ?? "Space" } : null);
  }

  // ── Cameras ───────────────────────────────────────────────────────────────────────────────

  camera(): THREE.Camera { return this.mode === "2d" ? this.orthographic : this.perspective; }
  viewMode(): ViewMode { return this.mode; }

  setViewMode(mode: ViewMode) {
    if (mode === this.mode) return;
    if (mode === "2d") {
      document.exitPointerLock?.();
      if (!this.orthographicReady) {
        const center = this.bounds.getCenter(new THREE.Vector3());
        this.orthographic.position.set(center.x, this.bounds.max.y + 200, center.z);
        this.orthographicZoomFit();
        this.orthographicReady = true;
      }
    }
    this.mode = mode;
    this.held.clear();
    this.applyLighting();
    this.applyClipping();
    this.updateOrthographic();
    this.cullAndLod(true);
  }

  private orthographicReady = false;
  private orthoHalfHeight = 60;

  private orthographicZoomFit() {
    const size = this.bounds.getSize(new THREE.Vector3());
    const aspect = this.aspect();
    this.orthoHalfHeight = Math.max(size.z / 2, size.x / 2 / aspect) * 1.08 + 4;
  }

  private updateOrthographic() {
    const aspect = this.aspect();
    const camera = this.orthographic;
    camera.left = -this.orthoHalfHeight * aspect;
    camera.right = this.orthoHalfHeight * aspect;
    camera.top = this.orthoHalfHeight;
    camera.bottom = -this.orthoHalfHeight;
    camera.near = 0.1;
    camera.far = 2000;
    camera.lookAt(camera.position.x, camera.position.y - 1, camera.position.z);
    camera.updateProjectionMatrix();
    if (this.mode === "2d") this.reportScale();
  }

  private reportScale() {
    const width = this.container.clientWidth || 1;
    const metresPerPixel = (this.orthoHalfHeight * 2 * this.aspect()) / width;
    const target = metresPerPixel * 110;
    const magnitude = 10 ** Math.floor(Math.log10(target));
    const metres = [1, 2, 5, 10].map((factor) => factor * magnitude).reverse().find((value) => value <= target) ?? magnitude;
    this.callbacks.onScale({ metres, pixels: metres / metresPerPixel });
  }

  resetCamera() {
    const center = this.bounds.getCenter(new THREE.Vector3());
    const size = this.bounds.getSize(new THREE.Vector3());
    if (this.mode === "2d") {
      this.orthographic.position.set(center.x, this.bounds.max.y + 200, center.z);
      this.orthographicZoomFit();
      this.updateOrthographic();
      return;
    }
    // Start on the south edge of the map, slightly above the ground, looking north across the map.
    this.start.position.set(center.x, this.groundHeight(center) + 14, this.bounds.max.z + Math.min(12, size.z * 0.1));
    this.perspective.position.copy(this.start.position);
    this.lookAt(new THREE.Vector3(center.x, this.groundHeight(center), center.z));
    if (this.settings.cameraMode === "walk") { this.walkState = null; this.enterWalk(); }
  }

  aerialView() {
    if (this.mode === "2d") { this.resetCamera(); return; }
    const center = this.bounds.getCenter(new THREE.Vector3());
    const size = this.bounds.getSize(new THREE.Vector3());
    this.perspective.position.set(center.x, this.bounds.max.y + Math.max(size.x, size.z) * 0.75, center.z + Math.max(size.x, size.z) * 0.35);
    this.lookAt(center);
  }

  private groundHeight(at: THREE.Vector3): number {
    const sceneDocument = this.document;
    const ground = sceneDocument?.objects.filter((object) => object.level === "ground").map((object) => object.position[2] * CM).sort((a, b) => a - b);
    return ground?.length ? ground[Math.floor(ground.length / 2)]! : at.y;
  }

  private solidMeshes(): THREE.Object3D[] {
    return this.batches.filter((batch) => batch.layer !== LAYER_FOLIAGE && batch.mesh.visible && !batch.textured.transparent).map((batch) => batch.mesh);
  }

  /** Walk mode: keeps the eye EYE_HEIGHT above the first floor below it (looks 0.6 m above the feet for steps). */
  private snapToGround(immediate: boolean, delta = 0) {
    const position = this.perspective.position;
    this.raycaster.set(new THREE.Vector3(position.x, position.y - EYE_HEIGHT + 0.6, position.z), new THREE.Vector3(0, -1, 0));
    this.raycaster.far = 8;
    const hit = this.raycaster.intersectObjects(this.solidMeshes(), false).find((intersection) => this.passesClip(intersection.point));
    if (!hit) { if (!immediate) position.y -= Math.min(6 * delta, 0.5); return; }
    const target = hit.point.y + EYE_HEIGHT;
    position.y = immediate ? target : approach(position.y, target, 14, delta);
  }

  /** Blocks horizontal movement against walls (rays along the movement only: the camera can always back away). */
  private collide(from: THREE.Vector3, move: THREE.Vector3): THREE.Vector3 {
    const length = move.length();
    if (length < 1e-6) return move;
    const solids = this.solidMeshes();
    // Rays test both faces: single-sided meshes (door frames, panels) otherwise block in one direction only.
    const materials = this.batches.map((batch) => batch.mesh.material as THREE.Material);
    const sides = materials.map((material) => material.side);
    for (const material of materials) material.side = THREE.DoubleSide;
    const blocked = (direction: THREE.Vector3, distance: number) => {
      for (const height of [0, -0.9]) {
        this.raycaster.set(new THREE.Vector3(from.x, from.y + height, from.z), direction);
        this.raycaster.far = distance + 0.3;
        if (this.raycaster.intersectObjects(solids, false).some((hit) => this.passesClip(hit.point))) return true;
      }
      return false;
    };
    try {
      if (!blocked(move.clone().normalize(), length)) return move;
      // Slide along the axes that are free.
      const result = new THREE.Vector3();
      for (const axis of [new THREE.Vector3(move.x, 0, 0), new THREE.Vector3(0, 0, move.z)]) {
        const axisLength = axis.length();
        if (axisLength > 1e-6 && !blocked(axis.clone().normalize(), axisLength)) result.add(axis);
      }
      result.y = move.y;
      return result;
    } finally {
      materials.forEach((material, index) => { material.side = sides[index]!; });
    }
  }

  // ── Input ─────────────────────────────────────────────────────────────────────────────────

  private listeners: Array<[EventTarget, string, EventListener, AddEventListenerOptions | undefined]> = [];
  private listen<K extends keyof HTMLElementEventMap>(target: EventTarget, type: K | string, listener: (event: HTMLElementEventMap[K]) => void, options?: AddEventListenerOptions) {
    target.addEventListener(type, listener as EventListener, options);
    this.listeners.push([target, type, listener as EventListener, options]);
  }

  private actionsFor(code: string): ViewerAction[] {
    return (Object.entries(this.settings.bindings) as Array<[ViewerAction, string[]]>).filter(([, codes]) => codes.includes(code)).map(([action]) => action);
  }

  private isLocked(): boolean { return document.pointerLockElement === this.renderer.domElement; }

  private active(): boolean {
    return this.isLocked() || this.container.contains(document.activeElement);
  }

  private bindInput() {
    const canvas = this.renderer.domElement;
    const ignoreTarget = (event: Event) => event.target instanceof HTMLElement && (event.target.isContentEditable || ["INPUT", "SELECT", "TEXTAREA", "BUTTON"].includes(event.target.tagName));
    this.listen(window, "keydown", (event: KeyboardEvent) => {
      if (!this.active() || ignoreTarget(event)) return;
      const actions = this.actionsFor(event.code);
      if (!actions.length) return;
      // Prevent page scrolling / browser shortcuts only for keys the viewer uses.
      if (event.code !== "Escape") event.preventDefault();
      this.pressedCodes.add(event.code);
      for (const action of actions) this.trigger(action, !event.repeat);
    });
    this.listen(window, "keyup", (event: KeyboardEvent) => {
      this.pressedCodes.delete(event.code);
      for (const action of this.actionsFor(event.code)) this.held.delete(action);
    });
    this.listen(window, "blur", () => { this.held.clear(); this.pressedCodes.clear(); });
    this.listen(document, "pointerlockchange", () => {
      const locked = this.isLocked();
      if (!locked) this.held.clear();
      this.callbacks.onPointerLock(locked);
    });
    this.listen(canvas, "wheel", (event: WheelEvent) => {
      event.preventDefault();
      if (this.mode === "2d") {
        this.zoom2d(event.deltaY > 0 ? 1.15 : 1 / 1.15, event.clientX, event.clientY);
        return;
      }
      for (const action of this.actionsFor(event.deltaY < 0 ? "WheelUp" : "WheelDown")) this.trigger(action, true);
    }, { passive: false });
    this.listen(canvas, "contextmenu", (event: Event) => event.preventDefault());
    this.listen(canvas, "pointerdown", (event: PointerEvent) => {
      canvas.focus({ preventScroll: true });
      if (event.pointerType === "touch") { this.touches.set(event.pointerId, { x: event.clientX, y: event.clientY }); canvas.setPointerCapture(event.pointerId); return; }
      if (this.tool && event.button === 0 && !this.isLocked() && this.tool.onDragStart?.(event.clientX, event.clientY)) {
        this.toolDragging = true;
        canvas.setPointerCapture(event.pointerId);
        return;
      }
      for (const action of this.actionsFor(`Mouse${event.button}`)) this.trigger(action, true);
      if (this.isLocked()) return;
      this.dragging = { x: event.clientX, y: event.clientY, button: event.button, moved: false };
      canvas.setPointerCapture(event.pointerId);
    });
    this.listen(canvas, "pointermove", (event: PointerEvent) => {
      if (event.pointerType === "touch") { this.touchMoveEvent(event); return; }
      if (this.toolDragging) { this.tool?.onDrag?.(this.surfacePoint(event.clientX, event.clientY)); return; }
      if (this.isLocked()) { this.look(event.movementX, event.movementY); return; }
      if (!this.dragging) return;
      const dx = event.clientX - this.dragging.x;
      const dy = event.clientY - this.dragging.y;
      if (Math.abs(dx) + Math.abs(dy) > 3) this.dragging.moved = true;
      this.dragging.x = event.clientX;
      this.dragging.y = event.clientY;
      if (this.mode === "2d") this.pan2d(dx, dy);
      else this.look(dx, dy);
    });
    this.listen(canvas, "pointerup", (event: PointerEvent) => {
      for (const action of this.actionsFor(`Mouse${event.button}`)) this.held.delete(action);
      if (this.toolDragging) { this.toolDragging = false; this.tool?.onDragEnd?.(); return; }
      if (event.pointerType === "touch") {
        const start = this.touches.get(event.pointerId);
        this.touches.delete(event.pointerId);
        this.touchMove = { forward: 0, strafe: 0 };
        if (start && this.touches.size === 0 && !this.touchDragged) {
          if (this.tool) this.tool.onClick(this.surfacePoint(event.clientX, event.clientY), event);
          else this.select(this.pick(event.clientX, event.clientY));
        }
        if (this.touches.size === 0) this.touchDragged = false;
        return;
      }
      const drag = this.dragging;
      this.dragging = null;
      if (!drag || drag.moved || drag.button !== 0) return;
      if (this.tool) { this.tool.onClick(this.surfacePoint(event.clientX, event.clientY), event); return; }
      // A click selects (or clears the selection); the mouse is captured with the « captureMouse » key only.
      this.select(this.pick(event.clientX, event.clientY));
    });
    this.listen(canvas, "pointercancel", (event: PointerEvent) => { this.touches.delete(event.pointerId); this.dragging = null; this.touchMove = { forward: 0, strafe: 0 }; });
  }

  private touchDragged = false;
  private pinchDistance = 0;

  private touchMoveEvent(event: PointerEvent) {
    const previous = this.touches.get(event.pointerId);
    if (!previous) return;
    const dx = event.clientX - previous.x;
    const dy = event.clientY - previous.y;
    if (Math.abs(dx) + Math.abs(dy) > 2) this.touchDragged = true;
    this.touches.set(event.pointerId, { x: event.clientX, y: event.clientY });
    const points = [...this.touches.values()];
    if (points.length === 1) {
      if (this.mode === "2d") this.pan2d(dx, dy); else this.look(dx * 1.4, dy * 1.4);
      return;
    }
    if (points.length >= 2) {
      const [a, b] = points as [{ x: number; y: number }, { x: number; y: number }];
      const distance = Math.hypot(a.x - b.x, a.y - b.y);
      if (this.pinchDistance && this.mode === "2d") this.zoom2d(this.pinchDistance / distance, (a.x + b.x) / 2, (a.y + b.y) / 2);
      else if (this.pinchDistance) {
        // Two fingers in 3D: spread / pinch moves forward / back, sliding together strafes.
        this.touchMove = { forward: THREE.MathUtils.clamp((distance - this.pinchDistance) * 0.6, -1, 1), strafe: THREE.MathUtils.clamp(dx * 0.08, -1, 1) };
      }
      this.pinchDistance = distance;
    }
    if (this.touches.size < 2) this.pinchDistance = 0;
  }

  private trigger(action: ViewerAction, firstPress: boolean) {
    // Walk mode on the navigation grid: the « up » key vaults / interacts (no flying).
    if (action === "up" && this.mode === "3d" && this.settings.cameraMode === "walk" && this.walk) {
      if (firstPress) this.interact();
      return;
    }
    if (HELD_ACTIONS.includes(action)) { this.held.add(action); return; }
    if (!firstPress) return;
    switch (action) {
      case "captureMouse":
        if (this.isLocked()) document.exitPointerLock?.();
        else this.lockPointer();
        return;
      case "speedUp":
      case "speedDown":
        this.speed = stepSpeed(this.speed, action === "speedUp" ? 1 : -1, this.settings);
        this.callbacks.onSpeed(this.speed);
        return;
      case "release":
        document.exitPointerLock?.();
        return;
      default:
        this.callbacks.onAction(action);
    }
  }

  private look(dx: number, dy: number) {
    if (this.mode === "2d") return;
    const factor = 0.0022 * this.settings.sensitivity;
    this.yaw -= dx * factor;
    this.pitch -= dy * factor * (this.settings.invertY ? -1 : 1);
    this.pitch = THREE.MathUtils.clamp(this.pitch, -Math.PI / 2 + 0.01, Math.PI / 2 - 0.01);
  }

  private pan2d(dx: number, dy: number) {
    const metresPerPixel = (this.orthoHalfHeight * 2) / (this.container.clientHeight || 1);
    this.orthographic.position.x -= dx * metresPerPixel;
    this.orthographic.position.z -= dy * metresPerPixel;
    this.updateOrthographic();
  }

  zoom2d(factor: number, clientX?: number, clientY?: number) {
    const rect = this.renderer.domElement.getBoundingClientRect();
    const before = this.orthoHalfHeight;
    this.orthoHalfHeight = THREE.MathUtils.clamp(this.orthoHalfHeight * factor, 3, 600);
    if (clientX !== undefined && clientY !== undefined) {
      // Keep the point under the cursor fixed while zooming.
      const nx = (clientX - rect.left) / rect.width - 0.5;
      const ny = (clientY - rect.top) / rect.height - 0.5;
      const change = before - this.orthoHalfHeight;
      this.orthographic.position.x += nx * 2 * change * this.aspect();
      this.orthographic.position.z += ny * 2 * change;
    }
    this.updateOrthographic();
  }

  // ── Frame loop ────────────────────────────────────────────────────────────────────────────

  private frame() {
    this.clock.update();
    const delta = Math.min(this.clock.getDelta(), 0.1);
    if (this.mode === "3d") this.move(delta);
    this.cullTimer += delta;
    if (this.cullTimer > 0.15) { this.cullTimer = 0; this.cullAndLod(); }
    const camera = this.camera();
    // « Ambiance » fog thins out with altitude so that the aerial view still shows the whole map.
    if (this.scene.fog instanceof THREE.FogExp2) this.scene.fog.density = 0.012 * Math.min(1, 25 / Math.max(25, this.perspective.position.y - this.bounds.min.y));
    this.renderer.render(this.scene, camera);
    this.frames += 1;
    this.frameTime += delta;
    this.statsTimer += delta;
    if (this.statsTimer >= 0.5) {
      const fps = this.frames / this.frameTime;
      this.callbacks.onStats({
        fps, frameMs: (this.frameTime / this.frames) * 1000,
        drawCalls: this.renderer.info.render.calls, triangles: this.renderer.info.render.triangles,
        visibleInstances: this.visibleInstances, geometries: this.renderer.info.memory.geometries, textures: this.renderer.info.memory.textures,
        quality: this.quality, downloadedBytes: this.downloaded,
      });
      this.callbacks.onCompass(THREE.MathUtils.radToDeg(this.mode === "2d" ? 0 : -this.yaw));
      this.autoQuality(fps);
      this.frames = 0; this.frameTime = 0; this.statsTimer = 0;
    }
  }

  private autoQuality(fps: number) {
    if (this.settings.quality !== "auto" || !this.document || performance.now() > this.autoUntil || document.hidden) return;
    this.autoSamples.push(fps);
    if (this.autoSamples.length < 6) return;
    const average = this.autoSamples.reduce((sum, value) => sum + value, 0) / this.autoSamples.length;
    this.autoSamples = [];
    const next = nextAutoQuality(this.quality, average);
    if (next !== this.quality) this.applyQuality(next);
  }

  private move(delta: number) {
    const held = this.held;
    const input = new THREE.Vector3(
      (held.has("right") ? 1 : 0) - (held.has("left") ? 1 : 0) + this.touchMove.strafe,
      (held.has("up") ? 1 : 0) - (held.has("down") ? 1 : 0),
      (held.has("back") ? 1 : 0) - (held.has("forward") ? 1 : 0) - this.touchMove.forward,
    );
    const walk = this.settings.cameraMode === "walk";
    if (walk && this.walk) {
      this.moveWalker(delta, input);
      this.perspective.rotation.set(this.pitch, this.yaw, 0, "YXZ");
      return;
    }
    const speed = Math.min(this.speed * (held.has("boost") ? this.settings.boostMultiplier : 1) * (held.has("slow") ? 0.3 : 1), this.settings.maxSpeed * this.settings.boostMultiplier);
    const rotation = new THREE.Euler(walk ? 0 : this.pitch, this.yaw, 0, "YXZ");
    const horizontal = new THREE.Vector3(input.x, 0, input.z);
    if (horizontal.lengthSq() > 1) horizontal.normalize();
    const target = horizontal.applyEuler(rotation).multiplyScalar(speed);
    if (!walk) target.y += input.y * speed;
    for (const axis of ["x", "y", "z"] as const) this.velocity[axis] = approach(this.velocity[axis], target[axis], this.settings.acceleration, delta);
    let step = this.velocity.clone().multiplyScalar(delta);
    if (this.settings.collisions || walk) step = this.collide(this.perspective.position, step);
    this.perspective.position.add(step);
    if (walk) this.snapToGround(false, delta);
    this.perspective.rotation.set(this.pitch, this.yaw, 0, "YXZ");
  }

  // ── Size, fullscreen, disposal ────────────────────────────────────────────────────────────

  private aspect(): number { return (this.container.clientWidth || 1) / (this.container.clientHeight || 1); }

  private resize() {
    const width = this.container.clientWidth || 1;
    const height = this.container.clientHeight || 1;
    this.renderer.setSize(width, height, false);
    this.perspective.aspect = width / height;
    this.perspective.updateProjectionMatrix();
    this.updateOrthographic();
    this.analysis.setResolution(width, height);
    if (this.markers) this.updateMarkers();
  }

  lockPointer() { if (this.mode === "3d") void this.renderer.domElement.requestPointerLock?.()?.catch?.(() => undefined); }

  dispose() {
    this.disposed = true;
    this.abort.abort();
    this.renderer.setAnimationLoop(null);
    this.resizeObserver.disconnect();
    this.clock.dispose();
    for (const [target, type, listener, options] of this.listeners) target.removeEventListener(type, listener, options);
    if (this.isLocked()) document.exitPointerLock();
    for (const batch of this.batches) { batch.mesh.dispose(); batch.textured.dispose(); batch.plain.dispose(); }
    for (const texture of this.textures.values()) { texture.dispose(); (texture.image as ImageBitmap | undefined)?.close?.(); }
    this.textures.clear();
    if (this.aura) { this.aura.dispose(); (this.aura.material as THREE.Material).dispose(); }
    this.analysis.dispose();
    if (this.markers) { this.markers.geometry.dispose(); (this.markers.material as THREE.Material).dispose(); }
    if (this.selection) { this.selection.geometry.dispose(); (this.selection.material as THREE.Material).dispose(); }
    this.batches = [];
    this.tracked = [];
    this.renderer.dispose();
    this.renderer.forceContextLoss();
    this.renderer.domElement.remove();
  }
}

function createMaterial(definition: SceneDocument["materials"][number] | undefined, foliage: boolean): THREE.MeshStandardMaterial {
  const color = definition?.color;
  const material = new THREE.MeshStandardMaterial({
    name: definition?.name ?? "default",
    color: color && color.length >= 3 ? new THREE.Color(color[0] ?? 0.6, color[1] ?? 0.6, color[2] ?? 0.6) : new THREE.Color(0.62, 0.6, 0.57),
    roughness: 1,
    metalness: 0,
    side: definition?.alphaTest || foliage ? THREE.DoubleSide : THREE.FrontSide,
    alphaTest: definition?.alphaTest ?? 0,
    transparent: Boolean(definition?.transparent),
    depthWrite: !definition?.transparent,
  });
  // Unreal normal maps use the DirectX convention (green pointing down).
  material.normalScale.set(1, -1);
  if (definition?.emissiveColor && definition.emissiveColor.length >= 3) material.emissive.setRGB(definition.emissiveColor[0]!, definition.emissiveColor[1]!, definition.emissiveColor[2]!);
  return material;
}

/** Deterministic pseudo-random value in [0, 1) for foliage thinning. */
function hash01(value: number): number {
  let x = Math.imul(value ^ 0x9e3779b9, 0x85ebca6b);
  x ^= x >>> 13;
  x = Math.imul(x, 0xc2b2ae35);
  x ^= x >>> 16;
  return (x >>> 0) / 4294967296;
}

function isAbort(error: unknown): boolean { return error instanceof DOMException && error.name === "AbortError"; }
