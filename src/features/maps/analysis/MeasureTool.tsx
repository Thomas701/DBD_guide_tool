import { useEffect, useRef, useState } from "react";
import type { OverlayLine, OverlayMarker } from "../../../app/map-viewer/analysis-overlay.js";
import { StaleResultError } from "../../../app/map-analysis/client.js";
import type { MeasureMode, MeasureResult, Point3 } from "../../../services/map-analysis/session.js";
import { formatMetres, formatSeconds } from "./colors.js";
import { nearestOnScreen, PROFILE_COLORS, PROFILE_LABELS, type ToolContext } from "./context.js";

const MODES: { id: MeasureMode; label: string; hint: string }[] = [
  { id: "horizontal", label: "Distance horizontale", hint: "Distance au sol vue de dessus, obstacles ignorés." },
  { id: "3d", label: "Distance 3D (vol d'oiseau)", hint: "Ligne droite entre les points, dénivelé compris, obstacles ignorés." },
  { id: "height", label: "Différence de hauteur", hint: "Écart vertical entre le premier et le dernier point." },
  { id: "survivor", label: "Parcourable · survivant", hint: "Chemin le plus rapide d'un survivant (collisions du jeu, fenêtres, palettes du scénario)." },
  { id: "killer", label: "Parcourable · tueur", hint: "Chemin le plus rapide du tueur choisi (fenêtres plus lentes, palettes tombées à casser)." },
  { id: "carrier", label: "Parcourable · transport", hint: "Tueur portant un survivant : pas de fenêtre, vitesse de transport." },
];
const MEASURE_COLORS = ["#ffe066", "#5ad1ff", "#ff7ae0", "#9dff6a", "#ffa94d", "#b197fc"];

interface Measure {
  id: number;
  mode: MeasureMode;
  closed: boolean;
  points: Point3[];
  result: MeasureResult | null;
  error: string | null;
}

