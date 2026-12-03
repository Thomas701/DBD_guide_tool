/** Messages between the viewer and the analysis worker. */
import type { KillerChoice, NavLayerId } from "../../services/map-analysis/profiles.js";
import type { ScenarioModifiers } from "../../services/map-analysis/session.js";
import type { NavMeta, Scenario } from "../../services/map-analysis/scenario.js";
import type { SceneSummary } from "../../services/map-analysis/session.js";

export interface InitMessage {
  type: "init";
  navUrl: string;
  metaUrl: string;
  visUrl: string;
  scene: SceneSummary;
  killer: KillerChoice;
}

export interface ScenarioMessage {
  type: "scenario";
  scenario: Scenario;
  killer: KillerChoice;
  modifiers?: ScenarioModifiers;
}

export interface RequestMessage {
  type: "request";
  id: number;
  op: string;
  args: unknown;
}

export type WorkerInbound = InitMessage | ScenarioMessage | RequestMessage;

export interface LayerGeometry {
  positions: Float32Array;
  walkable: Uint8Array;
}

export interface ReadyMessage {
  type: "ready";
  meta: NavMeta;
  layers: Record<NavLayerId, LayerGeometry>;
  seconds: number;
}

export interface ResultMessage {
  type: "result";
  id: number;
  ok: boolean;
  value?: unknown;
  error?: string;
  ms: number;
}

export interface StatusMessage {
  type: "status";
  phase: "loading" | "visibility" | "error";
  detail: string;
}

export type WorkerOutbound = ReadyMessage | ResultMessage | StatusMessage;
