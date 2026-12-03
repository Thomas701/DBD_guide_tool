import { useEffect, useMemo, useState } from "react";
import type { OverlayLine, OverlayMarker } from "../../../app/map-viewer/analysis-overlay.js";
import { StaleResultError } from "../../../app/map-analysis/client.js";
import { STRATEGY_LABELS, type ChaseResult, type ChaseStrategy } from "../../../services/map-analysis/chase.js";
import type { DeadZoneField, HookField } from "../../../services/map-analysis/heatmaps.js";
import { LOOP_CLASS_LABELS, stateLabel, TYPE_RULES, type LoopAnalysis, type LoopStructure } from "../../../services/map-analysis/loops.js";
import type { Point3 } from "../../../services/map-analysis/session.js";
import { colorize, compactField, formatMetres, formatSeconds, type ScaleStop } from "./colors.js";
import type { ToolContext } from "./context.js";

const CLASS_COLORS: Record<string, string> = { "very-good": "#38d996", good: "#9be15d", situational: "#ffd43b", dangerous: "#ff6b6b" };
const seconds = (value: number) => (Number.isFinite(value) ? `${Math.round(value)} s` : "> 120 s");
const range = (pair: [number, number] | null) => (pair ? `${seconds(pair[0])} – ${seconds(pair[1])}` : "—");

function useRequest<T>(context: ToolContext, op: string, args: unknown, deps: unknown[]): { value: T | null; error: string | null; busy: boolean } {
  const [value, setValue] = useState<T | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    if (args === null) return;
    setBusy(true);
    setError(null);
    context.client.request<T>(op, args, op).then((result) => { setValue(result); setBusy(false); })
      .catch((reason: unknown) => { if (reason instanceof StaleResultError) return; setBusy(false); setError(reason instanceof Error ? reason.message : String(reason)); });
  }, [...deps, context.revision]);
  return { value, error, busy };
}

function Legend({ stops, title }: { stops: ScaleStop[]; title: string }) {
  const gradient = `linear-gradient(90deg, ${stops.map((stop, index) => `rgb(${stop.color.join(",")}) ${(index / (stops.length - 1)) * 100}%`).join(", ")})`;
  return <div className="map-scale-legend" aria-label={title}>
    <span className="map-analysis-note">{title}</span>
    <div className="map-scale-bar" style={{ background: gradient }} />
    <div className="map-scale-labels">{stops.map((stop) => <span key={stop.label}>{stop.label}</span>)}</div>
  </div>;
}

// ── Loops ─────────────────────────────────────────────────────────────────────────────────────

