import { useEffect, useRef, useState, type ComponentType } from "react";
import type { AnalysisOverlay, OverlayMarker } from "../../../app/map-viewer/analysis-overlay.js";
import type { MapEngine, ToolHandler, ViewMode } from "../../../app/map-viewer/engine.js";
import type { SceneDocument, SelectedItem } from "../../../app/map-viewer/scene-types.js";
import { gameConstant, GAME_CONSTANTS_VERSION } from "../../../data/game-constants.js";
import { effectiveState } from "../../../services/map-analysis/scenario.js";
import type { MapEntry, MapVariant } from "../../../services/map-catalog.js";
import { mapDisplayName } from "../../../services/map-catalog.js";
import type { MapSession } from "../useMapSession.js";
import type { ToolContext } from "./context.js";
import { MeasureTool } from "./MeasureTool.js";
import { RangeTool } from "./RangeTool.js";
import { ScenarioEditor } from "./ScenarioEditor.js";
import { SightTool } from "./SightTool.js";
import { ANALYSIS_TOOLS } from "./tools.js";

export type { PerkReport } from "../useMapSession.js";

export type ToolCategory = "measures" | "survivor" | "killer" | "scenario" | "statistics";

export interface ToolDefinition {
  id: string;
  category: ToolCategory;
  label: string;
  description: string;
  component: ComponentType<{ context: ToolContext; selected: SelectedItem | null }>;
}

const CATEGORIES: { id: ToolCategory; label: string; icon: string; hint: string }[] = [
  { id: "measures", label: "Mesures", icon: "📏", hint: "Distances, temps de trajet et portées" },
  { id: "survivor", label: "Survivant", icon: "🏃", hint: "Lignes de vue, chases, loops, zones à risque" },
  { id: "killer", label: "Tueur", icon: "🔪", hint: "Patrouille, cave, pouvoirs" },
  { id: "scenario", label: "Scénario", icon: "⚙", hint: "États des objets, personnages, compétences" },
  { id: "statistics", label: "Statistiques", icon: "📊", hint: "Analyse et comparaison des maps" },
];

const BASE_TOOLS: ToolDefinition[] = [
  { id: "ruler", category: "measures", label: "Règle", description: "Cliquez des points sur la map : distances horizontale, 3D, hauteur, chemins réels du survivant ou du tueur, superficie et périmètre.", component: MeasureTool },
  { id: "range", category: "measures", label: "Portées", description: "Zone atteignable autour d'un point : géométrique, en distance ou temps de trajet, ou avec ligne de vue.", component: RangeTool },
  { id: "sight", category: "survivor", label: "Lignes de vue", description: "Zones visibles et masquées depuis un point, comparaison de deux points.", component: SightTool },
  { id: "scenario", category: "scenario", label: "Édition de scénario", description: "États des palettes, fenêtres, générateurs, crochets ; personnages et compétences ; partage par lien.", component: ScenarioEditor },
];

const PREFERENCE_KEY = "dbd-build-tool.map-analysis-tool";

function storedTool(): string {
  try { return localStorage.getItem(PREFERENCE_KEY) ?? "ruler"; } catch { return "ruler"; }
}

