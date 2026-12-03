import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { mapAssetsBaseUrl } from "../../app/map-viewer/assets.js";
import { MapEngine, SPAWN_CATEGORIES, type FrameStats, type LayerVisibility, type LoadProgress, type ObjectStyle, type ScaleInfo, type ViewMode } from "../../app/map-viewer/engine.js";
import type { SceneDocument, SelectedItem } from "../../app/map-viewer/scene-types.js";
import { clearVariantCache, prefetchVariant } from "../../app/map-viewer/variant-cache.js";
import { Walker } from "../../services/map-analysis/walker.js";
import type { WalkInteraction } from "../../services/map-analysis/walker.js";
import { gameConstant } from "../../data/game-constants.js";
import type { WalkLayerData } from "../../services/map-analysis/operations.js";
import type { NavLayerId } from "../../services/map-analysis/profiles.js";
import { DEFAULT_STATES, dynamicObstacles, effectiveState, playableGeneratorAdditions, type ObjectState, type Scenario } from "../../services/map-analysis/scenario.js";
import { formatBytes, mapDisplayName, realmName, type MapEntry, type MapVariant } from "../../services/map-catalog.js";
import {
  ACTIONS, keyLabel, LIGHTING_LABELS, MAP_VIEWER_STORAGE_KEY, QUALITY_LABELS, readViewerSettings, WALK_PROFILE_LABELS,
  type LightingMode, type QualityPreset, type ViewerAction, type ViewerSettings, type WalkProfile,
} from "../../services/map-viewer-settings.js";
import { MapSettingsPanel } from "./MapSettingsPanel.js";
import { AnalysisPanel } from "./analysis/AnalysisPanel.js";
import { useMapSession, type MapSession } from "./useMapSession.js";
import { landingStagger, walkInteractions, walkParameters } from "./walk.js";

const CATEGORY_HINTS: Record<string, string> = {
  generator: "Générateur à réparer", locker: "Casier", chest: "Coffre", hatch: "Trappe", pallet: "Palette", vault: "Fenêtre ou passage",
  basement: "Sous-sol (ensemble de la structure)", hook: "Crochet", totem: "Totem", exitGate: "Porte de sortie", breakable: "Mur destructible",
  survivorSpawn: "Emplacements de départ possibles des survivants, déclarés par les tuiles (le jeu choisit au début de la partie)",
  killerSpawn: "Emplacements de départ possibles du tueur, déclarés par les tuiles (le jeu choisit au début de la partie)",
};

/** Colours of the object states chosen in the scenario (the category colour is kept otherwise). */
const STATE_TINTS: Partial<Record<ObjectState, string>> = {
  dropped: "#ffb02e", completed: "#7dff7a", repairing: "#c9f27c", unavailable: "#6b7280", sabotaged: "#6b7280", blocked: "#ff4d4d", open: "#ffffff",
};

function storeSettings(settings: ViewerSettings) {
  try { localStorage.setItem(MAP_VIEWER_STORAGE_KEY, JSON.stringify(settings)); } catch { /* stockage indisponible : réglages de session uniquement */ }
}

/** Stored preferences; a visit always starts in flight mode (camera « Vol »). */
function readStoredSettings(): ViewerSettings {
  let settings: ViewerSettings;
  try { settings = readViewerSettings(localStorage.getItem(MAP_VIEWER_STORAGE_KEY)); } catch { settings = readViewerSettings(null); }
  return { ...settings, cameraMode: "noclip" };
}

function variantUrl(path: string): string | null {
  const base = mapAssetsBaseUrl();
  return base ? new URL(path, new URL(base, window.location.href)).href : null;
}

/** Display of each object according to its scenario state. */
function objectStyles(scene: SceneDocument, scenario: Scenario): Map<number, ObjectStyle> {
  const styles = new Map<number, ObjectStyle>();
  scene.objects.forEach((object, index) => {
    if (!DEFAULT_STATES[object.category]) return;
    const state = effectiveState(scenario, object);
    if (state === DEFAULT_STATES[object.category]) return;
    if (state === "absent" || state === "destroyed") styles.set(index, { hidden: true });
    else if (object.category === "generator" && state === "repairing" && scenario.regressing?.includes(object.id)) styles.set(index, { tint: "#ff5a3c" });
    else if (STATE_TINTS[state]) styles.set(index, { tint: STATE_TINTS[state] });
  });
  return styles;
}