export function LoopsTool({ context }: { context: ToolContext }) {
  const { setOverlay, setHandler, engine } = context;
  const [view, setView] = useState<"map" | "library">("map");
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [lead, setLead] = useState({ low: 8, high: 14 });
  const { value: analysis, error, busy } = useRequest<LoopAnalysis>(context, "loops", { leads: lead }, [lead.low, lead.high]);
  const selected = analysis?.structures.find((structure) => structure.id === selectedId) ?? null;

  useEffect(() => {
    setHandler({
      onClick: (point) => {
        if (!point || !analysis) return;
        const nearest = [...analysis.structures].sort((a, b) => Math.hypot(a.centre[0] - point[0], a.centre[1] - point[1]) - Math.hypot(b.centre[0] - point[0], b.centre[1] - point[1]))[0];
        if (nearest && Math.hypot(nearest.centre[0] - point[0], nearest.centre[1] - point[1]) < 1500) setSelectedId(nearest.id);
      },
    });
    return () => setHandler(null);
  }, [analysis]);

  useEffect(() => {
    if (!analysis) { setOverlay(null); return; }
    const lines: OverlayLine[] = [];
    const markers: OverlayMarker[] = [];
    for (const structure of analysis.structures) {
      const active = structure.id === selectedId;
      const color = CLASS_COLORS[structure.classWithPallets]!;
      if (structure.ring.length > 1) lines.push({ points: [...structure.ring, structure.ring[0]!], color, width: active ? 5 : 2, onTop: true, lift: 30, opacity: active || !selectedId ? 1 : 0.35 });
      markers.push({ position: structure.centre, color, radius: active ? 60 : 35, onTop: true });
      if (active && structure.killerShortcut.length > 1) lines.push({ points: structure.killerShortcut, color: "#ff4d4d", width: 3, dashed: true, onTop: true, lift: 40 });
    }
    setOverlay({ lines, markers });
  }, [analysis, selectedId]);

  return <div className="map-analysis-tool">
    <div className="map-segmented" role="group" aria-label="Affichage des loops">
      <button type="button" aria-pressed={view === "map"} onClick={() => setView("map")}>Sur cette map</button>
      <button type="button" aria-pressed={view === "library"} onClick={() => setView("library")}>Bibliothèque</button>
    </div>
    <div className="map-analysis-row">
      <label><span>Avance initiale min. (m)</span><input type="number" min={3} max={30} value={lead.low} onChange={(event) => setLead({ ...lead, low: Math.max(3, Number(event.target.value) || 3) })} /></label>
      <label><span>max. (m)</span><input type="number" min={3} max={40} value={lead.high} onChange={(event) => setLead({ ...lead, high: Math.max(lead.low, Number(event.target.value) || lead.low) })} /></label>
    </div>
    {busy ? <p className="map-analysis-note" role="status">Analyse des structures…</p> : null}
    {error ? <p className="map-warning">{error}</p> : null}
    {analysis && view === "map" ? <>
      <p className="map-analysis-note">{analysis.structures.length} structure(s) détectée(s) par la géométrie (circuits réels), triées par temps avant le premier coup. Cliquez sur la map près d'une structure pour son détail. Trait rouge pointillé : raccourci du tueur.</p>
      <table className="map-analysis-table">
        <thead><tr><th>Structure</th><th>Avec palettes</th><th>Sans</th><th className="num">Circuit</th></tr></thead>
        <tbody>{analysis.structures.map((structure) => <tr key={structure.id} className={structure.id === selectedId ? "is-selected" : ""} onClick={() => setSelectedId(structure.id)} style={{ cursor: "pointer" }}>
          <td>{structure.label}<br /><small>{structure.windows} fen. · {structure.pallets} pal.{structure.palletDependent ? " · dépend d'une palette" : ""}</small></td>
          <td><span className={`map-badge ${structure.classWithPallets}`}>{LOOP_CLASS_LABELS[structure.classWithPallets]}</span></td>
          <td><span className={`map-badge ${structure.classWithoutPallets}`}>{LOOP_CLASS_LABELS[structure.classWithoutPallets]}</span></td>
          <td className="num">{structure.evaluations[0]?.ringLength ? formatMetres(structure.evaluations[0].ringLength) : "—"}</td>
        </tr>)}</tbody>
      </table>
      {selected ? <StructureDetail structure={selected} onCentre={() => engine.select(context.scene.objects.findIndex((object) => object.id === selected.interactions[0]), true)} /> : null}
      <details className="map-analysis-details"><summary>Méthode, hypothèses et limites</summary><ul>{analysis.assumptions.map((item) => <li key={item}>{item}</li>)}</ul></details>
    </> : null}
    {analysis && view === "library" ? <LoopLibrary analysis={analysis} onPick={(id) => { setSelectedId(id); setView("map"); }} /> : null}
  </div>;
}

function StructureDetail({ structure, onCentre }: { structure: LoopStructure; onCentre: () => void }) {
  return <section className="map-measures"><div className="map-analysis-group" style={{ display: "grid", gap: 6, padding: 8, border: "1px solid #262c31", borderRadius: 8 }}>
    <header style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}><strong>{structure.label}</strong><button type="button" className="map-link" onClick={onCentre}>Centrer</button></header>
    <ul className="map-analysis-note" style={{ margin: 0, paddingLeft: 16 }}>{structure.criteria.map((item) => <li key={item}>{item}</li>)}</ul>
    <table className="map-analysis-table">
      <thead><tr><th>État</th><th className="num">Gain / passage</th><th className="num">Perte / tour</th><th className="num">1er coup</th><th className="num">Au sol</th></tr></thead>
      <tbody>{structure.evaluations.map((evaluation, index) => <tr key={`${evaluation.objectId}-${evaluation.state}-${index}`}>
        <td>{evaluation.kind === "window" ? "Fenêtre" : "Palette"} · {stateLabel(evaluation.state)}<br /><span className={`map-badge ${evaluation.loopClass}`}>{evaluation.usable ? LOOP_CLASS_LABELS[evaluation.loopClass] : "inutilisable"}</span></td>
        <td className="num">{evaluation.gain !== null ? formatSeconds(evaluation.gain) : "—"}</td>
        <td className="num">{evaluation.lapLoss !== null ? formatSeconds(evaluation.lapLoss) : "—"}</td>
        <td className="num">{range(evaluation.firstHit)}</td>
        <td className="num">{range(evaluation.down)}</td>
      </tr>)}</tbody>
    </table>
    <details className="map-analysis-details"><summary>Détail du calcul</summary><ul>{structure.evaluations.flatMap((evaluation) => evaluation.reasons).map((reason, index) => <li key={index}>{reason}</li>)}</ul></details>
  </div></section>;
}

