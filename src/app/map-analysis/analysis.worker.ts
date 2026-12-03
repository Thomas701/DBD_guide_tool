/// <reference lib="webworker" />
/**
 * Analysis worker: loads the navigation data of a variant (nav.bin, nav.json, then vis.bin) and runs every
 * analysis off the main thread so the 3D view keeps its frame rate. One session per worker.
 */
import { decodeNavLayers } from "../../services/map-analysis/nav-format.js";
import type { NavMeta } from "../../services/map-analysis/scenario.js";
import { AnalysisSession } from "../../services/map-analysis/session.js";
import { decodeSpanFields } from "../../services/map-analysis/visibility.js";
import { runOperation } from "../../services/map-analysis/operations.js";
import type { LayerGeometry, WorkerInbound, WorkerOutbound } from "./protocol.js";

declare const self: DedicatedWorkerGlobalScope;

let session: AnalysisSession | null = null;
let visibility: Promise<void> | null = null;
let visUrl = "";

function post(message: WorkerOutbound, transfer: Transferable[] = []): void {
  self.postMessage(message, transfer);
}

/** Downloads a file and gunzips it when it starts with the gzip signature (hosts may already decode it). */
async function fetchBinary(url: string): Promise<Uint8Array> {
  const response = await fetch(url);
  if (!response.ok || /text\/html/.test(response.headers.get("content-type") ?? "")) throw new Error(`${url.split("/").slice(-1)[0]} : HTTP ${response.ok ? 404 : response.status}`);
  const bytes = new Uint8Array(await response.arrayBuffer());
  if (bytes[0] !== 0x1f || bytes[1] !== 0x8b) return bytes;
  const stream = new Blob([bytes]).stream().pipeThrough(new DecompressionStream("gzip"));
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

function loadVisibility(): Promise<void> {
  if (!visibility) {
    post({ type: "status", phase: "visibility", detail: "Chargement des occultants (lignes de vue)…" });
    visibility = fetchBinary(visUrl).then((bytes) => {
      const fields = decodeSpanFields(bytes);
      const opaque = fields.get("opaque");
      if (!opaque || !session) throw new Error("Occultants absents.");
      session.setOccluders(opaque, fields.get("soft") ?? null);
    });
  }
  return visibility;
}

self.onmessage = async (event: MessageEvent<WorkerInbound>) => {
  const message = event.data;
  if (message.type === "init") {
    const started = performance.now();
    try {
      post({ type: "status", phase: "loading", detail: "Chargement de la navigation…" });
      const [bytes, meta] = await Promise.all([fetchBinary(message.navUrl), fetch(message.metaUrl).then((response) => {
        if (!response.ok || /text\/html/.test(response.headers.get("content-type") ?? "")) throw new Error(`nav.json : HTTP ${response.ok ? 404 : response.status}`);
        return response.json() as Promise<NavMeta>;
      })]);
      session = new AnalysisSession(decodeNavLayers(bytes), meta, message.scene, message.killer);
      visUrl = message.visUrl;
      const layers = { survivor: session.layerGeometry("survivor"), killer: session.layerGeometry("killer") } satisfies Record<string, LayerGeometry>;
      // walkable arrays belong to the graphs: copy them before transferring.
      const copies = { survivor: { positions: layers.survivor.positions, walkable: layers.survivor.walkable.slice() }, killer: { positions: layers.killer.positions, walkable: layers.killer.walkable.slice() } };
      post({ type: "ready", meta, layers: copies, seconds: (performance.now() - started) / 1000 }, [copies.survivor.positions.buffer, copies.killer.positions.buffer, copies.survivor.walkable.buffer, copies.killer.walkable.buffer]);
      void loadVisibility().catch((error: unknown) => post({ type: "status", phase: "error", detail: `Lignes de vue indisponibles : ${error instanceof Error ? error.message : String(error)}` }));
    } catch (error) {
      post({ type: "status", phase: "error", detail: error instanceof Error ? error.message : String(error) });
    }
    return;
  }
  if (!session) return;
  if (message.type === "scenario") {
    session.setScenario(message.scenario, message.killer, message.modifiers);
    return;
  }
  const started = performance.now();
  try {
    if (["viewshed", "sight", "range-sight", "loops", "deadZones", "chase"].includes(message.op)) await loadVisibility();
    const { value, transfer } = runOperation(session, message.op, message.args);
    post({ type: "result", id: message.id, ok: true, value, ms: performance.now() - started }, transfer);
  } catch (error) {
    post({ type: "result", id: message.id, ok: false, error: error instanceof Error ? error.message : String(error), ms: performance.now() - started });
  }
};
