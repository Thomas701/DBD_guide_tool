import { useEffect, useMemo, useRef, useState } from "react";
import type { OverlayLine, OverlayMarker } from "../../../app/map-viewer/analysis-overlay.js";
import { StaleResultError } from "../../../app/map-analysis/client.js";
import manifest from "../../../data/generated/maps-manifest.json";
import type { GeneratorAnalysis, PatrolObjective, PatrolResult } from "../../../services/map-analysis/generators.js";
import { KILLER_MODULES, type ModuleResult } from "../../../services/map-analysis/killer-modules.js";
import type { MapStatistics } from "../../../services/map-analysis/map-stats.js";
import type { Point3 } from "../../../services/map-analysis/session.js";
import { mapAssetUrl } from "../../../app/map-viewer/assets.js";
import { mapDisplayName, type MapsManifest } from "../../../services/map-catalog.js";
import { colorize, compactField, formatMetres } from "./colors.js";
import type { ToolContext } from "./context.js";

function useRun<T>(context: ToolContext, op: string, args: unknown, deps: unknown[], enabled = true) {
  const [value, setValue] = useState<T | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    if (!enabled) return;
    setBusy(true); setError(null);
    context.client.request<T>(op, args, op).then((result) => { setValue(result); setBusy(false); })
      .catch((reason: unknown) => { if (reason instanceof StaleResultError) return; setBusy(false); setError(reason instanceof Error ? reason.message : String(reason)); });
  }, [...deps, context.revision, enabled]);
  return { value, error, busy };
}

const Status = ({ busy, error, label }: { busy: boolean; error: string | null; label: string }) => <>
  {busy ? <p className="map-analysis-note" role="status">{label}</p> : null}
  {error ? <p className="map-warning">{error}</p> : null}
</>;

// ── 3-gen ─────────────────────────────────────────────────────────────────────────────────────

