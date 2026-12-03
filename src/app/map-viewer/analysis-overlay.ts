/**
 * Overlay of the analysis tools, drawn in the scene frame (cm, Z up) inside the engine's root group:
 * per-node colour fields (heat maps, ranges, visibility), paths and rulers (screen-space wide lines), markers,
 * circles. Everything can be drawn on top of the geometry (through walls) or depth-tested.
 */
import * as THREE from "three";
import { Line2 } from "three/addons/lines/Line2.js";
import { LineGeometry } from "three/addons/lines/LineGeometry.js";
import { LineMaterial } from "three/addons/lines/LineMaterial.js";

export interface OverlayField {
  positions: Float32Array;
  /** RGBA per point (0–255). */
  colors: Uint8Array;
  /** Square side in cm (grid cell size). */
  size: number;
  /** Height above the floor (cm). */
  lift?: number;
  onTop?: boolean;
}

export interface OverlayLine {
  points: readonly (readonly number[])[];
  color: string;
  /** Width in pixels. */
  width: number;
  dashed?: boolean;
  onTop?: boolean;
  lift?: number;
  opacity?: number;
}

export interface OverlayMarker {
  position: readonly number[];
  color: string;
  /** Radius (cm). */
  radius: number;
  /** Capsule height (cm), 0 for a disc. */
  height?: number;
  onTop?: boolean;
}

export interface OverlayCircle {
  centre: readonly number[];
  radius: number;
  color: string;
  width: number;
  onTop?: boolean;
}

export interface AnalysisOverlay {
  field?: OverlayField | null;
  lines?: OverlayLine[];
  markers?: OverlayMarker[];
  circles?: OverlayCircle[];
}

const FIELD_VERTEX = /* glsl */ `
  attribute vec4 color;
  uniform float size;
  uniform float halfHeight;
  uniform float lift;
  varying vec4 vColor;
  #include <clipping_planes_pars_vertex>
  void main() {
    vec3 transformed = position + vec3(0.0, 0.0, lift);
    vec4 mvPosition = modelViewMatrix * vec4(transformed, 1.0);
    gl_Position = projectionMatrix * mvPosition;
    // World size of a cell (the root group scales cm to m) projected to pixels.
    float worldSize = size * length(modelMatrix[0].xyz);
    bool ortho = projectionMatrix[3][3] == 1.0;
    gl_PointSize = max(1.0, worldSize * projectionMatrix[1][1] * halfHeight / (ortho ? 1.0 : -mvPosition.z) * 1.08);
    vColor = color;
    #include <clipping_planes_vertex>
  }
`;

const FIELD_FRAGMENT = /* glsl */ `
  varying vec4 vColor;
  #include <clipping_planes_pars_fragment>
  void main() {
    #include <clipping_planes_fragment>
    if (vColor.a < 0.01) discard;
    gl_FragColor = vColor;
  }
`;

export class AnalysisOverlayLayer {
  readonly group = new THREE.Group();
  private resolution = new THREE.Vector2(1, 1);
  private lineMaterials: LineMaterial[] = [];
  private fieldMaterial: THREE.ShaderMaterial | null = null;

  constructor(parent: THREE.Object3D) {
    this.group.name = "analysis-overlay";
    parent.add(this.group);
  }

  setResolution(width: number, height: number): void {
    this.resolution.set(width, height);
    for (const material of this.lineMaterials) material.resolution.copy(this.resolution);
    if (this.fieldMaterial) this.fieldMaterial.uniforms.halfHeight!.value = height / 2;
  }

  clear(): void {
    for (const child of [...this.group.children]) {
      this.group.remove(child);
      child.traverse((object) => {
        const mesh = object as THREE.Mesh;
        mesh.geometry?.dispose?.();
        const material = mesh.material as THREE.Material | THREE.Material[] | undefined;
        if (Array.isArray(material)) material.forEach((item) => item.dispose()); else material?.dispose?.();
      });
    }
    this.lineMaterials = [];
    this.fieldMaterial = null;
  }

  set(overlay: AnalysisOverlay | null): void {
    this.clear();
    if (!overlay) return;
    if (overlay.field && overlay.field.positions.length) this.addField(overlay.field);
    for (const line of overlay.lines ?? []) this.addLine(line);
    for (const circle of overlay.circles ?? []) this.addCircle(circle);
    for (const marker of overlay.markers ?? []) this.addMarker(marker);
  }

  private addField(field: OverlayField): void {
    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute("position", new THREE.BufferAttribute(field.positions, 3));
    geometry.setAttribute("color", new THREE.BufferAttribute(field.colors, 4, true));
    const material = new THREE.ShaderMaterial({
      vertexShader: FIELD_VERTEX,
      fragmentShader: FIELD_FRAGMENT,
      uniforms: { size: { value: field.size }, halfHeight: { value: this.resolution.y / 2 }, lift: { value: field.lift ?? 6 } },
      transparent: true,
      depthWrite: false,
      depthTest: !field.onTop,
      clipping: true,
    });
    this.fieldMaterial = material;
    const points = new THREE.Points(geometry, material);
    points.frustumCulled = false;
    points.renderOrder = 20;
    this.group.add(points);
  }

  private addLine(line: OverlayLine): void {
    if (line.points.length < 2) return;
    const lift = line.lift ?? 25;
    const positions: number[] = [];
    for (const point of line.points) positions.push(point[0]!, point[1]!, (point[2] ?? 0) + lift);
    const geometry = new LineGeometry();
    geometry.setPositions(positions);
    const material = new LineMaterial({
      color: new THREE.Color(line.color).getHex(),
      linewidth: line.width,
      dashed: Boolean(line.dashed),
      dashSize: 40,
      gapSize: 25,
      transparent: true,
      opacity: line.opacity ?? 1,
      depthTest: !line.onTop,
      depthWrite: false,
      clipping: true,
    });
    material.resolution.copy(this.resolution);
    this.lineMaterials.push(material);
    const mesh = new Line2(geometry, material);
    if (line.dashed) mesh.computeLineDistances();
    mesh.renderOrder = 30;
    mesh.frustumCulled = false;
    this.group.add(mesh);
  }

  private addCircle(circle: OverlayCircle): void {
    const points: number[][] = [];
    const steps = Math.max(48, Math.min(256, Math.round(circle.radius / 40)));
    for (let step = 0; step <= steps; step += 1) {
      const angle = (step / steps) * Math.PI * 2;
      points.push([circle.centre[0]! + Math.cos(angle) * circle.radius, circle.centre[1]! + Math.sin(angle) * circle.radius, circle.centre[2]!]);
    }
    this.addLine({ points, color: circle.color, width: circle.width, onTop: circle.onTop ?? true, lift: 20 });
  }

  private addMarker(marker: OverlayMarker): void {
    const height = marker.height ?? 0;
    const geometry = height > 0 ? new THREE.CapsuleGeometry(marker.radius, Math.max(1, height - marker.radius * 2), 4, 12) : new THREE.CircleGeometry(marker.radius, 24);
    if (height > 0) geometry.rotateX(Math.PI / 2);
    const material = new THREE.MeshBasicMaterial({ color: new THREE.Color(marker.color), transparent: true, opacity: 0.85, depthTest: !marker.onTop, depthWrite: false, side: THREE.DoubleSide });
    const mesh = new THREE.Mesh(geometry, material);
    mesh.position.set(marker.position[0]!, marker.position[1]!, marker.position[2]! + (height > 0 ? height / 2 : 8));
    mesh.renderOrder = 40;
    this.group.add(mesh);
  }

  dispose(): void {
    this.clear();
    this.group.parent?.remove(this.group);
  }
}