export function MapViewer({ map, variant, onVariantChange, onClose }: { map: MapEntry; variant: MapVariant; onVariantChange: (variant: MapVariant) => void; onClose: () => void }) {
  const stage = useRef<HTMLDivElement>(null);
  const [engine, setEngine] = useState<MapEngine | null>(null);
  const engineRef = useRef<MapEngine | null>(null);
  const [settings, setSettings] = useState<ViewerSettings>(readStoredSettings);
  const settingsRef = useRef(settings);
  const [scene, setScene] = useState<SceneDocument | null>(null);
  const [progress, setProgress] = useState<LoadProgress | null>({ phase: "Préparation", loaded: 0, total: 1 });
  const [error, setError] = useState<string | null>(null);
  const [stats, setStats] = useState<FrameStats | null>(null);
  const [selected, setSelected] = useState<SelectedItem | null>(null);
  const [speedToast, setSpeedToast] = useState<number | null>(null);
  const [locked, setLocked] = useState(false);
  const [heading, setHeading] = useState(0);
  const [scale, setScale] = useState<ScaleInfo | null>(null);
  const [mode, setMode] = useState<ViewMode>("3d");
  const [level, setLevel] = useState("all");
  const [layers, setLayers] = useState<Record<ViewMode, LayerVisibility>>({ "3d": { foliage: true, props: true, roofs: true }, "2d": { foliage: false, props: true, roofs: false } });
  const [hidden, setHidden] = useState<Set<string>>(new Set());
  const [isolated, setIsolated] = useState<string | null>(null);
  const [highlights, setHighlights] = useState(true);
  const [showPotential, setShowPotential] = useState(false);
  const [panel, setPanel] = useState<"none" | "settings" | "help">("none");
  const [analysisOpen, setAnalysisOpen] = useState(() => /(?:^|[#&])scenario=/.test(window.location.hash));
  const [toolbarOpen, setToolbarOpen] = useState(true);
  const [legendOpen, setLegendOpen] = useState(() => !window.matchMedia("(max-width: 900px)").matches);
  const [categoriesOpen, setCategoriesOpen] = useState(true);
  const [fullscreen, setFullscreen] = useState(false);
  const [layoutMap, setLayoutMap] = useState<ReadonlyMap<string, string> | null>(null);
  const [walkPrompt, setWalkPrompt] = useState<{ label: string; key: string } | null>(null);
  const [walkLayers, setWalkLayers] = useState<Record<NavLayerId, WalkLayerData> | null>(null);
  const [switching, setSwitching] = useState(false);
  const toastTimer = useRef<number>(0);
  const walking = settings.cameraMode === "walk" && mode === "3d";

  const session = useMapSession(scene, variant, analysisOpen || walking);
  const sessionRef = useRef<MapSession>(session);
  sessionRef.current = session;

  const updateSettings = useCallback((next: ViewerSettings) => {
    settingsRef.current = next;
    setSettings(next);
    storeSettings(next);
    engineRef.current?.updateSettings(next);
  }, []);

  // Keyboard layout labels from the browser when available (Chromium).
  useEffect(() => {
    const keyboard = (navigator as Navigator & { keyboard?: { getLayoutMap?: () => Promise<ReadonlyMap<string, string>> } }).keyboard;
    keyboard?.getLayoutMap?.().then(setLayoutMap).catch(() => undefined);
  }, []);

  // One engine for the whole visit: changing seed reuses it (textures and camera kept).
  useEffect(() => {
    const container = stage.current;
    if (!container || !mapAssetsBaseUrl()) { setError("Les fichiers 3D ne sont pas disponibles sur cette version du site."); return; }
    let created: MapEngine;
    try {
      created = new MapEngine(container, settingsRef.current, {
        onProgress: setProgress,
        onStats: setStats,
        onSelect: setSelected,
        onSpeed: (speed) => {
          setSpeedToast(speed);
          window.clearTimeout(toastTimer.current);
          toastTimer.current = window.setTimeout(() => setSpeedToast(null), 1200);
          const next = { ...settingsRef.current, speed };
          settingsRef.current = next; setSettings(next); storeSettings(next);
        },
        onPointerLock: setLocked,
        onCompass: setHeading,
        onScale: setScale,
        onAction: (action) => actionRef.current(action),
        onWalkPrompt: setWalkPrompt,
        onWalkInteraction: (interaction) => walkDoneRef.current(interaction),
      });
    } catch {
      setError("WebGL n'est pas disponible dans ce navigateur : la vue 3D ne peut pas être affichée.");
      return;
    }
    engineRef.current = created;
    setEngine(created);
    // Development builds expose the engine to the browser checks (scripts/verify-map-viewer.mjs).
    if (import.meta.env.DEV) (window as Window & { __mapEngine?: MapEngine }).__mapEngine = created;
    // Leaving the viewer releases the cached variants (memory).
    return () => { created.dispose(); engineRef.current = null; setEngine(null); window.clearTimeout(toastTimer.current); clearVariantCache(); };
  }, []);

  // Variant loading (from the cache when prefetched), then prefetch of the other seeds of the map.
  useEffect(() => {
    const base = mapAssetsBaseUrl();
    if (!engine || !base) return;
    let active = true;
    setSelected(null); setError(null); setSwitching(true);
    setWalkLayers(null);
    engine.load(base, variant.path).then((document) => {
      if (!active) return;
      setScene(document);
      setSwitching(false);
      for (const other of map.variants) {
        const url = other.path !== variant.path ? variantUrl(other.path) : null;
        if (url) prefetchVariant(url);
      }
    }).catch((reason: unknown) => {
      if (!active || (reason instanceof DOMException && reason.name === "AbortError")) return;
      setSwitching(false);
      setError(reason instanceof Error ? reason.message : "Le chargement de la map a échoué.");
    });
    return () => { active = false; };
  }, [engine, variant.path]);

  // Re-apply the view state after a variant change.
  useEffect(() => {
    if (!engine || !scene) return;
    engine.setViewMode(mode);
    engine.setLayers(layers["3d"], "3d");
    engine.setLayers(layers["2d"], "2d");
    engine.setLevel(scene.levels.some((item) => item.id === level) ? level : "all");
    engine.setCategoryHidden(hidden);
    engine.setIsolated(isolated);
    engine.setHighlights(highlights);
    engine.setShowPotential(showPotential);
  }, [scene]);

  // Scenario → display of the objects (removed, recoloured, hypothetical locations).
  const { scenario, setScenario } = session;
  useEffect(() => {
    if (!engine || !scene || scenario.mapId !== scene.mapId || scenario.seed !== scene.seed) return;
    engine.setObjectStyles(objectStyles(scene, scenario), scenario.addedPotential);
  }, [engine, scene, scenario]);

  // Walk mode: navigation grid of both roles, requested once the worker is ready.
  useEffect(() => {
    if (!walking || !session.client || !session.ready || walkLayers) return;
    let cancelled = false;
    session.client.request<Record<NavLayerId, WalkLayerData>>("walkData", {}, "walkData").then((value) => { if (!cancelled) setWalkLayers(value); }).catch(() => undefined);
    return () => { cancelled = true; };
  }, [walking, session.client, session.ready, walkLayers]);

  const parameters = useMemo(() => walkParameters(settings.walkProfile, session.killer), [settings.walkProfile, session.killer]);
  const walkers = useMemo(() => {
    if (!walkLayers) return null;
    const gravity = gameConstant("navigation.gravity") * 100;
    return { survivor: new Walker(walkLayers.survivor, gravity, landingStagger("survivor")), killer: new Walker(walkLayers.killer, gravity, landingStagger("killer")) };
  }, [walkLayers]);

  useEffect(() => {
    if (!engine) return;
    const meta = session.ready?.meta;
    if (!walkers || !meta) { engine.setWalk(null); return; }
    const walker = walkers[parameters.layer];
    walker.blocked = dynamicObstacles(meta, parameters.layer, walker.layer.floor.length, scenario);
    walker.interactions = walkInteractions(meta, settings.walkProfile, parameters, scenario);
    // Interaction endpoints stay free (the obstacle they cross is behind them).
    for (const interaction of walker.interactions) { walker.blocked[interaction.from] = 0; walker.blocked[interaction.to] = 0; }
    engine.setWalk({ walker, speed: parameters.speed, eyeHeight: parameters.eyeHeight });
  }, [engine, walkers, parameters, scenario, session.ready]);

  // An interaction done while walking changes the object's state (dropped / destroyed pallet, broken wall).
  const walkDoneRef = useRef<(interaction: WalkInteraction) => void>(() => undefined);
  walkDoneRef.current = (interaction) => {
    if (!interaction.result) return;
    const current = sessionRef.current.scenario;
    sessionRef.current.setScenario({ ...current, objects: { ...current.objects, [interaction.objectId]: interaction.result as ObjectState } });
  };

  const switchMode = useCallback((next: ViewMode) => { setMode(next); engineRef.current?.setViewMode(next); }, []);
  const toggleFullscreen = useCallback(() => {
    const element = stage.current?.parentElement;
    if (!element) return;
    if (document.fullscreenElement) void document.exitFullscreen();
    else void element.requestFullscreen?.().then(() => {
      // In fullscreen the keyboard lock keeps browser shortcuts (Ctrl + W…) for the viewer when supported.
      const keyboard = (navigator as Navigator & { keyboard?: { lock?: () => Promise<void> } }).keyboard;
      keyboard?.lock?.().catch(() => undefined);
    }).catch(() => undefined);
  }, []);
  useEffect(() => {
    const listener = () => setFullscreen(Boolean(document.fullscreenElement));
    document.addEventListener("fullscreenchange", listener);
    return () => document.removeEventListener("fullscreenchange", listener);
  }, []);

  const actionRef = useRef<(action: ViewerAction) => void>(() => undefined);
  actionRef.current = (action) => {
    if (action === "toggleView") switchMode(mode === "3d" ? "2d" : "3d");
    else if (action === "resetCamera") engineRef.current?.resetCamera();
    else if (action === "toggleHighlights") { setHighlights(!highlights); engineRef.current?.setHighlights(!highlights); }
    else if (action === "toggleSettings") { document.exitPointerLock?.(); setPanel(panel === "settings" ? "none" : "settings"); }
  };

  const counts = useMemo(() => {
    const result = new Map<string, number>();
    for (const object of scene?.objects ?? []) result.set(object.category, (result.get(object.category) ?? 0) + 1);
    return result;
  }, [scene]);
  const potentialCounts = useMemo(() => {
    const result = new Map<string, number>();
    for (const point of scene?.potential ?? []) result.set(point.category, (result.get(point.category) ?? 0) + 1);
    return result;
  }, [scene]);
  const categories = (scene?.categories ?? []).filter((category) => counts.has(category.id) || potentialCounts.has(category.id));

  const setCategoryHidden = (next: Set<string>) => { setHidden(next); engineRef.current?.setCategoryHidden(next); };
  const isolate = (category: string | null) => { setIsolated(category); engineRef.current?.setIsolated(category); };
  const changeLevel = (next: string) => { setLevel(next); engineRef.current?.setLevel(next); };
  const changeLayers = (patch: Partial<LayerVisibility>) => {
    const next = { ...layers, [mode]: { ...layers[mode], ...patch } };
    setLayers(next);
    engineRef.current?.setLayers(next[mode], mode);
  };
  const bindingText = (action: ViewerAction) => settings.bindings[action].map((code) => keyLabel(code, settings.layout, layoutMap)).join(" / ") || "—";
  const loading = !error && !scene;
  const percent = progress && progress.total ? Math.min(100, Math.round((progress.loaded / progress.total) * 100)) : 0;

  // « Playable version »: generators missing from the export, completed from the tiles' generator locations.
  const generatorCount = gameConstant("generator.count");
  const sceneScenario = scene && scenario.mapId === scene.mapId && scenario.seed === scene.seed ? scenario : null;
  const presentGenerators = scene && sceneScenario ? scene.objects.filter((object) => object.category === "generator" && effectiveState(sceneScenario, object) !== "absent").length + sceneScenario.addedPotential.filter((index) => scene.potential?.[index]?.category === "generator").length : 0;
  const playableAdditions = scene && sceneScenario && presentGenerators < generatorCount ? playableGeneratorAdditions(scene.objects, scene.potential ?? [], sceneScenario, generatorCount) : [];
  const hypotheticalGenerators = scene && sceneScenario ? sceneScenario.addedPotential.filter((index) => scene.potential?.[index]?.category === "generator") : [];

  return <main className={`map-viewer${fullscreen ? " is-fullscreen" : ""}`}>
    <div className="map-viewer-stage" ref={stage} />

    <div className="map-overlay">
    <header className={`map-viewer-toolbar${toolbarOpen ? "" : " collapsed"}`}>
      <button type="button" className="map-tool" onClick={onClose} title="Retour à la liste des maps">← Maps</button>
      <div className="map-viewer-title">
        <strong>{mapDisplayName(map)}</strong>
        <span>{realmName(map)}</span>
      </div>
      {toolbarOpen ? <>
        <label className="map-tool-select" title="Variante générée (graine) : les autres graines sont préchargées pour un changement immédiat"><span>Variante</span>
          <select value={variant.seed} onChange={(event) => { const next = map.variants.find((item) => item.seed === Number(event.target.value)); if (next) onVariantChange(next); }}>
            {map.variants.map((item) => <option key={item.seed} value={item.seed}>Graine {item.seed}</option>)}
          </select>
        </label>
        <div className="map-segmented" role="group" aria-label="Mode de vue">
          <button type="button" aria-pressed={mode === "3d"} onClick={() => switchMode("3d")} title={`Vue 3D (${bindingText("toggleView")})`}>3D</button>
          <button type="button" aria-pressed={mode === "2d"} onClick={() => switchMode("2d")} title={`Vue tactique 2D (${bindingText("toggleView")})`}>2D</button>
        </div>
        <label className="map-tool-select" title="Niveau affiché"><span>Niveau</span>
          <select value={level} onChange={(event) => changeLevel(event.target.value)}>
            <option value="all">Tous les niveaux</option>
            {(scene?.levels ?? []).map((item) => <option key={item.id} value={item.id}>{item.label}</option>)}
          </select>
        </label>
        {mode === "3d" ? <>
          <div className="map-segmented" role="group" aria-label="Caméra">
            <button type="button" aria-pressed={settings.cameraMode === "noclip"} onClick={() => updateSettings({ ...settings, cameraMode: "noclip" })} title="Vol libre : traverse les murs">Vol</button>
            <button type="button" aria-pressed={settings.cameraMode === "walk"} onClick={() => updateSettings({ ...settings, cameraMode: "walk" })} title="Première personne au sol, avec les collisions du jeu, les sauts et les chutes">Marche</button>
          </div>
          {settings.cameraMode === "walk" ? <>
            <label className="map-tool-select" title="Vitesse, hauteur des yeux et collisions du personnage"><span>Profil</span>
              <select value={settings.walkProfile} onChange={(event) => updateSettings({ ...settings, walkProfile: event.target.value as WalkProfile })}>
                {(Object.keys(WALK_PROFILE_LABELS) as WalkProfile[]).map((profile) => <option key={profile} value={profile}>{WALK_PROFILE_LABELS[profile]}</option>)}
              </select>
            </label>
            {(settings.walkProfile === "killer" || settings.walkProfile === "carrier") && session.killers.length ? <label className="map-tool-select" title="Tueur (vitesse du registre des constantes)"><span>Tueur</span>
              <select value={scenario.killer.code} onChange={(event) => setScenario({ ...scenario, killer: { ...scenario.killer, code: event.target.value } })}>
                {session.killers.map((killer) => <option key={killer.code} value={killer.code}>{killer.label} · {killer.speed.toLocaleString("fr-FR")} m/s</option>)}
              </select>
            </label> : null}
          </> : <button type="button" className="map-tool" aria-pressed={settings.collisions} onClick={() => updateSettings({ ...settings, collisions: !settings.collisions })} title="Collisions avec les murs pendant le vol (la caméra peut toujours reculer)">Collisions</button>}
          <button type="button" className="map-tool" onClick={() => engineRef.current?.aerialView()} title="Vue aérienne">Aérien</button>
        </> : <button type="button" className="map-tool" onClick={() => engineRef.current?.zoom2d(1 / 1.4)} title="Zoom avant">＋</button>}
        {mode === "2d" ? <button type="button" className="map-tool" onClick={() => engineRef.current?.zoom2d(1.4)} title="Zoom arrière">－</button> : null}
        <button type="button" className="map-tool" onClick={() => engineRef.current?.resetCamera()} title={`Revenir au départ / recadrer (${bindingText("resetCamera")})`}>Recentrer</button>
        <label className="map-tool-select"><span>Éclairage</span>
          <select value={settings.lighting} onChange={(event) => updateSettings({ ...settings, lighting: event.target.value as LightingMode })}>
            {Object.entries(LIGHTING_LABELS).map(([id, label]) => <option key={id} value={id}>{label}</option>)}
          </select>
        </label>
        <label className="map-tool-select"><span>Qualité</span>
          <select value={settings.quality} onChange={(event) => updateSettings({ ...settings, quality: event.target.value as QualityPreset })}>
            {Object.entries(QUALITY_LABELS).map(([id, label]) => <option key={id} value={id}>{label}{id === "auto" && stats ? ` (${QUALITY_LABELS[stats.quality]})` : ""}</option>)}
          </select>
        </label>
        <div className="map-segmented" role="group" aria-label="Éléments affichés">
          <button type="button" aria-pressed={layers[mode].foliage} onClick={() => changeLayers({ foliage: !layers[mode].foliage })} title="Végétation">Végétation</button>
          <button type="button" aria-pressed={layers[mode].props} onClick={() => changeLayers({ props: !layers[mode].props })} title="Décor (caisses, débris, petits objets)">Décor</button>
          <button type="button" aria-pressed={layers[mode].roofs} onClick={() => changeLayers({ roofs: !layers[mode].roofs })} title="Toits et plafonds au-dessus du niveau choisi">Toits</button>
        </div>
        <button type="button" className="map-tool map-tool-accent" aria-pressed={analysisOpen} disabled={!scene} onClick={() => { const next = !analysisOpen; setAnalysisOpen(next); if (next && window.matchMedia("(max-width: 900px)").matches) setLegendOpen(false); }} title="Outils d'analyse : mesures, portées, lignes de vue, scénario, routes de chase, cartes thermiques…">Analyse</button>
        <button type="button" className="map-tool" onClick={toggleFullscreen} title="Plein écran">{fullscreen ? "Quitter le plein écran" : "Plein écran"}</button>
        <button type="button" className="map-tool" aria-pressed={panel === "settings"} onClick={() => setPanel(panel === "settings" ? "none" : "settings")} title={`Paramètres (${bindingText("toggleSettings")})`}>Paramètres</button>
        <button type="button" className="map-tool" aria-pressed={panel === "help"} onClick={() => setPanel(panel === "help" ? "none" : "help")} title="Aide et commandes">?</button>
      </> : null}
      <button type="button" className="map-tool map-toolbar-toggle" onClick={() => setToolbarOpen(!toolbarOpen)} aria-expanded={toolbarOpen} title={toolbarOpen ? "Réduire la barre d'outils" : "Afficher la barre d'outils"}>{toolbarOpen ? "▴" : "▾"}</button>
    </header>

    <div className="map-overlay-body">
    {scene ? <div className={`map-legend-drawer${legendOpen ? " is-open" : ""}`}>
      <aside className="map-legend" aria-label="Objets interactifs" aria-hidden={!legendOpen} inert={!legendOpen}>
        <header>
          <strong>Objets</strong>
          <label className="map-switch"><input type="checkbox" checked={highlights} onChange={(event) => { setHighlights(event.target.checked); engineRef.current?.setHighlights(event.target.checked); }} /> Surbrillance</label>
        </header>
        <section className="map-legend-section">
          <button type="button" className="map-legend-section-toggle" aria-expanded={categoriesOpen} onClick={() => setCategoriesOpen(!categoriesOpen)}>
            <span aria-hidden="true">{categoriesOpen ? "▾" : "▸"}</span> Catégories <small>{categories.length}</small>
          </button>
          {categoriesOpen ? <>
            <div className="map-legend-actions">
              <button type="button" onClick={() => { setCategoryHidden(new Set()); isolate(null); }}>Tout afficher</button>
              <button type="button" onClick={() => { setCategoryHidden(new Set(categories.map((category) => category.id))); isolate(null); }}>Tout masquer</button>
            </div>
            <ul>
              {categories.map((category) => {
                const visible = isolated ? isolated === category.id : !hidden.has(category.id);
                const spawn = SPAWN_CATEGORIES.has(category.id);
                const extra = category.id === "generator" ? hypotheticalGenerators.length : 0;
                return <li key={category.id} className={visible ? "" : "is-hidden"}>
                  <label title={CATEGORY_HINTS[category.id]}>
                    <input type="checkbox" checked={visible} onChange={() => { const next = new Set(hidden); if (next.has(category.id)) next.delete(category.id); else next.add(category.id); isolate(null); setCategoryHidden(next); }} />
                    <span className={`map-swatch${spawn ? " diamond" : ""}`} style={{ background: settings.colors[category.id] ?? category.color }} />
                    <span className="map-legend-label">{category.label}</span>
                    <span className="map-legend-count" title={spawn ? "Emplacements possibles déclarés par les tuiles" : potentialCounts.has(category.id) ? "Présents dans cette variante / emplacements possibles déclarés par les tuiles" : "Présents dans cette variante"}>
                      {spawn ? <small>{potentialCounts.get(category.id)} possibles</small> : <>{counts.get(category.id) ?? 0}{extra ? <small> +{extra}</small> : null}{potentialCounts.has(category.id) ? <small> / {potentialCounts.get(category.id)}</small> : null}</>}
                    </span>
                  </label>
                  <button type="button" className="map-isolate" aria-pressed={isolated === category.id} onClick={() => isolate(isolated === category.id ? null : category.id)} title="Isoler cette catégorie">◎</button>
                </li>;
              })}
            </ul>
          </> : null}
        </section>
        {playableAdditions.length || hypotheticalGenerators.length ? <section className="map-legend-section map-playable">
          {presentGenerators < generatorCount ? <p>{presentGenerators} générateur{presentGenerators > 1 ? "s" : ""} sur {generatorCount} dans cette graine.</p> : <p>Version jouable : {hypotheticalGenerators.length} générateur{hypotheticalGenerators.length > 1 ? "s" : ""} hypothétique{hypotheticalGenerators.length > 1 ? "s" : ""} (disque à centre blanc).</p>}
          <div className="map-legend-actions">
            {playableAdditions.length ? <button type="button" title="Ajoute des générateurs sur les emplacements prévus par les tuiles, en les répartissant au mieux (hypothèse : configuration plausible, pas tirée par le jeu)" onClick={() => setScenario({ ...scenario, addedPotential: [...scenario.addedPotential, ...playableAdditions] })}>Compléter à {generatorCount} (version jouable)</button> : null}
            {hypotheticalGenerators.length ? <button type="button" onClick={() => setScenario({ ...scenario, addedPotential: scenario.addedPotential.filter((index) => scene.potential?.[index]?.category !== "generator") })}>Revenir à la graine</button> : null}
          </div>
        </section> : null}
        <section className="map-legend-section">
          <label className="map-switch" title="Remplace les points par la forme réelle de chaque objet, visible à travers la map comme une aura"><input type="checkbox" checked={settings.highlightStyle === "aura"} onChange={(event) => updateSettings({ ...settings, highlightStyle: event.target.checked ? "aura" : "markers" })} /> Surbrillance améliorée (formes réelles)</label>
          {settings.highlightStyle === "aura" ? <label className="map-aura-intensity"><span>Intensité de l'aura</span><input type="range" min={0.2} max={2} step={0.1} value={settings.auraIntensity} onChange={(event) => updateSettings({ ...settings, auraIntensity: Number(event.target.value) })} /></label> : null}
          <label className="map-switch"><input type="checkbox" checked={settings.seeThrough} onChange={(event) => updateSettings({ ...settings, seeThrough: event.target.checked })} /> Voir à travers les murs</label>
          {scene.potential ? <label className="map-switch" title="Emplacements déclarés par les tuiles et non utilisés par cette graine (cercles vides)"><input type="checkbox" checked={showPotential} onChange={(event) => { setShowPotential(event.target.checked); engineRef.current?.setShowPotential(event.target.checked); }} /> Emplacements potentiels inutilisés</label> : null}
        </section>
      </aside>
      <button type="button" className="map-legend-tab" aria-expanded={legendOpen} aria-label={legendOpen ? "Masquer la liste des objets" : "Afficher la liste des objets"} title={legendOpen ? "Masquer la liste des objets" : "Afficher la liste des objets"} onClick={() => setLegendOpen(!legendOpen)}>
        <span aria-hidden="true">{legendOpen ? "‹" : "›"}</span>
      </button>
    </div> : null}

    <div className="map-overlay-right">
    {analysisOpen && scene && engine ? <AnalysisPanel engine={engine} scene={scene} map={map} variant={variant} mode={mode} selected={selected} colors={settings.colors} session={session} onClose={() => setAnalysisOpen(false)} /> : null}
    {selected && scene ? <ObjectCard selected={selected} scene={scene} seed={variant.seed} colors={settings.colors} session={session} onFocus={() => engineRef.current?.select(selected.index, true)} onClose={() => engineRef.current?.select(null)} /> : null}

    {panel === "help" ? <section className="map-panel map-help" aria-label="Aide">
      <header><strong>Commandes</strong><button type="button" className="map-icon-button" onClick={() => setPanel("none")} aria-label="Fermer">✕</button></header>
      <table><tbody>{ACTIONS.map((action) => <tr key={action.id}><th scope="row">{action.label}</th><td>{bindingText(action.id)}</td></tr>)}</tbody></table>
      <p>Souris : glisser pour regarder, ou {bindingText("captureMouse")} pour capturer la souris (curseur masqué) et {bindingText("release")} pour la libérer. Clic sur un repère : fiche de l'objet et actions. En 2D : glisser pour déplacer, molette pour zoomer.</p>
      <p>Mode Marche : déplacements au sol avec les collisions du jeu (données de navigation), chutes et titubement, {bindingText("up")} devant une fenêtre ou une palette pour sauter, faire tomber ou détruire selon le profil.</p>
      <p>Tactile : un doigt pour regarder (3D) ou déplacer (2D), deux doigts pour avancer / reculer (3D) ou zoomer (2D).</p>
      <p>Les commandes ne sont actives que lorsque la vue a le focus : la navigation du site n'est pas affectée.</p>
    </section> : null}

    {panel === "settings" ? <MapSettingsPanel settings={settings} layoutMap={layoutMap} onChange={updateSettings} onClose={() => setPanel("none")} /> : null}
    </div>
    </div>

    <div className="map-hud">
      {mode === "3d" ? <div className="map-compass" title="Orientation de la caméra (N = haut de la vue 2D)" style={{ transform: `rotate(${-heading}deg)` }}><span>N</span></div> : null}
      {mode === "2d" && scale ? <div className="map-scale" aria-label={`Échelle : ${scale.metres} mètres`}><span style={{ width: `${scale.pixels}px` }} />{scale.metres} m</div> : null}
      {mode === "3d" && scene && panel === "none" ? <p className="map-hint">{locked
        ? <>{bindingText("captureMouse")} ou {bindingText("release")} pour libérer la souris</>
        : <>{bindingText("captureMouse")} pour capturer la souris · {bindingText("forward")} {bindingText("left")} {bindingText("back")} {bindingText("right")} pour se déplacer{walking ? ` · ${bindingText("up")} pour sauter / interagir` : ""}</>}</p> : null}
      {mode === "2d" && scene ? <p className="map-hint">Glisser pour déplacer · molette ou pincer pour zoomer · cliquer sur un objet pour sa fiche</p> : null}
      {walking && scene ? <p className="map-walk-status" title={parameters.notes.join(" ")}>{walkers && session.ready ? parameters.label : session.error ? "Marche sur la géométrie visible (données de navigation indisponibles)" : "Marche : chargement des collisions du jeu…"}</p> : null}
      {settings.showFps && stats ? <dl className="map-diagnostics">
        <div><dt>FPS</dt><dd>{stats.fps.toFixed(0)}</dd></div>
        <div><dt>Image</dt><dd>{stats.frameMs.toFixed(1)} ms</dd></div>
        <div><dt>Appels de rendu</dt><dd>{stats.drawCalls}</dd></div>
        <div><dt>Triangles</dt><dd>{(stats.triangles / 1e6).toFixed(2)} M</dd></div>
        <div><dt>Instances visibles</dt><dd>{stats.visibleInstances}</dd></div>
        <div><dt>Géométries / textures GPU</dt><dd>{stats.geometries} / {stats.textures}</dd></div>
        <div><dt>Qualité</dt><dd>{QUALITY_LABELS[stats.quality]}</dd></div>
        <div><dt>Téléchargé</dt><dd>{formatBytes(stats.downloadedBytes)}</dd></div>
      </dl> : null}
    </div>

    </div>

    {walking && walkPrompt ? <div className="map-walk-prompt" role="status"><kbd>{keyLabel(walkPrompt.key, settings.layout, layoutMap)}</kbd> {walkPrompt.label}</div> : null}
    {speedToast !== null ? <div className="map-speed-toast" role="status">Vitesse : {speedToast.toLocaleString("fr-FR", { maximumFractionDigits: 1 })} m/s</div> : null}

    {loading ? <div className="map-loading" role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={percent} aria-label="Chargement de la map">
      <strong>{mapDisplayName(map)}</strong>
      <span>{progress?.phase ?? "Chargement"}…</span>
      <div className="map-progress"><span style={{ width: `${percent}%` }} /></div>
      <small>{progress && progress.total > 1 ? progress.phase === "Textures" ? `${progress.loaded} / ${progress.total}` : `${formatBytes(progress.loaded)} / ${formatBytes(progress.total)}` : " "}</small>
    </div> : null}
    {scene && switching ? <div className="map-texture-progress" role="status">Chargement de la graine {variant.seed}…</div>
      : scene && progress?.phase === "Textures" ? <div className="map-texture-progress" role="status">Textures {progress.loaded} / {progress.total}</div> : null}

    {error ? <div className="map-error" role="alert">
      <strong>Impossible d'afficher la map</strong>
      <p>{error}</p>
      <p className="map-error-hint">Vérifiez que la variante a été convertie (scripts/maps) et que le serveur de développement sert <code>.data/maps/web</code>.</p>
      <button type="button" className="secondary-button" onClick={onClose}>Retour aux maps</button>
    </div> : null}

  </main>;
}

const STATE_ACTIONS: Record<string, { state: ObjectState; label: string }[]> = {
  pallet: [
    { state: "available", label: "Debout" }, { state: "dropped", label: "Tombée" }, { state: "destroyed", label: "Cassée" }, { state: "absent", label: "Désactivée" }, { state: "unknown", label: "Inconnue" },
  ],
  hook: [
    { state: "available", label: "Disponible" }, { state: "sabotaged", label: "Saboté" }, { state: "unavailable", label: "Indisponible" }, { state: "destroyed", label: "Détruit" },
  ],
  vault: [{ state: "open", label: "Libre" }, { state: "blocked", label: "Bloquée (Entité)" }],
  breakable: [{ state: "intact", label: "Intact" }, { state: "destroyed", label: "Détruit" }],
  exitGate: [{ state: "closed", label: "Fermée" }, { state: "open", label: "Ouverte" }],
};

/** Card of the selected object: information and the actions that change its state in the scenario. */
function ObjectCard({ selected, scene, seed, colors, session, onFocus, onClose }: {
  selected: SelectedItem; scene: SceneDocument; seed: number; colors: Record<string, string>; session: MapSession; onFocus: () => void; onClose: () => void;
}) {
  const { scenario, setScenario } = session;
  const label = scene.categories.find((category) => category.id === selected.category)?.label ?? selected.category;
  const object = selected.kind === "object" ? scene.objects[selected.index] : null;
  const potentialRef = selected.kind === "potential" ? (scene.potential ?? []).findIndex((point) => point.name === selected.name && point.position.every((value, axis) => value === selected.position[axis])) : -1;
  const added = potentialRef >= 0 && scenario.addedPotential.includes(potentialRef);
  const state = object ? effectiveState(scenario, object) : null;
  const setState = (next: ObjectState, extra: Partial<Scenario> = {}) => {
    if (!object) return;
    const objects = { ...scenario.objects };
    if (next === DEFAULT_STATES[object.category]) delete objects[object.id]; else objects[object.id] = next;
    setScenario({ ...scenario, ...extra, objects });
  };
  const progress = object ? scenario.generatorProgress?.[object.id] ?? (state === "completed" ? 100 : 0) : 0;
  const regressing = object ? scenario.regressing?.includes(object.id) ?? false : false;
  const setProgress = (value: number, regress = false) => {
    if (!object) return;
    const clamped = Math.max(0, Math.min(100, Math.round(value)));
    const next: ObjectState = clamped >= 100 ? "completed" : clamped > 0 ? "repairing" : "unrepaired";
    const regressingList = (scenario.regressing ?? []).filter((id) => id !== object.id);
    if (regress && clamped > 0 && clamped < 100) regressingList.push(object.id);
    setState(next, { generatorProgress: { ...(scenario.generatorProgress ?? {}), [object.id]: clamped }, regressing: regressingList });
  };
  const kick = gameConstant("generator.kick_regression");

  return <section className="map-info-card" aria-live="polite">
    <header>
      <span className={`map-swatch${selected.kind === "potential" && !added ? " hollow" : ""}${SPAWN_CATEGORIES.has(selected.category) ? " diamond" : ""}`} style={{ [selected.kind === "potential" && !added ? "borderColor" : "background"]: colors[selected.category] ?? "#fff" }} />
      <strong>{label}</strong>
      <button type="button" className="map-icon-button" onClick={onClose} aria-label="Fermer la fiche">✕</button>
    </header>
    <dl>
      <div><dt>Statut</dt><dd>{selected.kind === "object" ? `Présent dans cette variante (graine ${seed})` : SPAWN_CATEGORIES.has(selected.category) ? "Point de départ possible (choisi par le jeu au début de la partie)" : added ? "Ajouté au scénario (hypothétique)" : `Emplacement potentiel, non utilisé par la graine ${seed}`}</dd></div>
      <div><dt>Niveau</dt><dd>{scene.levels.find((item) => item.id === selected.level)?.label ?? "—"}</dd></div>
      <div><dt>Position</dt><dd>{selected.position.map((value) => (Math.round(value / 10) / 10 || 0).toLocaleString("fr-FR", { minimumFractionDigits: 1 })).join(" · ")} m</dd></div>
      {selected.kind === "object" ? <>
        <div><dt>Orientation</dt><dd>{Math.round(selected.yaw)}°</dd></div>
        <div><dt>Classe</dt><dd><code>{selected.actorClass}</code></dd></div>
        {selected.mergedDuplicates ? <div><dt>Note</dt><dd>{selected.mergedDuplicates} doublon(s) superposé(s) fusionné(s)</dd></div> : null}
      </> : <>
        <div><dt>Source</dt><dd><code>{selected.source}</code> {selected.name}</dd></div>
        {selected.candidates?.length ? <div><dt>Candidats</dt><dd>{selected.candidates.join(", ")}{selected.inactive?.length ? ` (sinon ${selected.inactive.join(", ")})` : ""}</dd></div> : null}
        {selected.conditions?.length ? <div><dt>Condition</dt><dd>{selected.conditions.map((condition) => `${condition.spawner} choisit ${condition.candidate}`).join(", puis ")}</dd></div> : null}
      </>}
      {selected.tile ? <div><dt>Tuile</dt><dd>colonne {selected.tile[0] + 1}, rangée {selected.tile[1] + 1}</dd></div> : null}
    </dl>

    {object && STATE_ACTIONS[object.category] ? <div className="map-object-actions">
      <span className="map-object-actions-title">État</span>
      <div className="map-segmented map-segmented-wrap" role="group" aria-label={`État : ${label}`}>
        {STATE_ACTIONS[object.category]!.map((item) => <button key={item.state} type="button" aria-pressed={state === item.state} onClick={() => setState(item.state)}>{item.label}</button>)}
      </div>
    </div> : null}

    {object?.category === "generator" ? <div className="map-object-actions">
      <span className="map-object-actions-title">Générateur · {state === "absent" ? "désactivé" : state === "completed" ? "réparé" : `${progress} %${regressing ? " · en régression" : ""}`}</span>
      {state === "absent" ? <button type="button" className="map-tool" onClick={() => setState("unrepaired")}>Activer</button> : <>
        <label className="map-object-progress"><span>Réparation</span>
          <input type="range" min={0} max={100} step={1} value={progress} onChange={(event) => setProgress(Number(event.target.value))} aria-label="Pourcentage de réparation" />
          <output>{progress} %</output>
        </label>
        <div className="map-object-buttons">
          <button type="button" className="map-tool" onClick={() => setProgress(100)} disabled={state === "completed"}>Réparer</button>
          <button type="button" className="map-tool" onClick={() => setProgress(progress - kick, true)} disabled={progress <= 0 || state === "completed"} title={`Coup de pied du tueur : −${kick} % immédiatement, puis régression (registre des constantes)`}>Endommager</button>
          <button type="button" className="map-tool" onClick={() => setProgress(0)} disabled={progress === 0 && state !== "completed"}>Remettre à zéro</button>
          <button type="button" className="map-tool" onClick={() => setState("absent")}>Désactiver</button>
        </div>
      </>}
    </div> : null}

    {selected.kind === "potential" && potentialRef >= 0 && !SPAWN_CATEGORIES.has(selected.category) ? <div className="map-object-actions">
      <button type="button" className="map-tool" onClick={() => setScenario({ ...scenario, addedPotential: added ? scenario.addedPotential.filter((index) => index !== potentialRef) : [...scenario.addedPotential, potentialRef] })}>
        {added ? "Retirer l'objet hypothétique" : "Ajouter un objet ici (hypothétique)"}
      </button>
    </div> : null}

    <div className="map-object-buttons">
      <button type="button" className="map-tool" onClick={onFocus}>Centrer la vue</button>
      {object && Object.prototype.hasOwnProperty.call(scenario.objects, object.id) ? <button type="button" className="map-tool" onClick={() => setState(DEFAULT_STATES[object.category] ?? "available", object.category === "generator" ? { generatorProgress: Object.fromEntries(Object.entries(scenario.generatorProgress ?? {}).filter(([id]) => id !== object.id)), regressing: (scenario.regressing ?? []).filter((id) => id !== object.id) } : {})}>État d'origine</button> : null}
    </div>
    {object && STATE_ACTIONS[object.category] || object?.category === "generator" ? <p className="map-object-note">Les changements d'état s'appliquent au scénario : vue, mode Marche et outils d'analyse.</p> : null}
  </section>;
}