export function GeneratorsTool({ context }: { context: ToolContext }) {
  const { value, error, busy } = useRun<GeneratorAnalysis>(context, "generators", {}, []);
  const [selected, setSelected] = useState(0);
  useEffect(() => {
    if (!value) return;
    const position = (id: string) => value.generators.find((generator) => generator.id === id)?.position;
    const triple = value.triples[selected];
    const lines: OverlayLine[] = triple ? [{ points: [...triple.ids, triple.ids[0]].map((id) => position(id)!).filter(Boolean), color: "#ff5a5a", width: 4, onTop: true, lift: 120 }] : [];
    const markers: OverlayMarker[] = value.generators.map((generator) => ({ position: generator.position, color: generator.state === "completed" ? "#6b7280" : triple?.ids.includes(generator.id) ? "#ff5a5a" : "#ffd43b", radius: 60, onTop: true }));
    context.setOverlay({ lines, markers });
  }, [value, selected]);
  return <div className="map-analysis-tool">
    <p className="map-analysis-note">Configuration de la variante et du scénario (états « absent » / « terminé », emplacements potentiels cochés dans l'éditeur de scénario).</p>
    <Status busy={busy} error={error} label="Temps de trajet du tueur entre générateurs…" />
    {value ? <>
      {value.hypothetical ? <p className="map-warning">Configuration hypothétique : {value.generators.length} générateurs (partie standard : 7) ou emplacements ajoutés manuellement.</p> : null}
      <strong>Trios les plus faciles à défendre (patrouille la plus courte)</strong>
      <table className="map-analysis-table"><thead><tr><th>Générateurs</th><th className="num">Patrouille</th><th className="num">Vue</th><th className="num">Étages</th></tr></thead>
        <tbody>{value.triples.slice(0, 8).map((triple, index) => <tr key={triple.ids.join()} className={index === selected ? "is-selected" : ""} onClick={() => setSelected(index)} style={{ cursor: "pointer" }}>
          <td>{triple.ids.join(" · ")}</td><td className="num">{triple.patrol.toFixed(1)} s</td><td className="num">{triple.sightPairs}/3</td><td className="num">{triple.levelChanges}</td>
        </tr>)}</tbody></table>
      <strong>Générateurs prioritaires pour les survivants</strong>
      <ol className="map-analysis-note">{value.priorities.map((item) => <li key={item.id}>{item.id} — dans un trio à {Number.isFinite(item.tightestPatrol) ? `${item.tightestPatrol.toFixed(1)} s` : "—"} de patrouille</li>)}</ol>
      <strong>Combinaisons à éviter</strong>
      <ul className="map-analysis-note">{value.avoid.map((triple) => <li key={triple.ids.join()}>{triple.ids.join(" + ")} ({triple.patrol.toFixed(1)} s)</li>)}</ul>
      <details className="map-analysis-details"><summary>Hypothèses</summary><ul>{value.assumptions.map((item) => <li key={item}>{item}</li>)}</ul></details>
    </> : null}
  </div>;
}

// ── Patrol ────────────────────────────────────────────────────────────────────────────────────

const PATROL_CATEGORIES = [
  { id: "generator", label: "Générateurs" }, { id: "hook", label: "Crochets" }, { id: "exitGate", label: "Portes" },
  { id: "totem", label: "Totems" }, { id: "chest", label: "Coffres" }, { id: "locker", label: "Casiers" },
];

export function PatrolTool({ context }: { context: ToolContext }) {
  const { scene, setOverlay, setHandler } = context;
  const [categories, setCategories] = useState<string[]>(["generator"]);
  const [extra, setExtra] = useState<Point3[]>([]);
  const [objective, setObjective] = useState<PatrolObjective>("fastest");
  const [budget, setBudget] = useState(60);
  const [priority, setPriority] = useState<string[]>([]);
  const targets = useMemo(() => [
    ...scene.objects.filter((object) => categories.includes(object.category)).map((object) => ({ id: object.id, label: object.id, position: object.position as Point3, weight: priority.includes(object.id) ? 3 : 1 })),
    ...extra.map((point, index) => ({ id: `zone-${index + 1}`, label: `Zone ${index + 1}`, position: point, weight: 1 })),
  ], [scene, categories, extra, priority]);
  const { value, error, busy } = useRun<PatrolResult>(context, "patrol", { targets, objective, budget }, [targets, objective, budget], targets.length >= 2);
  useEffect(() => {
    setHandler({ onClick: (point) => { if (point) setExtra((list) => [...list, point]); } });
    return () => setHandler(null);
  }, []);
  useEffect(() => {
    if (!value) { setOverlay(null); return; }
    setOverlay({ lines: [{ points: value.path, color: "#ff8f5a", width: 4, onTop: true }], markers: targets.map((target) => ({ position: target.position, color: value.covered.includes(target.id) ? "#ffd43b" : "#6b7280", radius: 45, onTop: true })) });
  }, [value]);
  return <div className="map-analysis-tool">
    <p className="map-analysis-hint">Objectifs : catégories ci-dessous ; cliquez sur la map pour ajouter des zones de passage.</p>
    <div className="map-analysis-bulk">{PATROL_CATEGORIES.map((category) => <label key={category.id} className="map-switch"><input type="checkbox" checked={categories.includes(category.id)} onChange={(event) => setCategories(event.target.checked ? [...categories, category.id] : categories.filter((item) => item !== category.id))} /> {category.label}</label>)}</div>
    <label className="map-analysis-field"><span>Objectif d'optimisation</span>
      <select value={objective} onChange={(event) => setObjective(event.target.value as PatrolObjective)}>
        <option value="fastest">Circuit le plus rapide</option><option value="coverage">Le plus d'objectifs dans un temps donné</option><option value="priority">Privilégier les objectifs choisis</option><option value="visibility">Meilleure visibilité</option>
      </select>
    </label>
    {objective === "coverage" ? <label className="map-analysis-field"><span>Durée de la tournée (s)</span><input type="number" min={10} max={180} value={budget} onChange={(event) => setBudget(Math.max(10, Number(event.target.value) || 10))} /></label> : null}
    {objective === "priority" ? <details className="map-analysis-details"><summary>Objectifs prioritaires ({priority.length})</summary><div className="map-analysis-bulk">{targets.map((target) => <label key={target.id} className="map-switch"><input type="checkbox" checked={priority.includes(target.id)} onChange={(event) => setPriority(event.target.checked ? [...priority, target.id] : priority.filter((item) => item !== target.id))} /> {target.label}</label>)}</div></details> : null}
    {extra.length ? <button type="button" className="map-link" onClick={() => setExtra([])}>Retirer les zones ajoutées ({extra.length})</button> : null}
    <Status busy={busy} error={error} label="Calcul du circuit…" />
    {value ? <>
      <dl className="map-analysis-values">
        <div><dt>Objectifs couverts</dt><dd>{value.covered.length} / {targets.length}</dd></div>
        <div><dt>Durée de la tournée</dt><dd>{value.time.toFixed(1)} s</dd></div>
        <div><dt>Distance</dt><dd>{formatMetres(value.length)}</dd></div>
        {value.farthest ? <div><dt>Objectif le plus difficile à défendre</dt><dd>{value.farthest.id} ({value.farthest.time.toFixed(1)} s)</dd></div> : null}
      </dl>
      <ol className="map-analysis-note">{value.legs.map((leg) => <li key={`${leg.from}-${leg.to}`}>{leg.from} → {leg.to} : {leg.time.toFixed(1)} s</li>)}</ol>
      <details className="map-analysis-details"><summary>Hypothèses</summary><ul>{value.assumptions.map((item) => <li key={item}>{item}</li>)}</ul></details>
    </> : targets.length < 2 ? <p className="map-analysis-note">Choisissez au moins deux objectifs.</p> : null}
  </div>;
}

// ── Killer powers ─────────────────────────────────────────────────────────────────────────────

const STATUS_LABELS = { complete: "complètement modélisé", partial: "partiellement modélisé", unsupported: "non pris en charge" } as const;

export function KillerPowersTool({ context }: { context: ToolContext }) {
  const { ready, setOverlay, setHandler } = context;
  const [moduleId, setModuleId] = useState("nurse");
  const [point, setPoint] = useState<Point3 | null>(null);
  const module = KILLER_MODULES.find((item) => item.id === moduleId)!;
  const { value, error, busy } = useRun<ModuleResult>(context, "killerModule", { id: moduleId, point }, [moduleId, point], !module.needsPoint || point !== null);
  useEffect(() => {
    setHandler(module.needsPoint ? { onClick: (clicked) => { if (clicked) setPoint(clicked); } } : null);
    return () => setHandler(null);
  }, [moduleId]);
  useEffect(() => {
    if (!value?.values) { setOverlay(null); return; }
    const geometry = ready.layers[value.values.layer];
    const field = compactField(geometry.positions, colorize(value.values.values, value.legend.map((item) => ({ value: item.value, color: item.color, label: item.label })), 170));
    setOverlay({ field: { ...field, size: ready.meta.grid.cellSize }, markers: point && module.needsPoint ? [{ position: point, color: "#ffffff", radius: 35, onTop: true }] : [] });
  }, [value]);
  return <div className="map-analysis-tool">
    <label className="map-analysis-field"><span>Tueur et analyse</span>
      <select value={moduleId} onChange={(event) => setModuleId(event.target.value)}>{KILLER_MODULES.map((item) => <option key={item.id} value={item.id}>{item.killer} — {item.title}</option>)}</select>
    </label>
    <p className="map-analysis-note">{module.description} <strong>Statut : {STATUS_LABELS[module.status]}.</strong></p>
    {module.needsPoint && !point ? <p className="map-analysis-hint">Cliquez sur la map pour placer le tueur.</p> : null}
    <Status busy={busy} error={error} label="Calcul…" />
    {value ? <>
      <dl className="map-analysis-values">{value.summary.map((item) => <div key={item.label}><dt>{item.label}</dt><dd>{item.value}</dd></div>)}</dl>
      <div className="map-scale-labels">{value.legend.map((item) => <span key={item.label}><span className="map-dot" style={{ background: `rgb(${item.color.join(",")})` }} />{item.label}</span>)}</div>
      <details className="map-analysis-details"><summary>Hypothèses et limites</summary><ul>{value.assumptions.map((item) => <li key={item}>{item}</li>)}</ul></details>
    </> : null}
    <details className="map-analysis-details"><summary>Couverture des pouvoirs</summary><ul>{KILLER_MODULES.map((item) => <li key={item.id}>{item.killer} : {STATUS_LABELS[item.status]}</li>)}<li>Autres tueurs : non pris en charge (aucun modèle générique).</li></ul></details>
  </div>;
}

// ── Statistics and comparison ─────────────────────────────────────────────────────────────────

export function StatsTool({ context }: { context: ToolContext }) {
  const stats = (manifest as unknown as MapsManifest).maps.find((map) => map.id === context.scene.mapId)?.variants.find((variant) => variant.seed === context.seed)?.stats;
  // Precomputed values (npm run maps:analysis, default scenario) are shown at once; « Recalculer » applies the scenario.
  const [precomputed, setPrecomputed] = useState<MapStatistics | null>(null);
  const [live, setLive] = useState(false);
  useEffect(() => {
    const url = mapAssetUrl(`${context.scene.mapId}/seed-${context.seed}/analysis.json`);
    if (!url) { setLive(true); return; }
    fetch(new URL(url, window.location.href)).then((response) => (response.ok && !/text\/html/.test(response.headers.get("content-type") ?? "") ? response.json() : null))
      .then((value: MapStatistics | null) => { if (value) setPrecomputed(value); else setLive(true); }).catch(() => setLive(true));
  }, [context.scene.mapId, context.seed]);
  const run = useRun<MapStatistics>(context, "mapStats", { tilesArea: stats?.dimensions?.area ?? null, perimeter: stats?.dimensions?.perimeter ?? null, width: stats?.dimensions?.width ?? null, depth: stats?.dimensions?.depth ?? null }, [], live);
  const value = live ? run.value : precomputed;
  const { error, busy } = live ? run : { error: null, busy: !precomputed };
  const format = (entry: MapStatistics["entries"][number]) => (entry.value === null ? "—" : `${entry.value.toLocaleString("fr-FR", { maximumFractionDigits: entry.value < 10 ? 2 : 0 })}${entry.unit ? ` ${entry.unit}` : ""}`);
  return <div className="map-analysis-tool">
    <Status busy={busy} error={error} label="Calcul des statistiques (lignes de vue, cartes, loops)… quelques secondes" />
    {value ? <>
      <strong>Mesures objectives</strong>
      <dl className="map-analysis-values">{value.entries.filter((entry) => entry.kind === "objective").map((entry) => <div key={entry.id} title={entry.note}><dt>{entry.label}</dt><dd>{format(entry)}</dd></div>)}</dl>
      <strong>Indicateurs stratégiques estimés</strong>
      <dl className="map-analysis-values">{value.entries.filter((entry) => entry.kind === "estimated").map((entry) => <div key={entry.id} title={entry.note}><dt>{entry.label}</dt><dd>{format(entry)}</dd></div>)}</dl>
      <strong>Répartition par étage (sol praticable)</strong>
      <dl className="map-analysis-values">{value.levels.map((level) => <div key={level.id}><dt>{level.label}</dt><dd>{level.area} m²</dd></div>)}</dl>
      <p className="map-analysis-note">Indicateurs estimés : dépendent des hypothèses des outils correspondants. Aucune valeur n'est une statistique officielle de victoire. {live ? `Calcul pour le scénario actuel : ${value.seconds.toFixed(1)} s.` : "Valeurs précalculées pour le scénario par défaut de la variante."}</p>
      {!live ? <button type="button" className="map-tool" onClick={() => setLive(true)}>Recalculer avec le scénario actuel</button> : null}
    </> : null}
  </div>;
}

interface StrategySummary { [key: string]: number | null }
interface Spread { mean: number | null; min: number | null; max: number | null }
interface LayoutSummary {
  warning: string;
  distances: string;
  summary: {
    configurations: number;
    counts: Record<string, Spread>;
    meanGeneratorDistance: Spread;
    tightestTriple: Spread;
    meanHookDistance: Spread;
    stableTiles: { name: string; share: number }[];
    variableTiles: { name: string; share: number }[];
    rareTiles: { name: string; share: number }[];
    clusterCells: { cell: number[]; share: number }[];
    generatorIssues: number;
  };
}
const CATEGORY_NAMES: Record<string, string> = { generator: "Générateurs", pallet: "Palettes", vault: "Fenêtres", hook: "Crochets", locker: "Casiers", chest: "Coffres", totem: "Totems", exitGate: "Portes", breakable: "Murs destructibles", basement: "Cave", hatch: "Trappe" };

export function CompareMapsTool({ context }: { context: ToolContext }) {
  const maps = (manifest as unknown as MapsManifest & { maps: { strategy?: StrategySummary }[] }).maps;
  const rows = maps.flatMap((map) => map.variants.map((variant) => ({ map, variant, strategy: (variant as unknown as { strategy?: StrategySummary }).strategy ?? null }))).filter((row) => row.strategy);
  const [selected, setSelected] = useState<string[]>(() => rows.filter((row) => row.map.id === context.scene.mapId).map((row) => `${row.map.id}:${row.variant.seed}`).slice(0, 2));
  const columns: { id: string; label: string; unit: string; estimated?: boolean }[] = [
    { id: "walkableArea", label: "Praticable", unit: "m²" }, { id: "windowDensity", label: "Fenêtres /1000 m²", unit: "" }, { id: "palletDensity", label: "Palettes /1000 m²", unit: "" },
    { id: "hookTime", label: "Transport moyen", unit: "s" }, { id: "patrolTime", label: "Trio le plus serré", unit: "s" }, { id: "loopLength", label: "Circuit moyen", unit: "m" },
    { id: "deadShare", label: "Zones mortes", unit: "%", estimated: true }, { id: "goodLoops", label: "Loops favorables", unit: "", estimated: true },
  ];
  const picked = rows.filter((row) => selected.includes(`${row.map.id}:${row.variant.seed}`));
  const [layouts, setLayouts] = useState<LayoutSummary | null>(null);
  useEffect(() => {
    const url = mapAssetUrl(`${context.scene.mapId}/layouts.json`);
    if (!url) return;
    fetch(new URL(url, window.location.href)).then((response) => (response.ok && !/text\/html/.test(response.headers.get("content-type") ?? "") ? response.json() : null)).then(setLayouts).catch(() => setLayouts(null));
  }, [context.scene.mapId]);
  return <div className="map-analysis-tool">
    <strong>Configurations procédurales ({layouts ? `${layouts.summary.configurations} graines` : "non générées"})</strong>
    {layouts ? <>
      <p className="map-warning" role="note">{layouts.warning} {layouts.distances}</p>
      <table className="map-analysis-table"><thead><tr><th>Mesure</th><th className="num">min</th><th className="num">moy.</th><th className="num">max</th></tr></thead><tbody>
        {Object.entries(layouts.summary.counts).map(([category, value]) => <tr key={category}><th>{CATEGORY_NAMES[category] ?? category}</th><td className="num">{value.min}</td><td className="num">{value.mean?.toFixed(1)}</td><td className="num">{value.max}</td></tr>)}
        {([["meanGeneratorDistance", "Distance moyenne entre générateurs (m)"], ["tightestTriple", "Trio de générateurs le plus serré, périmètre (m)"], ["meanHookDistance", "Distance moyenne au crochet le plus proche (m)"]] as const).map(([key, label]) => { const value = layouts.summary[key]; return <tr key={key}><th>{label}</th><td className="num">{value.min?.toFixed(1)}</td><td className="num">{value.mean?.toFixed(1)}</td><td className="num">{value.max?.toFixed(1)}</td></tr>; })}
      </tbody></table>
      <p className="map-analysis-note">Tuiles stables (≥ 90 % des graines) : {layouts.summary.stableTiles.length} · variables : {layouts.summary.variableTiles.length} · rares (&lt; 10 %) : {layouts.summary.rareTiles.length}. Secteurs où revient le trio le plus serré : {layouts.summary.clusterCells.slice(0, 3).map((cell) => `case ${cell.cell.join("·")} (${Math.round(cell.share * 100)} %)`).join(", ") || "—"}.{layouts.summary.generatorIssues ? ` ${layouts.summary.generatorIssues} graine(s) sans 7 générateurs (limite connue de l'export).` : ""}</p>
    </> : <p className="map-analysis-note">Générer : <code>node scripts/maps/layout-stats.mjs --map {context.scene.mapId} --seeds 1-30</code> (configurations légères, sans modèles ni textures).</p>}
    {!rows.length ? <p className="map-analysis-note">Aucune statistique stratégique précalculée : lancez <code>npm run maps:analysis</code> (après <code>npm run maps:build</code>).</p> : <>
      <details className="map-analysis-details" open><summary>Variantes comparées ({picked.length})</summary>
        <div className="map-analysis-bulk">{rows.map((row) => { const key = `${row.map.id}:${row.variant.seed}`; return <label key={key} className="map-switch"><input type="checkbox" checked={selected.includes(key)} onChange={(event) => setSelected(event.target.checked ? [...selected, key] : selected.filter((item) => item !== key))} /> {mapDisplayName(row.map)} ({row.variant.seed})</label>; })}</div>
      </details>
      <table className="map-analysis-table"><thead><tr><th>Mesure</th>{picked.map((row) => <th key={`${row.map.id}:${row.variant.seed}`} className="num">{mapDisplayName(row.map)} · {row.variant.seed}</th>)}</tr></thead>
        <tbody>{columns.map((column) => {
          const values = picked.map((row) => row.strategy?.[column.id] ?? null);
          const max = Math.max(...values.map((value) => value ?? 0), 1e-9);
          return <tr key={column.id}><th>{column.label}{column.estimated ? " *" : ""}</th>{values.map((value, index) => <td key={index} className="num">
            {value === null ? "—" : `${value.toLocaleString("fr-FR", { maximumFractionDigits: 1 })}${column.unit ? ` ${column.unit}` : ""}`}
            {value !== null ? <div style={{ height: 4, marginTop: 2, borderRadius: 2, background: "#5ad1ff", width: `${Math.max(4, (value / max) * 100)}%` }} /> : null}
          </td>)}</tr>;
        })}</tbody></table>
      <p className="map-analysis-note">* Indicateur estimé (hypothèses des outils d'analyse), pas une mesure objective ni une statistique officielle.</p>
    </>}
  </div>;
}