export function MeasureTool({ context }: { context: ToolContext }) {
  const { client, engine, setOverlay, setHandler, revision } = context;
  const [mode, setMode] = useState<MeasureMode>("survivor");
  const [measures, setMeasures] = useState<Measure[]>([]);
  const [activeId, setActiveId] = useState<number | null>(null);
  const nextId = useRef(1);
  const measuresRef = useRef(measures);
  measuresRef.current = measures;
  const drag = useRef<{ id: number; index: number } | null>(null);

  const compute = (measure: Measure) => {
    if (measure.points.length < (measure.mode === "height" ? 2 : 2)) { update(measure.id, { result: null }); return; }
    client.request<MeasureResult>("measure", { points: measure.points, mode: measure.mode, closed: measure.closed }, `measure:${measure.id}`)
      .then((result) => update(measure.id, { result, error: null }))
      .catch((error: unknown) => { if (!(error instanceof StaleResultError)) update(measure.id, { error: error instanceof Error ? error.message : String(error) }); });
  };
  const update = (id: number, patch: Partial<Measure>) => setMeasures((list) => list.map((item) => (item.id === id ? { ...item, ...patch } : item)));
  const replace = (measure: Measure) => { setMeasures((list) => list.map((item) => (item.id === measure.id ? measure : item))); compute(measure); };

  // The scenario changed (pallets, killer…): every travel measure is recomputed.
  useEffect(() => { for (const measure of measuresRef.current) compute(measure); }, [revision]);

  useEffect(() => {
    setHandler({
      onClick: (point) => {
        if (!point) return;
        const list = measuresRef.current;
        let active = list.find((item) => item.id === activeId);
        if (!active) {
          active = { id: nextId.current++, mode, closed: false, points: [], result: null, error: null };
          setMeasures([...list, active]);
          setActiveId(active.id);
        }
        const next = { ...active, points: [...active.points, point] };
        setMeasures((current) => (current.some((item) => item.id === next.id) ? current.map((item) => (item.id === next.id ? next : item)) : [...current, next]));
        compute(next);
      },
      onDragStart: (clientX, clientY) => {
        for (const measure of measuresRef.current) {
          const index = nearestOnScreen(engine, measure.points, clientX, clientY);
          if (index !== -1) { drag.current = { id: measure.id, index }; return true; }
        }
        return false;
      },
      onDrag: (point) => {
        const target = drag.current;
        if (!point || !target) return;
        const measure = measuresRef.current.find((item) => item.id === target.id);
        if (!measure) return;
        const points = measure.points.slice();
        points[target.index] = point;
        replace({ ...measure, points });
      },
      onDragEnd: () => { drag.current = null; },
    });
    return () => setHandler(null);
  }, [activeId, mode]);

  useEffect(() => {
    const lines: OverlayLine[] = [];
    const markers: OverlayMarker[] = [];
    measures.forEach((measure, index) => {
      const color = MEASURE_COLORS[index % MEASURE_COLORS.length]!;
      const ring = measure.closed && measure.points.length >= 3 ? [...measure.points, measure.points[0]!] : measure.points;
      const travel = measure.mode === "survivor" || measure.mode === "killer" || measure.mode === "carrier";
      lines.push({ points: ring, color, width: travel ? 1.5 : 3, dashed: travel, onTop: true, lift: 20, opacity: travel ? 0.7 : 1 });
      if (travel) for (const segment of measure.result?.segments ?? []) if (segment.path) lines.push({ points: segment.path, color: PROFILE_COLORS[measure.mode as keyof typeof PROFILE_COLORS], width: 4, onTop: true, lift: 30 });
      for (const point of measure.points) markers.push({ position: point, color, radius: 22, onTop: true });
    });
    setOverlay({ lines, markers });
  }, [measures]);

  const active = measures.find((item) => item.id === activeId) ?? null;
  return <div className="map-analysis-tool">
    <p className="map-analysis-hint">Cliquez sur la map pour poser des points ; faites glisser un point pour le déplacer. Chaque mesure garde son mode.</p>
    <label className="map-analysis-field"><span>Mode des nouvelles mesures</span>
      <select value={mode} onChange={(event) => setMode(event.target.value as MeasureMode)}>
        {MODES.map((item) => <option key={item.id} value={item.id}>{item.label}</option>)}
      </select>
    </label>
    <p className="map-analysis-note">{MODES.find((item) => item.id === mode)?.hint}</p>
    <div className="map-analysis-actions">
      <button type="button" className="map-tool" onClick={() => setActiveId(null)} disabled={!active}>Nouvelle mesure</button>
      <button type="button" className="map-tool" onClick={() => { setMeasures([]); setActiveId(null); }} disabled={!measures.length}>Tout effacer</button>
    </div>
    <ol className="map-measures">
      {measures.map((measure, index) => {
        const result = measure.result;
        return <li key={measure.id} className={measure.id === activeId ? "is-active" : ""}>
          <header>
            <span className="map-swatch" style={{ background: MEASURE_COLORS[index % MEASURE_COLORS.length] }} />
            <button type="button" className="map-link" onClick={() => setActiveId(measure.id)} title="Ajouter des points à cette mesure">{MODES.find((item) => item.id === measure.mode)?.label}</button>
            <button type="button" className="map-icon-button" onClick={() => { setMeasures(measures.filter((item) => item.id !== measure.id)); if (activeId === measure.id) setActiveId(null); }} aria-label="Supprimer la mesure">✕</button>
          </header>
          <label className="map-switch"><input type="checkbox" checked={measure.closed} onChange={(event) => replace({ ...measure, closed: event.target.checked })} /> Fermer (périmètre, superficie, longueur de boucle)</label>
          {measure.points.length < 2 ? <p className="map-analysis-note">{measure.points.length} point · ajoutez-en au moins un autre.</p> : null}
          {measure.error ? <p className="map-warning">{measure.error}</p> : null}
          {result ? <dl className="map-analysis-values">
            <div><dt>{measure.mode === "height" ? "Dénivelé" : measure.mode === "3d" ? "Distance 3D" : measure.mode === "horizontal" ? "Distance horizontale" : "Distance parcourue"}</dt><dd>{formatMetres(result.distance)}</dd></div>
            {measure.mode !== "height" ? <div><dt>Dénivelé (premier → dernier)</dt><dd>{formatMetres(result.height)}</dd></div> : null}
            {result.area !== null ? <div><dt>Superficie (vue de dessus)</dt><dd>{result.area.toLocaleString("fr-FR", { maximumFractionDigits: 1 })} m²</dd></div> : null}
            {result.perimeter !== null ? <div><dt>Périmètre</dt><dd>{formatMetres(result.perimeter)}</dd></div> : null}
            {(["survivor", "killer", "carrier"] as const).map((kind) => <div key={kind}><dt><span className="map-dot" style={{ background: PROFILE_COLORS[kind] }} />{PROFILE_LABELS[kind]} ({(result.speeds[kind] / 100).toLocaleString("fr-FR", { maximumFractionDigits: 2 })} m/s)</dt><dd>{formatSeconds(result.times[kind])}</dd></div>)}
            {result.segments.some((segment) => segment.edges.length) ? <div><dt>Interactions</dt><dd>{summariseEdges(result)}</dd></div> : null}
            {result.unreachable ? <p className="map-warning">{result.unreachable} segment(s) sans chemin pour ce profil (zone inaccessible ou fermée par le scénario).</p> : null}
          </dl> : null}
          {result ? <details className="map-analysis-details"><summary>Hypothèses</summary><ul>{result.assumptions.map((item) => <li key={item}>{item}</li>)}</ul></details> : null}
        </li>;
      })}
    </ol>
  </div>;
}

function summariseEdges(result: MeasureResult): string {
  const counts = new Map<string, number>();
  for (const segment of result.segments) for (const edge of segment.edges) counts.set(edge.kind, (counts.get(edge.kind) ?? 0) + 1);
  const labels: Record<string, string> = { window: "fenêtre", "pallet-vault": "saut de palette", "pallet-break": "palette cassée", "wall-break": "mur cassé", drop: "chute" };
  return [...counts].map(([kind, count]) => `${count} ${labels[kind] ?? kind}`).join(", ");
}
