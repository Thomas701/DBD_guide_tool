/**
 * State shared by the viewer, the object card, the walk mode and the analysis panel for the open variant:
 * the scenario (object states, characters, perks), the analysis worker (started on demand), the killers of the
 * « Constantes » registry and the perk effects resolved for the worker.
 */
import { useEffect, useMemo, useState } from "react";
import { mapAssetUrl } from "../../app/map-viewer/assets.js";
import type { SceneDocument } from "../../app/map-viewer/scene-types.js";
import { AnalysisClient } from "../../app/map-analysis/client.js";
import type { ReadyMessage } from "../../app/map-analysis/protocol.js";
import { gameConstant, type GameConstantsDocument } from "../../data/game-constants.js";
import { findPerks, resolveModifiers, type PerkRecord } from "../../services/map-analysis/perk-modifiers.js";
import { killerChoices } from "../../services/map-analysis/profiles.js";
import { decodeScenario, defaultScenario, encodeScenario, type Scenario } from "../../services/map-analysis/scenario.js";
import type { MapVariant } from "../../services/map-catalog.js";
import type { KillerInfo } from "./analysis/context.js";

export interface PerkReport { applied: string[]; notApplied: string[]; unknown: string[] }

export interface MapSession {
  scenario: Scenario;
  setScenario: (next: Scenario) => void;
  killers: KillerInfo[];
  killer: KillerInfo;
  client: AnalysisClient | null;
  ready: ReadyMessage | null;
  status: string;
  error: string | null;
  perkReport: PerkReport | null;
  /** Incremented each time the worker received a new scenario: tools recompute. */
  revision: number;
}

function scenarioKey(mapId: string, seed: number) { return `dbd-build-tool.map-scenario.${mapId}.${seed}`; }

