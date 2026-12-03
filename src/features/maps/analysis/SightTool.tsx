import { useEffect, useState } from "react";
import type { OverlayLine, OverlayMarker } from "../../../app/map-viewer/analysis-overlay.js";
import { StaleResultError } from "../../../app/map-analysis/client.js";
import type { NodeValues, Point3 } from "../../../services/map-analysis/session.js";
import type { SightResult } from "../../../services/map-analysis/visibility.js";
import { categorical, compactField, formatMetres } from "./colors.js";
import type { ToolContext } from "./context.js";

type SightMode = "viewshed" | "line";
const OBSERVER_COLORS = ["#ffffff", "#ffd43b"];

export function SightTool({ context }: { context: ToolContext }) {
  const { client, setOverlay, setHandler, ready, revision } = context;
  const [mode, setMode] = useState<SightMode>("viewshed");
  const [observers, setObservers] = useState<Point3[]>([]);
  const [eyeHeight, setEyeHeight] = useState(150);
  const [targetHeight, setTargetHeight] = useState(100);
  const [radius, setRadius] = useState(40);
  const [fields, setFields] = useState<(NodeValues | null)[]>([]);
  const [line, setLine] = useState<{ a: Point3 | null; b: Point3 | null; result: SightResult | null }>({ a: null, b: null, result: null });
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    setHandler({
      onClick: (point) => {
        if (!point) return;
        if (mode === "viewshed") setObservers((current) => (current.length >= 2 ? [point] : [...current, point]));
        else setLine((current) => (current.a === null || current.b !== null ? { a: point, b: null, result: null } : { a: current.a, b: point, result: null }));
      },
    });
    return () => setHandler(null);
  }, [mode]);

  useEffect(() => {
    if (mode !== "viewshed") return;
    setError(null);
    Promise.all(observers.map((observer, index) => client.request<NodeValues>("viewshed", { observer, eyeHeight, targetHeight, radius: radius * 100 }, `viewshed:${index}`)))
      .then((values) => setFields(values))
      .catch((reason: unknown) => { if (!(reason instanceof StaleResultError)) setError(reason instanceof Error ? reason.message : String(reason)); });
  }, [observers, eyeHeight, targetHeight, radius, mode, revision]);

  useEffect(() => {
    if (mode !== "line" || !line.a || !line.b || line.result) return;
    const a: Point3 = [line.a[0], line.a[1], line.a[2] + eyeHeight];
    const b: Point3 = [line.b[0], line.b[1], line.b[2] + targetHeight];
    client.request<SightResult | null>("sight", { a, b }, "sight").then((result) => {
      if (!result) { setError("Occultants non chargés."); return; }
      setLine((current) => ({ ...current, result }));
    }).catch((reason: unknown) => { if (!(reason instanceof StaleResultError)) setError(reason instanceof Error ? reason.message : String(reason)); });
  }, [line, mode, eyeHeight, targetHeight]);

  useEffect(() => {
    const markers: OverlayMarker[] = [];
    const lines: OverlayLine[] = [];
    if (mode === "viewshed") {
      observers.forEach((observer, index) => markers.push({ position: observer, color: OBSERVER_COLORS[index]!, radius: 30, height: eyeHeight, onTop: true }));
      const geometry = ready.layers.survivor;
      const field = fields[0];
      if (field) {
        // Two observers: combined classes (seen by A, by B, by both, by none).
        const values = new Float32Array(field.values.length).fill(NaN);
        const second = fields[1];
        for (let index = 0; index < values.length; index += 1) {
          const a = field.values[index]!;
          if (Number.isNaN(a)) continue;
          if (!second) { values[index] = a; continue; }
          const b = second.values[index]!;
          const seenA = a >= 1, seenB = !Number.isNaN(b) && b >= 1;
          values[index] = seenA && seenB ? 12 : seenA ? 10 : seenB ? 11 : 0;
        }
        const colors = categorical(values, { 0: [200, 40, 40, 90], 1: [60, 220, 120, 150], 2: [240, 200, 40, 160], 10: [80, 200, 255, 150], 11: [255, 210, 60, 150], 12: [60, 230, 120, 170] });
        setOverlay({ field: { ...compactField(geometry.positions, colors), size: ready.meta.grid.cellSize }, markers });
        return;
      }
    } else {
      if (line.a) markers.push({ position: line.a, color: "#ffffff", radius: 25, height: eyeHeight, onTop: true });
      if (line.a && line.b) {
        markers.push({ position: line.b, color: "#ffd43b", radius: 25, height: targetHeight, onTop: true });
        const a = [line.a[0], line.a[1], line.a[2] + eyeHeight];
        const b = [line.b[0], line.b[1], line.b[2] + targetHeight];
        const visible = line.result?.visible;
        lines.push({ points: [a, line.result?.hit ?? b], color: visible === false ? "#ff4d4d" : "#4dff88", width: 3, onTop: true, lift: 0 });
        if (line.result?.hit) lines.push({ points: [line.result.hit, b], color: "#ff4d4d", width: 1, dashed: true, onTop: true, lift: 0 });
      }
    }
    setOverlay({ markers, lines });
  }, [fields, observers, line, mode, eyeHeight, targetHeight]);

  const stats = (field: NodeValues | null | undefined) => {
    if (!field) return null;
    let visible = 0, foliage = 0, hidden = 0;
    for (const value of field.values) { if (Number.isNaN(value)) continue; if (value === 1) visible += 1; else if (value === 2) foliage += 1; else hidden += 1; }
    const total = visible + foliage + hidden || 1;
    return { visible: visible / total, foliage: foliage / total, hidden: hidden / total };
  };

  return <div className="map-analysis-tool">
    <div className="map-segmented" role="group" aria-label="Analyse de visibilité">
      <button type="button" aria-pressed={mode === "viewshed"} onClick={() => setMode("viewshed")}>Zones visibles</button>
      <button type="button" aria-pressed={mode === "line"} onClick={() => setMode("line")}>Entre deux points</button>
    </div>
    <p className="map-analysis-hint">{mode === "viewshed" ? "Cliquez pour placer un point d'observation (un second clic ajoute un point à comparer, un troisième recommence)." : "Cliquez sur l'observateur puis sur la cible."}</p>
    <label className="map-analysis-field"><span>Hauteur des yeux de l'observateur (cm)</span><input type="number" min={0} max={400} step={10} value={eyeHeight} onChange={(event) => setEyeHeight(Number(event.target.value) || 0)} /></label>
    <label className="map-analysis-field"><span>Hauteur visée sur la cible (cm)</span><input type="number" min={0} max={300} step={10} value={targetHeight} onChange={(event) => setTargetHeight(Number(event.target.value) || 0)} /></label>
    {mode === "viewshed" ? <label className="map-analysis-field"><span>Rayon étudié (m)</span><input type="number" min={5} max={80} step={5} value={radius} onChange={(event) => setRadius(Math.min(80, Math.max(5, Number(event.target.value) || 5)))} /></label> : null}
    {error ? <p className="map-warning">{error}</p> : null}
    {mode === "viewshed" ? fields.map((field, index) => {
      const share = stats(field);
      return share ? <dl key={index} className="map-analysis-values">
        <div><dt><span className="map-dot" style={{ background: OBSERVER_COLORS[index] }} />Observateur {index + 1} · visible</dt><dd>{Math.round(share.visible * 100)} %</dd></div>
        <div><dt>Derrière la végétation</dt><dd>{Math.round(share.foliage * 100)} %</dd></div>
        <div><dt>Masqué</dt><dd>{Math.round(share.hidden * 100)} %</dd></div>
      </dl> : null;
    }) : line.result ? <dl className="map-analysis-values">
      <div><dt>Ligne de vue</dt><dd>{line.result.visible ? "dégagée" : "bloquée"}</dd></div>
      {line.a && line.b ? <div><dt>Distance</dt><dd>{formatMetres(Math.hypot(line.b[0] - line.a[0], line.b[1] - line.a[1], line.b[2] + targetHeight - line.a[2] - eyeHeight))}</dd></div> : null}
      {line.result.foliage > 0 ? <div><dt>Végétation traversée</dt><dd>≈ {formatMetres(line.result.foliage)}</dd></div> : null}
    </dl> : null}
    {mode === "viewshed" && fields.length === 2 ? <p className="map-analysis-note">Bleu : vu seulement par 1 · jaune : seulement par 2 · vert : par les deux · rouge : par aucun.</p> : mode === "viewshed" ? <p className="map-analysis-note">Vert : visible · jaune : derrière la végétation (masqué à l'œil, pas à un tracé) · rouge : masqué par un obstacle opaque.</p> : null}
    <p className="map-analysis-note">Visibilité géométrique calculée sur les collisions qui bloquent le canal de visibilité du jeu. L'éclairage, le brouillard, les effets visuels et la lecture d'aura ne sont pas pris en compte. Un obstacle bas sous la ligne des yeux ne masque pas.</p>
  </div>;
}
