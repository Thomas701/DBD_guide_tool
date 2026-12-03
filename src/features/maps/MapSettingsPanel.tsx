import { useEffect, useState } from "react";
import {
  ACTIONS, assignBinding, bindingConflicts, browserShortcutWarnings, CATEGORY_DEFAULT_COLORS, DEFAULT_BINDINGS, DEFAULT_VIEWER_SETTINGS,
  isValidCode, keyLabel, SETTING_LIMITS, switchLayout, type ViewerAction, type ViewerSettings,
} from "../../services/map-viewer-settings.js";

const COLOR_LABELS: Record<string, string> = {
  generator: "Générateurs", locker: "Casiers", chest: "Coffres", hatch: "Trappe", pallet: "Palettes", vault: "Fenêtres / passages",
  basement: "Sous-sol", hook: "Crochets", totem: "Totems", exitGate: "Portes de sortie", breakable: "Murs destructibles",
  survivorSpawn: "Apparition des survivants", killerSpawn: "Apparition du tueur",
};

type Capture = { action: ViewerAction; slot: number } | null;

export function MapSettingsPanel({ settings, layoutMap, onChange, onClose }: { settings: ViewerSettings; layoutMap: ReadonlyMap<string, string> | null; onChange: (settings: ViewerSettings) => void; onClose: () => void }) {
  const [capture, setCapture] = useState<Capture>(null);
  const conflicts = bindingConflicts(settings.bindings);
  const warnings = browserShortcutWarnings(settings.bindings, settings.layout);
  const label = (code: string) => keyLabel(code, settings.layout, layoutMap);

  // Captures the next key, mouse button or wheel notch for the selected slot. Échap cancels.
  useEffect(() => {
    if (!capture) return;
    const assign = (code: string) => { onChange({ ...settings, bindings: assignBinding(settings.bindings, capture.action, capture.slot, code) }); setCapture(null); };
    const onKey = (event: KeyboardEvent) => {
      event.preventDefault();
      event.stopPropagation();
      if (event.code === "Escape" && capture.action !== "release") { setCapture(null); return; }
      if (isValidCode(event.code)) assign(event.code);
    };
    const onWheel = (event: WheelEvent) => { event.preventDefault(); assign(event.deltaY < 0 ? "WheelUp" : "WheelDown"); };
    const onMouse = (event: MouseEvent) => {
      if ((event.target as HTMLElement | null)?.closest?.("[data-binding-slot]")) return;
      event.preventDefault();
      assign(`Mouse${event.button}`);
    };
    window.addEventListener("keydown", onKey, true);
    window.addEventListener("wheel", onWheel, { capture: true, passive: false });
    window.addEventListener("mousedown", onMouse, true);
    return () => {
      window.removeEventListener("keydown", onKey, true);
      window.removeEventListener("wheel", onWheel, true);
      window.removeEventListener("mousedown", onMouse, true);
    };
  }, [capture, settings, onChange]);

  const number = (key: keyof typeof SETTING_LIMITS, value: number) => {
    const [min, max] = SETTING_LIMITS[key];
    const next = { ...settings, [key]: Math.min(max, Math.max(min, value)) };
    if (key === "minSpeed") next.maxSpeed = Math.max(next.maxSpeed, next.minSpeed);
    if (key === "maxSpeed") next.minSpeed = Math.min(next.minSpeed, next.maxSpeed);
    next.speed = Math.min(next.maxSpeed, Math.max(next.minSpeed, next.speed));
    onChange(next);
  };
  const range = (key: keyof typeof SETTING_LIMITS, text: string, step: number, unit = "") => <label className="map-setting-range">
    <span>{text}</span>
    <input type="range" min={SETTING_LIMITS[key][0]} max={SETTING_LIMITS[key][1]} step={step} value={settings[key]} onChange={(event) => number(key, Number(event.target.value))} />
    <output>{settings[key].toLocaleString("fr-FR", { maximumFractionDigits: 2 })}{unit}</output>
  </label>;

  return <section className="map-panel map-settings" aria-label="Paramètres du visualiseur">
    <header><strong>Paramètres</strong><button type="button" className="map-icon-button" onClick={onClose} aria-label="Fermer">✕</button></header>

    <fieldset>
      <legend>Clavier</legend>
      <div className="map-segmented" role="group" aria-label="Disposition du clavier">
        <button type="button" aria-pressed={settings.layout === "azerty"} onClick={() => onChange(switchLayout(settings, "azerty"))}>AZERTY</button>
        <button type="button" aria-pressed={settings.layout === "qwerty"} onClick={() => onChange(switchLayout(settings, "qwerty"))}>QWERTY</button>
      </div>
      <p className="map-setting-note">Les touches sont enregistrées par position physique : la disposition ne change que les libellés et les touches par défaut.</p>
      <table className="map-bindings">
        <thead><tr><th scope="col">Action</th><th scope="col">Touche</th><th scope="col">Secondaire</th></tr></thead>
        <tbody>{ACTIONS.map((action) => <tr key={action.id}>
          <th scope="row">{action.label}</th>
          {[0, 1].map((slot) => {
            const code = settings.bindings[action.id][slot];
            const conflict = code ? conflicts.get(code) : undefined;
            const capturing = capture?.action === action.id && capture.slot === slot;
            return <td key={slot}>
              <button type="button" data-binding-slot className={`map-binding${conflict ? " conflict" : ""}${capturing ? " capturing" : ""}`}
                onClick={() => setCapture(capturing ? null : { action: action.id, slot })}
                title={conflict ? `Aussi utilisée pour : ${conflict.filter((item) => item !== action.id).map((item) => ACTIONS.find((entry) => entry.id === item)?.label).join(", ")}` : "Cliquer puis appuyer sur une touche, un bouton de souris ou la molette"}>
                {capturing ? "Appuyez…" : code ? label(code) : "—"}
              </button>
              {code && !capturing ? <button type="button" className="map-binding-clear" onClick={() => onChange({ ...settings, bindings: assignBinding(settings.bindings, action.id, slot, null) })} aria-label={`Effacer ${label(code)}`}>×</button> : null}
            </td>;
          })}
        </tr>)}</tbody>
      </table>
      {conflicts.size ? <p className="map-setting-warning" role="alert">Conflits : {[...conflicts].map(([code, actions]) => `${label(code)} → ${actions.map((item) => ACTIONS.find((entry) => entry.id === item)?.label).join(" + ")}`).join(" ; ")}.</p> : null}
      {warnings.map((warning) => <p key={warning} className="map-setting-warning">{warning}</p>)}
      <button type="button" className="map-tool" onClick={() => onChange({ ...settings, bindings: structuredClone(DEFAULT_BINDINGS[settings.layout]) })}>Touches par défaut</button>
    </fieldset>

    <fieldset>
      <legend>Caméra</legend>
      {range("sensitivity", "Sensibilité de la souris", 0.05)}
      <label className="map-switch"><input type="checkbox" checked={settings.invertY} onChange={(event) => onChange({ ...settings, invertY: event.target.checked })} /> Inverser l'axe vertical</label>
      {range("fov", "Champ de vision", 1, "°")}
      {range("speed", "Vitesse", 0.1, " m/s")}
      {range("minSpeed", "Vitesse minimale", 0.1, " m/s")}
      {range("maxSpeed", "Vitesse maximale", 1, " m/s")}
      {range("boostMultiplier", "Multiplicateur d'accélération", 0.5, "×")}
      {range("acceleration", "Réactivité (lissage)", 1)}
    </fieldset>

    <fieldset>
      <legend>Couleurs de surbrillance</legend>
      <div className="map-colors">
        {Object.keys(CATEGORY_DEFAULT_COLORS).map((id) => <label key={id}>
          <input type="color" value={settings.colors[id] ?? CATEGORY_DEFAULT_COLORS[id]} onChange={(event) => onChange({ ...settings, colors: { ...settings.colors, [id]: event.target.value } })} />
          <span>{COLOR_LABELS[id] ?? id}</span>
        </label>)}
      </div>
      <div className="map-segmented" role="group" aria-label="Style de surbrillance">
        <button type="button" aria-pressed={settings.highlightStyle === "markers"} onClick={() => onChange({ ...settings, highlightStyle: "markers" })}>Points</button>
        <button type="button" aria-pressed={settings.highlightStyle === "aura"} onClick={() => onChange({ ...settings, highlightStyle: "aura" })}>Formes réelles (aura)</button>
      </div>
      {range("auraIntensity", "Intensité de l'aura", 0.1)}
      <button type="button" className="map-tool" onClick={() => onChange({ ...settings, colors: { ...CATEGORY_DEFAULT_COLORS } })}>Couleurs par défaut</button>
    </fieldset>

    <fieldset>
      <legend>Affichage</legend>
      <label className="map-switch"><input type="checkbox" checked={settings.showFps} onChange={(event) => onChange({ ...settings, showFps: event.target.checked })} /> Diagnostics (FPS, appels de rendu, mémoire)</label>
    </fieldset>

    <footer>
      <button type="button" className="secondary-button" onClick={() => { if (window.confirm("Rétablir tous les paramètres du visualiseur ?")) onChange(structuredClone(DEFAULT_VIEWER_SETTINGS)); }}>Tout réinitialiser</button>
    </footer>
  </section>;
}
