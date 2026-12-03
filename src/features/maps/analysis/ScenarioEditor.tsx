import { useEffect, useMemo, useState } from "react";
import type { SelectedItem } from "../../../app/map-viewer/scene-types.js";
import { gameConstant } from "../../../data/game-constants.js";
import {
  DEFAULT_STATES, defaultScenario, effectiveState, encodeScenario, hypotheticalReasons, OBJECT_STATES,
  type AnalysisMode, type HealthState, type ObjectState, type Scenario,
} from "../../../services/map-analysis/scenario.js";
import type { ToolContext } from "./context.js";

const CATEGORY_LABELS: Record<string, string> = { pallet: "Palettes", generator: "Générateurs", hook: "Crochets", vault: "Fenêtres", breakable: "Murs destructibles", exitGate: "Portes de sortie" };
const HEALTH: { id: HealthState; label: string }[] = [
  { id: "healthy", label: "En bonne santé" }, { id: "injured", label: "Blessé" }, { id: "deepWound", label: "Blessure profonde" }, { id: "dying", label: "Au sol" },
];
const MODES: { id: AnalysisMode; label: string; hint: string }[] = [
  { id: "favorable", label: "Favorable", hint: "Les palettes à l'état inconnu sont comptées comme disponibles." },
  { id: "prudent", label: "Prudente", hint: "Les palettes à l'état inconnu sont comptées comme absentes." },
  { id: "custom", label: "Personnalisée", hint: "États choisis objet par objet (inconnu = disponible pour les déplacements)." },
];

