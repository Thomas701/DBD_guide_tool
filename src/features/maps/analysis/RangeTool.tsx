import { useEffect, useState } from "react";
import { StaleResultError } from "../../../app/map-analysis/client.js";
import type { ProfileKind } from "../../../services/map-analysis/profiles.js";
import type { NodeValues, Point3, RangeKind } from "../../../services/map-analysis/session.js";
import { colorize, compactField, formatMetres } from "./colors.js";
import { PROFILE_LABELS, type ToolContext } from "./context.js";

const KINDS: { id: RangeKind; label: string; hint: string }[] = [
  { id: "geometric", label: "Portée géométrique", hint: "Toutes les surfaces à moins de la distance choisie, murs ignorés (rayon de terreur, portée d'une compétence qui traverse les obstacles)." },
  { id: "travel", label: "Portée parcourable", hint: "Surfaces atteignables en se déplaçant (collisions, fenêtres et palettes du scénario), en distance ou en temps." },
  { id: "sight", label: "Portée avec ligne de vue", hint: "Surfaces à portée ET visibles depuis le centre (occultants opaques du jeu ; la végétation ne bloque pas)." },
];

export function RangeTool({ context }: { context: ToolContext }) {
  const { client, setOverlay, setHandler, revision, ready, killer } = context;
  const [centre, setCentre] = useState<Point3 | null>(null);
  const [kind, setKind] = useState<RangeKind>("geometric");
  const [limitType, setLimitType] = useState<"distance" | "time">("distance");
  const [value, setValue] = useState(killer.terrorRadius ?? 32);
  const [profile, setProfile] = useState<ProfileKind>("survivor");
  const [spherical, setSpherical] = useState(true);
  const [eyeHeight, setEyeHeight] = useState(150);
  const [result, setResult] = useState<NodeValues | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    setHandler({ onClick: (point) => { if (point) setCentre(point); } });
    return () => setHandler(null);
  }, []);

  useEffect(() => {
    if (!centre) { setOverlay(null); setResult(null); return; }
    const limit = limitType === "distance" ? value * 100 : value;
    setError(null);
    client.request<NodeValues>("range", { centre, kind, limit: { type: kind === "travel" ? limitType : "distance", value: kind === "travel" ? limit : value * 100 }, profile, spherical, eyeHeight, targetHeight: 100 }, "range")
      .then((values) => {
        setResult(values);
        const geometry = ready.layers[values.layer];
        const scaled = new Float32Array(values.values.length);
        const max = kind === "travel" ? limit : value * 100;
        for (let index = 0; index < scaled.length; index += 1) scaled[index] = values.values[index]! / max;
        const field = compactField(geometry.positions, colorize(scaled, [{ value: 0, color: [90, 230, 255], label: "" }, { value: 1, color: [150, 80, 255], label: "" }], 150));
        setOverlay({
          field: { ...field, size: ready.meta.grid.cellSize, onTop: false },
          markers: [{ position: centre, color: "#ffffff", radius: 30, onTop: true }],
          circles: kind !== "travel" ? [{ centre, radius: value * 100, color: "#c9b6ff", width: 2 }] : [],
        });
      })
      .catch((reason: unknown) => { if (!(reason instanceof StaleResultError)) setError(reason instanceof Error ? reason.message : String(reason)); });
  }, [centre, kind, limitType, value, profile, spherical, eyeHeight, revision]);

  const presets = [
    killer.terrorRadius ? { label: `Rayon de terreur (${killer.label}, ${killer.terrorRadius} m)`, value: killer.terrorRadius } : null,
    { label: "Distance de fente approximative (6 m, fiabilité 5)", value: 6 },
    { label: "Rayon de camping du crochet (24 m)", value: 24 },
  ].filter(Boolean) as { label: string; value: number }[];

  return <div className="map-analysis-tool">
    <p className="map-analysis-hint">Cliquez sur la map pour placer le centre.</p>
    <div className="map-segmented map-analysis-kinds" role="group" aria-label="Type de portée">
      {KINDS.map((item) => <button key={item.id} type="button" aria-pressed={kind === item.id} onClick={() => setKind(item.id)}>{item.label}</button>)}
    </div>
    <p className="map-analysis-note">{KINDS.find((item) => item.id === kind)?.hint}</p>
    {kind === "travel" ? <>
      <label className="map-analysis-field"><span>Profil</span>
        <select value={profile} onChange={(event) => setProfile(event.target.value as ProfileKind)}>{(Object.keys(PROFILE_LABELS) as ProfileKind[]).map((item) => <option key={item} value={item}>{PROFILE_LABELS[item]}</option>)}</select>
      </label>
      <div className="map-segmented" role="group" aria-label="Limite">
        <button type="button" aria-pressed={limitType === "distance"} onClick={() => setLimitType("distance")}>Distance</button>
        <button type="button" aria-pressed={limitType === "time"} onClick={() => setLimitType("time")}>Temps</button>
      </div>
    </> : null}
    <label className="map-analysis-field"><span>{kind === "travel" && limitType === "time" ? "Temps (s)" : "Distance (m)"}</span>
      <input type="number" min={0.5} max={200} step={0.5} value={value} onChange={(event) => setValue(Math.max(0.5, Number(event.target.value) || 0.5))} />
    </label>
    {kind !== "travel" ? <div className="map-analysis-presets">{presets.map((preset) => <button key={preset.label} type="button" className="map-link" onClick={() => { setValue(preset.value); }}>{preset.label}</button>)}</div> : null}
    {kind === "geometric" ? <label className="map-switch"><input type="checkbox" checked={spherical} onChange={(event) => setSpherical(event.target.checked)} /> Sphère (dénivelé compris) plutôt que cylindre</label> : null}
    {kind === "sight" ? <label className="map-analysis-field"><span>Hauteur des yeux au centre (cm)</span><input type="number" min={0} max={400} step={10} value={eyeHeight} onChange={(event) => setEyeHeight(Number(event.target.value) || 0)} /></label> : null}
    {error ? <p className="map-warning">{error}</p> : null}
    {result ? <dl className="map-analysis-values">
      <div><dt>Surface couverte</dt><dd>{result.area.toLocaleString("fr-FR", { maximumFractionDigits: 0 })} m²</dd></div>
      <div><dt>Couche</dt><dd>{result.layer === "survivor" ? "sol praticable (survivant)" : "sol praticable (tueur)"}</dd></div>
      {kind !== "travel" ? <div><dt>Rayon</dt><dd>{formatMetres(value * 100)}</dd></div> : null}
    </dl> : null}
    <p className="map-analysis-note">Une portée géométrique n'applique aucun obstacle : c'est le cas des effets qui traversent les murs dans le jeu. Les autres types ne s'appliquent qu'aux effets réellement bloqués par le décor.</p>
  </div>;
}
