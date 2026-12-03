import type { AnalysisOverlay } from "../../../app/map-viewer/analysis-overlay.js";
import type { MapEngine, ToolHandler, ViewMode } from "../../../app/map-viewer/engine.js";
import type { SceneDocument } from "../../../app/map-viewer/scene-types.js";
import type { AnalysisClient } from "../../../app/map-analysis/client.js";
import type { ReadyMessage } from "../../../app/map-analysis/protocol.js";
import type { KillerChoice } from "../../../services/map-analysis/profiles.js";
import type { Scenario } from "../../../services/map-analysis/scenario.js";

export interface KillerInfo extends KillerChoice {
  /** Terror radius (m) from the registry, null when unknown. */
  terrorRadius: number | null;
}

/** Everything an analysis tool needs; tools re-run their computations when `revision` changes. */
export interface ToolContext {
  client: AnalysisClient;
  engine: MapEngine;
  ready: ReadyMessage;
  scene: SceneDocument;
  scenario: Scenario;
  setScenario: (next: Scenario) => void;
  killer: KillerInfo;
  killers: KillerInfo[];
  setOverlay: (overlay: AnalysisOverlay | null) => void;
  setHandler: (handler: ToolHandler | null) => void;
  mode: ViewMode;
  revision: number;
  colors: Record<string, string>;
  seed: number;
  mapLabel: string;
  gameVersion: string;
  /** Perk effects applied / not applied (conditions) / names not found, for the scenario editor. */
  perkReport: { applied: string[]; notApplied: string[]; unknown: string[] } | null;
}

export const PROFILE_LABELS = { survivor: "Survivant", killer: "Tueur", carrier: "Tueur portant un survivant" } as const;
export const PROFILE_COLORS = { survivor: "#38d996", killer: "#ff5a5a", carrier: "#ffb02e" } as const;

/** Nearest point (screen distance) among scene points, for dragging handles. */
export function nearestOnScreen(engine: MapEngine, points: readonly (readonly number[])[], clientX: number, clientY: number, maxPixels = 14): number {
  const canvas = engine.renderer.domElement.getBoundingClientRect();
  let best = -1;
  let bestDistance = maxPixels;
  points.forEach((point, index) => {
    const screen = engine.projectToScreen(point);
    if (!screen) return;
    const distance = Math.hypot(canvas.left + screen.x - clientX, canvas.top + screen.y - clientY);
    if (distance < bestDistance) { bestDistance = distance; best = index; }
  });
  return best;
}