function loadScenario(mapId: string, seed: number): Scenario {
  const fromLink = /(?:^|[#&])scenario=([^&]+)/.exec(window.location.hash)?.[1];
  const shared = fromLink ? decodeScenario(fromLink) : null;
  if (shared && shared.mapId === mapId && shared.seed === seed) return shared;
  try {
    const stored = localStorage.getItem(scenarioKey(mapId, seed));
    const parsed = stored ? decodeScenario(stored) : null;
    if (parsed) return parsed;
  } catch { /* stockage indisponible */ }
  return defaultScenario(mapId, seed);
}

/** Names around an object (its spawner, the wall arrangement it depends on, its class), used as structure hints. */
function structureHint(scene: SceneDocument, index: number): string {
  const object = scene.objects[index]!;
  const parts = [object.actorClass];
  for (const point of scene.potential ?? []) {
    if (point.realized !== index) continue;
    parts.push(point.name, ...(point.conditions ?? []).map((condition) => condition.candidate), ...(point.candidates ?? []));
  }
  return parts.filter(Boolean).join(" ");
}

/**
 * @param scene  scene of the variant shown (null while loading); everything is reset when it changes.
 * @param needsWorker  the worker (navigation data) is started only when a feature needs it (analysis, walk mode).
 */
export function useMapSession(scene: SceneDocument | null, variant: MapVariant, needsWorker: boolean): MapSession {
  const [scenario, setScenarioState] = useState<Scenario>(() => defaultScenario(scene?.mapId ?? "", variant.seed));
  const [killers, setKillers] = useState<KillerInfo[]>([]);
  const [client, setClient] = useState<AnalysisClient | null>(null);
  const [ready, setReady] = useState<ReadyMessage | null>(null);
  const [status, setStatus] = useState("Chargement des données de navigation…");
  const [error, setError] = useState<string | null>(null);
  const [perkCatalogue, setPerkCatalogue] = useState<PerkRecord[] | null>(null);
  const [perkReport, setPerkReport] = useState<PerkReport | null>(null);
  const [revision, setRevision] = useState(0);

  // Scenario of the variant (shared link, then local storage, then default).
  useEffect(() => { if (scene) setScenarioState(loadScenario(scene.mapId, scene.seed)); }, [scene]);

  const setScenario = (next: Scenario) => {
    setScenarioState(next);
    try { localStorage.setItem(scenarioKey(next.mapId, next.seed), encodeScenario(next)); } catch { /* quota */ }
  };

  // Killer list (speed, terror radius) from the « Constantes » registry.
  useEffect(() => {
    let cancelled = false;
    void import("../../data/generated/game-constants.json").then((module) => {
      if (cancelled) return;
      const document = module.default as unknown as GameConstantsDocument;
      const radius = new Map(document.constants.filter((constant) => /^killer\.k\d+\.terror_radius$/.test(constant.id)).map((constant) => [constant.id.split(".")[1], typeof constant.value === "number" ? constant.value : null]));
      setKillers(killerChoices(document.constants).map((choice) => ({ ...choice, terrorRadius: radius.get(choice.code) ?? null })));
    });
    return () => { cancelled = true; };
  }, []);

  const killer = useMemo<KillerInfo>(() => killers.find((item) => item.code === scenario.killer.code) ?? killers[0] ?? { code: "k01", label: "Tueur", speed: gameConstant("killer.k01.speed"), terrorRadius: null }, [killers, scenario.killer.code]);

  // Worker life cycle: one per variant, started on demand and kept until the variant changes.
  const started = Boolean(scene && needsWorker);
  const [wanted, setWanted] = useState(false);
  useEffect(() => { if (started) setWanted(true); }, [started]);
  useEffect(() => { setWanted(needsWorker); }, [scene]);
  useEffect(() => {
    if (!scene || !wanted) return;
    // Absolute URLs: the worker would resolve relative ones against its own script location.
    const absolute = (file: string) => new URL(mapAssetUrl(`${variant.path}${file}`) ?? "", window.location.href).href;
    const analysis = new AnalysisClient({
      navUrl: absolute("nav.bin"),
      metaUrl: absolute("nav.json"),
      visUrl: absolute("vis.bin"),
      scene: { objects: scene.objects.map((object, index) => ({ id: object.id, category: object.category, position: object.position, level: object.level, hint: structureHint(scene, index) })), potential: (scene.potential ?? []).map((point) => ({ category: point.category, position: point.position })), levels: scene.levels },
      killer: { code: killer.code, label: killer.label, speed: killer.speed },
    });
    analysis.onStatus = (phase, detail) => { if (phase === "error") setError(detail); else setStatus(detail); };
    setClient(analysis);
    setReady(null);
    setError(null);
    setStatus("Chargement des données de navigation…");
    analysis.whenReady().then((message) => { setReady(message); setStatus(`Navigation prête (${message.seconds.toFixed(1)} s)`); })
      .catch((reason: unknown) => setError(reason instanceof Error && /404/.test(reason.message) ? "Données de navigation absentes pour cette variante (lancer npm run maps:build pour les générer)." : reason instanceof Error ? reason.message : String(reason)));
    return () => { analysis.dispose(); setClient(null); setReady(null); };
  }, [scene, wanted]);

  // Perk databases (killer + survivor), loaded with the worker: the scenario's perks are resolved to their effects.
  useEffect(() => {
    if (!client || perkCatalogue) return;
    let cancelled = false;
    void Promise.all([import("../../data/generated/perks.json"), import("../../data/generated/survivor-perks.json")]).then(([killerPerks, survivorPerks]) => {
      if (cancelled) return;
      const list = (value: unknown): PerkRecord[] => (Array.isArray(value) ? value : (value as { perks?: PerkRecord[] }).perks ?? Object.values(value as object)) as PerkRecord[];
      setPerkCatalogue([...list(killerPerks.default), ...list(survivorPerks.default)]);
    }).catch(() => setPerkCatalogue([]));
    return () => { cancelled = true; };
  }, [client]);

  // Every scenario change (states, killer, perks) is sent to the worker; tools recompute through `revision`.
  useEffect(() => {
    if (!client || !ready) return;
    const chosen = killers.find((item) => item.code === scenario.killer.code) ?? killer;
    let modifiers;
    if (perkCatalogue) {
      const killerPerks = findPerks([...scenario.killer.perks, ...scenario.killer.addons], perkCatalogue.filter((perk) => perk.side === "killer"));
      const survivorPerks = findPerks(scenario.survivor.perks, perkCatalogue.filter((perk) => perk.side === "survivor"));
      const chase = resolveModifiers(killerPerks.perks);
      const carrying = resolveModifiers([...killerPerks.perks, ...survivorPerks.perks], ["carrying_survivor"]);
      const survivor = resolveModifiers(survivorPerks.perks);
      modifiers = { killer: chase, carrying, survivor };
      setPerkReport({
        applied: [...new Set([...chase.applied, ...carrying.applied, ...survivor.applied])],
        notApplied: [...new Set([...chase.notApplied, ...survivor.notApplied].filter((item) => !carrying.applied.some((applied) => item.startsWith(applied))))],
        unknown: [...killerPerks.unknown, ...survivorPerks.unknown],
      });
    }
    client.setScenario(scenario, { code: chosen.code, label: chosen.label, speed: chosen.speed }, modifiers);
    setRevision((value) => value + 1);
  }, [client, ready, scenario, killers, perkCatalogue]);

  return { scenario, setScenario, killers, killer, client, ready, status, error, perkReport, revision };
}
