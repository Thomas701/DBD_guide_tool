/**
 * Main-thread side of the analysis worker. Requests on the same channel replace each other: an answer that
 * arrives after a newer request on its channel is discarded (the user changed a setting meanwhile).
 */
import type { KillerChoice } from "../../services/map-analysis/profiles.js";
import type { Scenario } from "../../services/map-analysis/scenario.js";
import type { SceneSummary, ScenarioModifiers } from "../../services/map-analysis/session.js";
import type { ReadyMessage, WorkerOutbound } from "./protocol.js";

export class StaleResultError extends Error {
  constructor() { super("Résultat remplacé par une demande plus récente."); }
}

interface Pending {
  resolve: (value: unknown) => void;
  reject: (error: Error) => void;
  channel: string;
}

export class AnalysisClient {
  private readonly worker: Worker;
  private nextId = 1;
  private pending = new Map<number, Pending>();
  private latest = new Map<string, number>();
  private readyPromise: Promise<ReadyMessage>;
  onStatus: (phase: string, detail: string) => void = () => undefined;
  /** Last measured duration of each operation (ms), for the diagnostics. */
  readonly timings = new Map<string, number>();

  constructor(init: { navUrl: string; metaUrl: string; visUrl: string; scene: SceneSummary; killer: KillerChoice }) {
    this.worker = new Worker(new URL("./analysis.worker.ts", import.meta.url), { type: "module", name: "analyse-map" });
    this.readyPromise = new Promise((resolve, reject) => {
      this.worker.onmessage = (event: MessageEvent<WorkerOutbound>) => {
        const message = event.data;
        if (message.type === "ready") { resolve(message); return; }
        if (message.type === "status") {
          this.onStatus(message.phase, message.detail);
          if (message.phase === "error" && !this.ready) reject(new Error(message.detail));
          return;
        }
        const pending = this.pending.get(message.id);
        if (!pending) return;
        this.pending.delete(message.id);
        if (this.latest.get(pending.channel) !== message.id) { pending.reject(new StaleResultError()); return; }
        if (message.ok) pending.resolve(message.value);
        else pending.reject(new Error(message.error ?? "Erreur d'analyse."));
      };
      this.worker.onerror = (event) => reject(new Error(event.message || "Le module d'analyse n'a pas pu démarrer."));
    });
    this.readyPromise.then(() => { this.ready = true; }, () => undefined);
    this.worker.postMessage({ type: "init", ...init });
  }

  private ready = false;

  whenReady(): Promise<ReadyMessage> {
    return this.readyPromise;
  }

  setScenario(scenario: Scenario, killer: KillerChoice, modifiers?: ScenarioModifiers): void {
    this.worker.postMessage({ type: "scenario", scenario, killer, ...(modifiers ? { modifiers } : {}) });
  }

  request<T>(op: string, args: unknown, channel = op): Promise<T> {
    const id = this.nextId++;
    this.latest.set(channel, id);
    const started = performance.now();
    return new Promise<T>((resolve, reject) => {
      this.pending.set(id, {
        resolve: (value) => { this.timings.set(op, performance.now() - started); resolve(value as T); },
        reject,
        channel,
      });
      this.worker.postMessage({ type: "request", id, op, args });
    });
  }

  dispose(): void {
    this.worker.terminate();
    for (const pending of this.pending.values()) pending.reject(new StaleResultError());
    this.pending.clear();
  }
}