const LIBRARY_TEXT: Record<string, { advantages: string; risks: string; routes: string }> = {
  shack: { advantages: "Fenêtre et palette dans un même bâtiment : plusieurs circuits, la palette sert de second temps.", risks: "Fenêtre vite bloquée si elle est reprise trop souvent ; zone morte autour une fois la palette cassée.", routes: "Circuit autour du mur de la fenêtre, puis passage par la palette pour finir la poursuite." },
  main: { advantages: "Plusieurs passages partageant un circuit : enchaînement de fenêtres et palettes.", risks: "Étages, culs-de-sac et lignes de vue longues selon la map.", routes: "Alterner les passages pour éviter le blocage des fenêtres par l'Entité." },
  "jungle-gym": { advantages: "Une fenêtre et une palette : la palette prolonge la poursuite quand la fenêtre est bloquée.", risks: "Le tueur peut couper par l'intérieur (raccourci) selon l'orientation des murs.", routes: "Fenêtre tant que le gain par passage est positif, palette ensuite." },
  "tl-walls": { advantages: "Bon gain au premier passage grâce à la palette.", risks: "Dépend entièrement de la palette : dangereux une fois cassée.", routes: "Faire tomber la palette au bon moment, puis quitter la structure." },
  "long-wall": { advantages: "Circuit long : le blocage par l'Entité arrive tard.", risks: "Lignes de vue longues : peu de feintes.", routes: "Garder la fenêtre comme point de retour, ne pas la reprendre trop vite." },
  "short-wall": { advantages: "Circuit court : passages fréquents.", risks: "Trois sauts rapprochés bloquent la fenêtre ; le tueur revient vite.", routes: "Utiliser la fenêtre puis rejoindre une structure voisine." },
  "isolated-pallet": { advantages: "Gain ponctuel (le tueur casse ou contourne).", risks: "Pas de circuit : rien après la palette.", routes: "Palette de transition vers une autre structure." },
  "isolated-window": { advantages: "Gain ponctuel au passage.", risks: "Pas de circuit de retour.", routes: "Fenêtre de transition." },
};

function LoopLibrary({ analysis, onPick }: { analysis: LoopAnalysis; onPick: (id: string) => void }) {
  return <div className="map-analysis-tool">
    <p className="map-analysis-note">Les types sont reconnus par la géométrie (circuits, fenêtres, palettes) et, pour la cabane, par le nom de l'emplacement. Les emplacements changent d'une partie à l'autre : apprenez à reconnaître la forme, pas la position.</p>
    {TYPE_RULES.map((rule) => {
      const found = analysis.structures.filter((structure) => structure.kind === rule.kind);
      const text = LIBRARY_TEXT[rule.kind]!;
      return <details key={rule.kind} className="map-analysis-details">
        <summary>{rule.label} ({found.length} sur cette variante)</summary>
        <p className="map-analysis-note"><strong>Reconnaissance :</strong> {rule.rule}</p>
        <p className="map-analysis-note"><strong>Itinéraires :</strong> {text.routes}</p>
        <p className="map-analysis-note"><strong>Avantages :</strong> {text.advantages}</p>
        <p className="map-analysis-note"><strong>Risques :</strong> {text.risks}</p>
        {found.length ? <ul className="map-analysis-objects">{found.map((structure) => <li key={structure.id}>
          <button type="button" className="map-link" onClick={() => onPick(structure.id)}>Voir {structure.id}</button>
          <span>{LOOP_CLASS_LABELS[structure.classWithPallets]} → sans palette : {LOOP_CLASS_LABELS[structure.classWithoutPallets]}</span>
        </li>)}</ul> : <p className="map-analysis-note">Absent de cette variante.</p>}
      </details>;
    })}
  </div>;
}