export function AnalysisPanel({ engine, scene, map, variant, mode, selected, colors, session, onClose }: {
  engine: MapEngine; scene: SceneDocument; map: MapEntry; variant: MapVariant; mode: ViewMode; selected: SelectedItem | null; colors: Record<string, string>;
  session: MapSession; onClose: () => void;
}) {
  const { client, ready, status, error, scenario, setScenario, killer, killers, perkReport, revision } = session;
  const tools = [...BASE_TOOLS, ...ANALYSIS_TOOLS];
  const [toolId, setToolId] = useState(() => { const id = storedTool(); return tools.some((tool) => tool.id === id) ? id : "ruler"; });
  const active = tools.find((tool) => tool.id === toolId) ?? tools[0]!;
  const [category, setCategory] = useState<ToolCategory>(active.category);
  const [collapsed, setCollapsed] = useState(false);
  const toolOverlay = useRef<AnalysisOverlay | null>(null);
  const [overlayVersion, setOverlayVersion] = useState(0);

  const chooseTool = (id: string) => {
    setToolId(id);
    try { localStorage.setItem(PREFERENCE_KEY, id); } catch { /* stockage indisponible */ }
  };

  // Closing the panel removes its drawing and its click handler.
  useEffect(() => () => { engine.setAnalysisOverlay(null); engine.setToolHandler(null); }, [engine]);

  // Overlay = active tool's drawing + characters of the scenario.
  useEffect(() => {
    const markers: OverlayMarker[] = [];
    if (scenario.survivor.position) markers.push({ position: scenario.survivor.position, color: "#38d996", radius: gameConstant("navigation.survivor_radius") * 100, height: gameConstant("navigation.survivor_half_height") * 200, onTop: true });
    if (scenario.killer.position) markers.push({ position: scenario.killer.position, color: "#ff4d4d", radius: gameConstant("navigation.killer_radius") * 100, height: gameConstant("navigation.killer_half_height") * 200, onTop: true });
    const tool = toolOverlay.current;
    engine.setAnalysisOverlay({ ...(tool ?? {}), markers: [...(tool?.markers ?? []), ...markers] });
  }, [overlayVersion, scenario, engine]);

  const context: ToolContext | null = client && ready ? {
    client, engine, ready, scene, scenario, setScenario, killer, killers,
    setOverlay: (overlay) => { toolOverlay.current = overlay; setOverlayVersion((value) => value + 1); },
    setHandler: (handler: ToolHandler | null) => engine.setToolHandler(handler),
    mode, revision, colors, seed: variant.seed, mapLabel: mapDisplayName(map), gameVersion: GAME_CONSTANTS_VERSION, perkReport,
  } : null;

  // Changing tool clears the previous tool's drawing and click handler.
  useEffect(() => { toolOverlay.current = null; setOverlayVersion((value) => value + 1); engine.setToolHandler(null); }, [toolId]);

  const changed = Object.keys(scenario.objects).length;
  const added = scenario.addedPotential.length;
  const dropped = scene.objects.filter((object) => object.category === "pallet" && effectiveState(scenario, object) === "dropped").length;
  const summary = [
    `Tueur : ${killer.label}`,
    dropped ? `${dropped} palette${dropped > 1 ? "s" : ""} tombée${dropped > 1 ? "s" : ""}` : null,
    changed ? `${changed} objet${changed > 1 ? "s" : ""} modifié${changed > 1 ? "s" : ""}` : null,
    added ? `${added} objet${added > 1 ? "s" : ""} hypothétique${added > 1 ? "s" : ""}` : null,
    scenario.mode !== "custom" ? `mode ${scenario.mode === "favorable" ? "favorable" : "prudent"}` : null,
  ].filter(Boolean).join(" · ");

  const Tool = active.component;
  const inCategory = tools.filter((tool) => tool.category === category);
  return <section className={`map-panel map-analysis${collapsed ? " collapsed" : ""}`} aria-label="Analyse stratégique">
    <header className="map-analysis-header">
      <button type="button" className="map-legend-toggle" aria-expanded={!collapsed} onClick={() => setCollapsed(!collapsed)} title={collapsed ? "Déplier le panneau" : "Replier le panneau"}>{collapsed ? "▸" : "▾"} <strong>Analyse</strong></button>
      <span className="map-analysis-scope" title="Données utilisées">{mapDisplayName(map)} · graine {variant.seed} · v{GAME_CONSTANTS_VERSION}</span>
      <button type="button" className="map-icon-button" onClick={onClose} aria-label="Fermer l'analyse">✕</button>
    </header>
    {collapsed ? <p className="map-analysis-collapsed">{active.label}</p> : <>
      <nav className="map-analysis-tabs" aria-label="Catégories d'outils">
        {CATEGORIES.map((item) => {
          const available = tools.filter((tool) => tool.category === item.id);
          if (!available.length) return null;
          return <button key={item.id} type="button" aria-pressed={category === item.id} title={item.hint} onClick={() => { setCategory(item.id); if (active.category !== item.id) chooseTool(available[0]!.id); }}>
            <span aria-hidden="true">{item.icon}</span>{item.label}
          </button>;
        })}
      </nav>
      {inCategory.length > 1 ? <div className="map-analysis-toollist" role="group" aria-label="Outils">
        {inCategory.map((tool) => <button key={tool.id} type="button" aria-pressed={tool.id === active.id} onClick={() => chooseTool(tool.id)}>{tool.label}</button>)}
      </div> : null}
      <p className="map-analysis-description"><strong>{active.label}</strong> · {active.description}</p>
      {error ? <p className="map-analysis-error" role="alert">{error}</p>
        : !context ? <p className="map-analysis-loading" role="status"><span className="map-spinner" aria-hidden="true" />{status}</p>
        : <div className="map-analysis-body"><Tool key={active.id} context={context} selected={selected} /></div>}
      <footer className="map-analysis-summary">
        <span title="Scénario utilisé par tous les outils">{summary}</span>
        {active.id !== "scenario" ? <button type="button" className="map-link" onClick={() => { setCategory("scenario"); chooseTool("scenario"); }}>Modifier</button> : null}
      </footer>
    </>}
  </section>;
}