export function ScenarioEditor({ context, selected }: { context: ToolContext; selected: SelectedItem | null }) {
  const { scenario, setScenario, scene, killers, setHandler, setOverlay } = context;
  const [placing, setPlacing] = useState<"survivor" | "killer" | null>(null);
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    setOverlay(null);
    if (!placing) { setHandler(null); return; }
    setHandler({
      onClick: (point) => {
        if (!point) return;
        setScenario({ ...scenario, [placing]: { ...scenario[placing], position: point } });
        setPlacing(null);
      },
    });
    return () => setHandler(null);
  }, [placing, scenario]);

  const editable = useMemo(() => scene.objects.map((object, index) => ({ ...object, index })).filter((object) => OBJECT_STATES[object.category]), [scene]);
  const reasons = hypotheticalReasons(scenario, scene.objects, scene.potential ?? [], { generators: gameConstant("generator.count"), hooksMax: null });
  const setState = (id: string, state: ObjectState) => setScenario({ ...scenario, objects: { ...scenario.objects, [id]: state } });
  const selectedObject = selected?.kind === "object" ? scene.objects[selected.index] : null;
  const potentialGenerators = (scene.potential ?? []).map((point, index) => ({ ...point, index })).filter((point) => point.category === "generator" && point.realized === null);

  return <div className="map-analysis-tool">
    <p className="map-analysis-hint">Le scénario est partagé par tous les outils : chaque changement relance les analyses concernées, sans recharger la map.</p>
    {reasons.length ? <div className="map-warning" role="note"><strong>Configuration hypothétique</strong><ul>{reasons.map((reason) => <li key={reason}>{reason}</li>)}</ul></div> : null}

    <fieldset className="map-analysis-group">
      <legend>Mode d'analyse</legend>
      <div className="map-segmented" role="group">{MODES.map((mode) => <button key={mode.id} type="button" aria-pressed={scenario.mode === mode.id} onClick={() => setScenario({ ...scenario, mode: mode.id })}>{mode.label}</button>)}</div>
      <p className="map-analysis-note">{MODES.find((mode) => mode.id === scenario.mode)?.hint}</p>
    </fieldset>

    {selectedObject && OBJECT_STATES[selectedObject.category] ? <fieldset className="map-analysis-group">
      <legend>Objet sélectionné</legend>
      <label className="map-analysis-field"><span>{CATEGORY_LABELS[selectedObject.category] ?? selectedObject.category} ({selectedObject.id})</span>
        <select value={scenario.objects[selectedObject.id] ?? DEFAULT_STATES[selectedObject.category]} onChange={(event) => setState(selectedObject.id, event.target.value as ObjectState)}>
          {OBJECT_STATES[selectedObject.category]!.map((item) => <option key={item.state} value={item.state}>{item.label}</option>)}
        </select>
      </label>
    </fieldset> : <p className="map-analysis-note">Astuce : sélectionnez un objet dans la vue (clic hors outil) pour changer son état ici.</p>}

    <fieldset className="map-analysis-group">
      <legend>Personnages</legend>
      <label className="map-analysis-field"><span>Tueur</span>
        <select value={scenario.killer.code} onChange={(event) => setScenario({ ...scenario, killer: { ...scenario.killer, code: event.target.value } })}>
          {killers.map((killer) => <option key={killer.code} value={killer.code}>{killer.label} · {killer.speed.toLocaleString("fr-FR")} m/s</option>)}
        </select>
      </label>
      <label className="map-analysis-field"><span>État du survivant</span>
        <select value={scenario.survivor.health} onChange={(event) => setScenario({ ...scenario, survivor: { ...scenario.survivor, health: event.target.value as HealthState } })}>{HEALTH.map((item) => <option key={item.id} value={item.id}>{item.label}</option>)}</select>
      </label>
      <label className="map-analysis-field"><span>Sauts du survivant</span>
        <select value={scenario.survivor.vault} onChange={(event) => setScenario({ ...scenario, survivor: { ...scenario.survivor, vault: event.target.value as Scenario["survivor"]["vault"] } })}>
          <option value="fast">Rapides</option><option value="medium">Moyens</option><option value="slow">Lents</option>
        </select>
      </label>
      {(["survivor", "killer"] as const).map((role) => <div key={role} className="map-analysis-row">
        <span>{role === "survivor" ? "Survivant" : "Tueur"} : {scenario[role].position ? "placé" : "non placé"}</span>
        <button type="button" className="map-tool" aria-pressed={placing === role} onClick={() => setPlacing(placing === role ? null : role)}>{placing === role ? "Cliquez sur la map…" : "Placer"}</button>
        {scenario[role].position ? <button type="button" className="map-link" onClick={() => setScenario({ ...scenario, [role]: { ...scenario[role], position: null } })}>Retirer</button> : null}
      </div>)}
      {(["survivor", "killer"] as const).map((role) => <div key={`status-${role}`} className="map-analysis-row">
        <label><span>Hâte {role === "survivor" ? "survivant" : "tueur"} (%)</span><input type="number" min={0} max={100} value={scenario[role].hastePercent} onChange={(event) => setScenario({ ...scenario, [role]: { ...scenario[role], hastePercent: Math.max(0, Number(event.target.value) || 0) } })} /></label>
        <label><span>Entrave (%)</span><input type="number" min={0} max={90} value={scenario[role].hinderedPercent} onChange={(event) => setScenario({ ...scenario, [role]: { ...scenario[role], hinderedPercent: Math.max(0, Number(event.target.value) || 0) } })} /></label>
      </div>)}
      <label className="map-analysis-field"><span>Compétences du survivant (séparées par des virgules)</span><input type="text" value={scenario.survivor.perks.join(", ")} onChange={(event) => setScenario({ ...scenario, survivor: { ...scenario.survivor, perks: splitList(event.target.value) } })} /></label>
      <label className="map-analysis-field"><span>Compétences du tueur</span><input type="text" value={scenario.killer.perks.join(", ")} onChange={(event) => setScenario({ ...scenario, killer: { ...scenario.killer, perks: splitList(event.target.value) } })} /></label>
      <label className="map-analysis-field"><span>Add-ons du tueur</span><input type="text" value={scenario.killer.addons.join(", ")} onChange={(event) => setScenario({ ...scenario, killer: { ...scenario.killer, addons: splitList(event.target.value) } })} /></label>
      <p className="map-analysis-note">Les compétences et add-ons listés ne sont appliqués que par les analyses qui les modélisent (indiqué dans chaque outil) ; Hâte et Entrave modifient toutes les vitesses.</p>
      {context.perkReport && (context.perkReport.applied.length || context.perkReport.notApplied.length || context.perkReport.unknown.length) ? <details className="map-analysis-details" open>
        <summary>Effets des compétences</summary>
        <ul>
          {context.perkReport.applied.map((item) => <li key={`a-${item}`}>Appliqué : {item}</li>)}
          {context.perkReport.notApplied.map((item) => <li key={`n-${item}`}>Non appliqué : {item}</li>)}
          {context.perkReport.unknown.map((item) => <li key={`u-${item}`}>Introuvable dans la base : {item}</li>)}
        </ul>
      </details> : null}
    </fieldset>

    <fieldset className="map-analysis-group">
      <legend>Objets de la variante</legend>
      {Object.keys(CATEGORY_LABELS).map((category) => {
        const objects = editable.filter((object) => object.category === category);
        if (!objects.length) return null;
        return <details key={category} className="map-analysis-details">
          <summary>{CATEGORY_LABELS[category]} ({objects.length})</summary>
          <div className="map-analysis-bulk">Tout mettre à :
            {OBJECT_STATES[category]!.map((item) => <button key={item.state} type="button" className="map-link" onClick={() => setScenario({ ...scenario, objects: { ...scenario.objects, ...Object.fromEntries(objects.map((object) => [object.id, item.state])) } })}>{item.label}</button>)}
          </div>
          <ul className="map-analysis-objects">{objects.map((object) => <li key={object.id}>
            <button type="button" className="map-link" onClick={() => context.engine.select(object.index, true)} title="Centrer la vue sur l'objet">{object.id}</button>
            <select value={scenario.objects[object.id] ?? DEFAULT_STATES[category]} onChange={(event) => setState(object.id, event.target.value as ObjectState)} aria-label={`État de ${object.id}`}>
              {OBJECT_STATES[category]!.map((item) => <option key={item.state} value={item.state}>{item.label}</option>)}
            </select>
            {category === "pallet" && effectiveState(scenario, object) !== (scenario.objects[object.id] ?? "available") ? <small>(compté {effectiveState(scenario, object) === "absent" ? "absent" : "disponible"})</small> : null}
          </li>)}</ul>
        </details>;
      })}
      {potentialGenerators.length ? <details className="map-analysis-details">
        <summary>Générateurs sur des emplacements potentiels ({potentialGenerators.length})</summary>
        <p className="map-analysis-note">Emplacements déclarés par les tuiles mais non utilisés par cette graine : les cocher les considère présents (configuration manuelle).</p>
        <ul className="map-analysis-objects">{potentialGenerators.map((point) => <li key={point.index}>
          <label><input type="checkbox" checked={scenario.addedPotential.includes(point.index)} onChange={(event) => setScenario({ ...scenario, addedPotential: event.target.checked ? [...scenario.addedPotential, point.index] : scenario.addedPotential.filter((item) => item !== point.index) })} /> Emplacement {point.name} (tuile {point.tile ? `${point.tile[0] + 1}·${point.tile[1] + 1}` : "—"})</label>
        </li>)}</ul>
      </details> : null}
    </fieldset>

    <div className="map-analysis-actions">
      <button type="button" className="map-tool" onClick={() => { if (window.confirm("Réinitialiser le scénario (états, personnages, positions) ?")) setScenario({ ...defaultScenario(scenario.mapId, scenario.seed, scenario.killer.code), name: scenario.name }); }}>Réinitialiser</button>
      <button type="button" className="map-tool" onClick={() => {
        const url = new URL(window.location.href);
        url.hash = `scenario=${encodeScenario(scenario)}`;
        void navigator.clipboard?.writeText(url.toString()).then(() => { setCopied(true); window.setTimeout(() => setCopied(false), 1500); }).catch(() => window.prompt("Lien du scénario :", url.toString()));
      }}>{copied ? "Lien copié" : "Partager (lien)"}</button>
    </div>
    <p className="map-analysis-note">Le scénario est enregistré automatiquement dans ce navigateur pour cette map et cette graine. Il ne correspond à aucune partie réelle et n'est jamais déduit d'une partie en cours.</p>
  </div>;
}

function splitList(text: string): string[] {
  return text.split(",").map((item) => item.trim()).filter(Boolean);
}