// ── Heat maps ─────────────────────────────────────────────────────────────────────────────────

type HeatMode = "hooks" | "basement" | "dead";

export function HeatmapTool({ context, initial }: { context: ToolContext; initial: HeatMode }) {
  const { client, ready, setOverlay, setHandler } = context;
  const [mode] = useState<HeatMode>(initial);
  const [withPerks, setWithPerks] = useState(true);
  const [lead, setLead] = useState(10);
  const [query, setQuery] = useState<{ point: Point3; result: { wiggleTime: number; hooks: { id: string; time: number; margin: number }[]; path: Point3[] } | null } | null>(null);
  const args = mode === "dead" ? { leadMetres: lead } : { basementOnly: mode === "basement", withPerks };
  const { value, error, busy } = useRequest<HookField | DeadZoneField>(context, mode === "dead" ? "deadZones" : "hooks", args, [mode, withPerks, lead]);

  const stops: ScaleStop[] = useMemo(() => {
    if (mode === "dead") return [
      { value: -5, color: [220, 50, 50], label: "zone morte" },
      { value: 0, color: [255, 150, 40], label: "0 s" },
      { value: 3, color: [240, 220, 70], label: "3 s" },
      { value: 8, color: [60, 210, 120], label: "≥ 8 s de marge" },
    ];
    const field = value as HookField | null;
    return field?.legend.map((item) => ({ value: item.value, color: item.color, label: item.label })) ?? [];
  }, [value, mode]);

  useEffect(() => {
    if (!value) return;
    const geometry = ready.layers[value.values.layer];
    const field = compactField(geometry.positions, colorize(value.values.values, stops, 170));
    const lines: OverlayLine[] = query?.result?.path.length ? [{ points: query.result.path, color: "#ffffff", width: 4, onTop: true }] : [];
    const markers: OverlayMarker[] = query ? [{ position: query.point, color: "#ffffff", radius: 30, onTop: true }] : [];
    setOverlay({ field: { ...field, size: ready.meta.grid.cellSize }, lines, markers });
  }, [value, stops, query]);

  useEffect(() => {
    if (mode === "dead") { setHandler(null); return; }
    setHandler({
      onClick: (point) => {
        if (!point) return;
        setQuery({ point, result: null });
        client.request<{ wiggleTime: number; hooks: { id: string; time: number; margin: number }[]; path: Point3[] } | null>("hookQuery", { point, basementOnly: mode === "basement" }, "hookQuery")
          .then((result) => setQuery({ point, result })).catch(() => undefined);
      },
    });
    return () => setHandler(null);
  }, [mode]);

  const hooks = mode !== "dead" ? (value as HookField | null) : null;
  const dead = mode === "dead" ? (value as DeadZoneField | null) : null;
  return <div className="map-analysis-tool">
    {mode !== "dead" ? <label className="map-switch"><input type="checkbox" checked={withPerks} onChange={(event) => setWithPerks(event.target.checked)} /> Avec les compétences du scénario (comparer avec / sans)</label>
      : <label className="map-analysis-field"><span>Avance du survivant sur le tueur (m)</span><input type="number" min={2} max={30} value={lead} onChange={(event) => setLead(Math.max(2, Number(event.target.value) || 2))} /></label>}
    {busy ? <p className="map-analysis-note" role="status">Calcul de la carte…</p> : null}
    {error ? <p className="map-warning">{error}</p> : null}
    {stops.length ? <Legend stops={stops} title={mode === "dead" ? "Marge avant d'être rattrapé en atteignant une ressource" : "Temps de transport jusqu'au crochet le plus rapide"} /> : null}
    {hooks ? <dl className="map-analysis-values">
      <div><dt>Crochets disponibles</dt><dd>{hooks.hooks.length}</dd></div>
      <div><dt>Temps pour se libérer</dt><dd>{hooks.wiggleTime.toFixed(1)} s</dd></div>
      <div><dt>Surface au-delà de ce temps</dt><dd>{Math.round(hooks.escapeShare * 100)} %</dd></div>
    </dl> : null}
    {dead ? <dl className="map-analysis-values">
      <div><dt>Ressources exploitables</dt><dd>{dead.resources}</dd></div>
      <div><dt>Course avant d'être rattrapé</dt><dd>{dead.runTime.toFixed(1)} s</dd></div>
      <div><dt>Zones mortes</dt><dd>{Math.round(dead.shares.dead * 100)} %</dd></div>
      <div><dt>Zones risquées (0 à 3 s)</dt><dd>{Math.round(dead.shares.risky * 100)} %</dd></div>
      <div><dt>Zones favorables</dt><dd>{Math.round(dead.shares.favourable * 100)} %</dd></div>
    </dl> : null}
    {mode !== "dead" ? <p className="map-analysis-hint">Cliquez sur un point : crochet optimal, trajet, alternatives et marge.</p> : <p className="map-analysis-note">Modes favorable / prudent : Scénario › Édition de scénario (palettes inconnues comptées disponibles ou absentes). La carte se recalcule à chaque changement d'état.</p>}
    {query?.result ? <dl className="map-analysis-values">
      {query.result.hooks.map((hook, index) => <div key={hook.id}><dt>{index === 0 ? "Crochet optimal" : `Alternative ${index}`} ({hook.id})</dt><dd>{hook.time.toFixed(1)} s · marge {hook.margin >= 0 ? `${hook.margin.toFixed(1)} s pour le tueur` : `libération possible (${(-hook.margin).toFixed(1)} s)`}</dd></div>)}
    </dl> : query ? <p className="map-analysis-note">Aucun crochet atteignable depuis ce point.</p> : null}
    {(hooks ?? dead) ? <details className="map-analysis-details"><summary>Hypothèses et limites</summary><ul>{(hooks ?? dead)!.assumptions.map((item) => <li key={item}>{item}</li>)}</ul></details> : null}
  </div>;
}

export const AntiHookTool = ({ context }: { context: ToolContext }) => <HeatmapTool context={context} initial="hooks" />;
export const BasementTool = ({ context }: { context: ToolContext }) => <HeatmapTool context={context} initial="basement" />;
export const DeadZoneTool = ({ context }: { context: ToolContext }) => <HeatmapTool context={context} initial="dead" />;

// ── Chase routes ──────────────────────────────────────────────────────────────────────────────

const ROUTE_COLORS = ["#38d996", "#5ad1ff", "#b197fc", "#ffa94d", "#f783ac", "#ffe066"];

export function ChaseTool({ context }: { context: ToolContext }) {
  const { scenario, setOverlay, setHandler } = context;
  const [strategies, setStrategies] = useState<ChaseStrategy[]>(["maxFirstHit", "nearestLoop", "savePallets", "breakSight"]);
  const [selected, setSelected] = useState(0);
  const [placing, setPlacing] = useState<"survivor" | "killer" | null>(null);
  const ready = scenario.survivor.position && scenario.killer.position;
  const { value, error, busy } = useRequest<ChaseResult>(context, "chase", ready ? { survivor: scenario.survivor.position, killer: scenario.killer.position, strategies } : null, [scenario.survivor.position, scenario.killer.position, strategies.join(",")]);

  useEffect(() => {
    setHandler(placing ? { onClick: (point) => { if (!point) return; context.setScenario({ ...scenario, [placing]: { ...scenario[placing], position: point } }); setPlacing(placing === "survivor" && !scenario.killer.position ? "killer" : null); } } : null);
    return () => setHandler(null);
  }, [placing, scenario]);
  useEffect(() => { if (!ready) setPlacing(scenario.survivor.position ? "killer" : "survivor"); }, []);

  useEffect(() => {
    if (!value) { setOverlay(null); return; }
    const lines: OverlayLine[] = [];
    const markers: OverlayMarker[] = [];
    value.routes.forEach((route, index) => {
      const active = index === selected;
      lines.push({ points: route.path, color: active ? "#38d996" : ROUTE_COLORS[(index + 1) % ROUTE_COLORS.length]!, width: active ? 5 : 2, onTop: true, opacity: active ? 1 : 0.5 });
      if (active && route.killerPath.length > 1) lines.push({ points: route.killerPath, color: "#ff4d4d", width: 3, dashed: true, onTop: true });
      if (active) for (const point of route.danger) markers.push({ position: point, color: "#ff9f1a", radius: 35, onTop: true });
    });
    setOverlay({ lines, markers });
  }, [value, selected]);

  const route = value?.routes[selected];
  return <div className="map-analysis-tool">
    <div className="map-analysis-row">
      <button type="button" className="map-tool" aria-pressed={placing === "survivor"} onClick={() => setPlacing("survivor")}>{scenario.survivor.position ? "Déplacer le survivant" : "Placer le survivant"}</button>
      <button type="button" className="map-tool" aria-pressed={placing === "killer"} onClick={() => setPlacing("killer")}>{scenario.killer.position ? "Déplacer le tueur" : "Placer le tueur"}</button>
    </div>
    {placing ? <p className="map-analysis-hint">Cliquez sur la map pour placer le {placing === "survivor" ? "survivant" : "tueur"}.</p> : null}
    <details className="map-analysis-details"><summary>Stratégies ({strategies.length})</summary>
      <div style={{ display: "grid", gap: 2 }}>{(Object.keys(STRATEGY_LABELS) as ChaseStrategy[]).map((strategy) => <label key={strategy} className="map-switch"><input type="checkbox" checked={strategies.includes(strategy)} onChange={(event) => setStrategies(event.target.checked ? [...strategies, strategy] : strategies.filter((item) => item !== strategy))} /> {STRATEGY_LABELS[strategy]}</label>)}</div>
    </details>
    <p className="map-analysis-note">Tueur, état de santé, compétences, palettes et fenêtres : Scénario › Édition de scénario.</p>
    {busy ? <p className="map-analysis-note" role="status">Calcul des routes…</p> : null}
    {error ? <p className="map-warning">{error}</p> : null}
    {value ? <>
      <ol className="map-measures">{value.routes.map((item, index) => <li key={item.strategy} className={index === selected ? "is-active" : ""} onClick={() => setSelected(index)} style={{ cursor: "pointer" }}>
        <header><span className="map-swatch" style={{ background: index === selected ? "#38d996" : ROUTE_COLORS[(index + 1) % ROUTE_COLORS.length] }} /><strong>{STRATEGY_LABELS[item.strategy]}</strong></header>
        <span className="map-analysis-note">{item.structureLabel}{item.loopClass ? ` · ${LOOP_CLASS_LABELS[item.loopClass]}` : ""} · {formatMetres(item.distance)} en {item.travelTime.toFixed(1)} s · avance à l'arrivée {item.arrivalLead.toFixed(1)} s</span>
        <span className="map-analysis-note">Avant d'être touché : {range(item.firstHit)}{item.down ? ` · au sol : ${range(item.down)}` : ""}</span>
      </li>)}</ol>
      {route ? <section className="map-analysis-values" style={{ display: "grid", gap: 4 }}>
        <strong>Pourquoi cette route</strong>
        <ul className="map-analysis-note" style={{ margin: 0, paddingLeft: 16 }}>{route.reasons.map((item) => <li key={item}>{item}</li>)}</ul>
        {route.risks.length ? <><strong>Risques</strong><ul className="map-analysis-note" style={{ margin: 0, paddingLeft: 16 }}>{route.risks.map((item) => <li key={item}>{item}</li>)}</ul></> : null}
        {route.next ? <span className="map-analysis-note">Ensuite : {route.next.structureLabel} à {route.next.time.toFixed(1)} s.</span> : null}
        <span className="map-analysis-note">Vert : route recommandée · gris : alternatives · rouge pointillé : trajet du tueur · orange : zones d'interception.</span>
      </section> : null}
      <details className="map-analysis-details"><summary>Hypothèses</summary><ul>{value.assumptions.map((item) => <li key={item}>{item}</li>)}</ul></details>
    </> : !ready ? <p className="map-analysis-note">Placez le survivant et le tueur pour calculer les routes.</p> : null}
  </div>;
}
