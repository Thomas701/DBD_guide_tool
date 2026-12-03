import { lazy, Suspense, useDeferredValue, useEffect, useMemo, useRef, useState } from "react";
import { mapAssetsBaseUrl, mapAssetUrl } from "../../app/map-viewer/assets.js";
import {
  DEFAULT_MAP_FILTERS, filterMaps, formatMetres, LAYOUT_LABELS, mapDisplayName, mapPerimeter, realmName, realms, SORT_LABELS, STATUS_LABELS,
  variantLabel, variantStatGroups, variantWarnings, type MapEntry, type MapFilters, type MapSort, type MapsManifest, type MapVariant,
} from "../../services/map-catalog.js";
import "./maps.css";

/** The viewer (three.js, ~700 kB) is only downloaded when a map is opened. */
const MapViewer = lazy(() => import("./MapViewer.js").then((module) => ({ default: module.MapViewer })));
/** Public 2D plan (schematic sprites + pre-generated seeds, no game model or texture). */
const MapPlanViewer = lazy(() => import("./plan/MapPlanViewer.js").then((module) => ({ default: module.MapPlanViewer })));

function loadManifest(): Promise<MapsManifest> {
  return import("../../data/generated/maps-manifest.json").then((module) => module.default as unknown as MapsManifest);
}

export function MapsView() {
  const [manifest, setManifest] = useState<MapsManifest | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [filters, setFilters] = useState<MapFilters>(DEFAULT_MAP_FILTERS);
  const [preview, setPreview] = useState<MapEntry | null>(null);
  const [viewing, setViewing] = useState<{ map: MapEntry; variant: MapVariant } | null>(null);
  const [planning, setPlanning] = useState<MapEntry | null>(null);
  const deferredQuery = useDeferredValue(filters.query);
  const assetsAvailable = mapAssetsBaseUrl() !== null;

  useEffect(() => {
    let active = true;
    loadManifest().then((loaded) => { if (active) setManifest(loaded); }).catch(() => { if (active) setError("La liste des maps n'a pas pu être chargée."); });
    return () => { active = false; };
  }, []);

  const visible = useMemo(() => (manifest ? filterMaps(manifest.maps, { ...filters, query: deferredQuery }) : []), [manifest, filters, deferredQuery]);
  const realmOptions = useMemo(() => (manifest ? realms(manifest.maps) : []), [manifest]);
  const update = (patch: Partial<MapFilters>) => setFilters((current) => ({ ...current, ...patch }));

  if (planning && manifest) {
    return <Suspense fallback={<main className="maps-page"><p className="maps-empty">Chargement du plan…</p></main>}>
      <MapPlanViewer map={planning} onClose={() => { setPreview(planning); setPlanning(null); }} />
    </Suspense>;
  }

  if (viewing && manifest) {
    return <Suspense fallback={<main className="maps-page"><p className="maps-empty">Chargement du visualiseur…</p></main>}>
      <MapViewer map={viewing.map} variant={viewing.variant} onVariantChange={(variant) => setViewing({ map: viewing.map, variant })} onClose={() => { setPreview(viewing.map); setViewing(null); }} />
    </Suspense>;
  }

  return <main className="maps-page">
    <header className="maps-header">
      <div>
        <span className="eyebrow">Dead by Daylight</span>
        <h1>Maps</h1>
        <p>Plan 2D de chaque map avec des centaines de graines pré-générées, objets interactifs, emplacements possibles et statistiques mesurées.{manifest ? <> Données de la version <strong>{manifest.gameVersion}</strong>.</> : null}</p>
      </div>
      <label className="maps-search"><span>Rechercher</span><input type="search" value={filters.query} onChange={(event) => update({ query: event.target.value })} placeholder="Ex. Coal Tower, Ormond, hôpital…" autoComplete="off" /></label>
    </header>

    {error ? <p className="maps-empty" role="alert">{error}</p> : !manifest ? <p className="maps-empty">Chargement des maps…</p> : <>
      <div className="maps-toolbar" role="group" aria-label="Filtres">
        <label><span>Royaume</span><select value={filters.realm} onChange={(event) => update({ realm: event.target.value })}>
          <option value="all">Tous les royaumes</option>
          {realmOptions.map((realm) => <option key={realm} value={realm}>{realm}</option>)}
        </select></label>
        <label><span>Type</span><select value={filters.layout} onChange={(event) => update({ layout: event.target.value as MapFilters["layout"] })}>
          <option value="all">Intérieur et extérieur</option>
          <option value="exterior">Extérieur</option>
          <option value="mixed">Mixte</option>
          <option value="interior">Intérieur</option>
        </select></label>
        <label><span>Étages</span><select value={filters.floors} onChange={(event) => update({ floors: event.target.value as MapFilters["floors"] })}>
          <option value="all">Tous</option>
          <option value="multi">Plusieurs niveaux</option>
          <option value="single">Un seul niveau</option>
        </select></label>
        <label><span>Trier par</span><select value={filters.sort} onChange={(event) => update({ sort: event.target.value as MapSort })}>
          {(Object.keys(SORT_LABELS) as MapSort[]).map((sort) => <option key={sort} value={sort}>{SORT_LABELS[sort]}</option>)}
        </select></label>
        <label className="maps-toggle"><input type="checkbox" checked={filters.onlyAvailable} onChange={(event) => update({ onlyAvailable: event.target.checked })} /> Seulement les maps consultables</label>
        <span className="maps-count" aria-live="polite">{visible.length} map{visible.length > 1 ? "s" : ""}</span>
      </div>
      {!assetsAvailable ? <p className="maps-notice">Les modèles 3D et les illustrations de Dead by Daylight ne sont pas publiés avec le site : le visualiseur 3D reste disponible en développement local (<code>npm run dev</code>). Le plan 2D, dessiné par l'outil, est consultable ici.</p> : null}
      {filters.layout !== "all" || filters.floors !== "all" ? <p className="maps-hint">Les filtres Intérieur / Extérieur et Étages ne s'appliquent qu'aux maps déjà converties.</p> : null}

      {visible.length === 0 ? <p className="maps-empty">Aucune map ne correspond à ces filtres.</p> : <ul className="maps-grid">
        {visible.map((map) => <li key={map.id}><MapCard map={map} all={manifest.maps} onOpen={() => setPreview(map)} /></li>)}
      </ul>}
      <p className="maps-legal">{manifest.assetsNotice}</p>
    </>}

    {preview && manifest ? <MapPreview map={preview} all={manifest.maps} assetsAvailable={assetsAvailable} onClose={() => setPreview(null)} onExplore={(variant) => { setViewing({ map: preview, variant }); setPreview(null); }} onPlan={() => { setPlanning(preview); setPreview(null); }} /> : null}
  </main>;
}

function MapThumbnail({ map, className }: { map: MapEntry; className: string }) {
  const [loaded, setLoaded] = useState(false);
  const [failed, setFailed] = useState(false);
  const url = mapAssetUrl(map.thumbnail);
  return <div className={`${className}${loaded ? " loaded" : ""}`}>
    {url && !failed ? <img src={url} alt="" loading="lazy" decoding="async" onLoad={() => setLoaded(true)} onError={() => setFailed(true)} /> : <span aria-hidden="true">{mapDisplayName(map).slice(0, 1)}</span>}
  </div>;
}

function MapCard({ map, all, onOpen }: { map: MapEntry; all: readonly MapEntry[]; onOpen: () => void }) {
  const version = variantLabel(map, all);
  return <button type="button" className={`map-card status-${map.status}`} onClick={onOpen}>
    <MapThumbnail map={map} className="map-card-image" />
    <span className="map-card-body">
      <span className="map-card-realm">{realmName(map)}</span>
      <strong className="map-card-name">{mapDisplayName(map)}{version ? <small> · {version}</small> : null}</strong>
      {map.name.en && map.name.en !== map.name.fr ? <span className="map-card-english" lang="en">{map.name.en}</span> : null}
      <span className="map-card-tags">
        <span className={`map-tag status-${map.status}`}>{STATUS_LABELS[map.status]}</span>
        {map.plan ? <span className="map-tag plan" title="Plan 2D avec graines pré-générées">Plan 2D · {map.plan.seeds} graines</span> : null}
        {map.variants.length ? <span className="map-tag">{map.variants.length} variante{map.variants.length > 1 ? "s" : ""}</span> : null}
        {mapPerimeter(map) !== null ? <span className="map-tag" title="Périmètre de la map (moyenne des variantes converties)">{formatMetres(Math.round(mapPerimeter(map)!))}</span> : null}
        {map.layout ? <span className="map-tag">{LAYOUT_LABELS[map.layout]}</span> : null}
        {map.multiFloor ? <span className="map-tag" title="Objets interactifs sur plusieurs niveaux">Multi-étages</span> : null}
        {map.hasBasement ? <span className="map-tag">Sous-sol</span> : null}
        {map.licensed ? <span className="map-tag" title="Map issue d'un chapitre sous licence">Licence</span> : null}
      </span>
    </span>
  </button>;
}

function MapPreview({ map, all, assetsAvailable, onClose, onExplore, onPlan }: { map: MapEntry; all: readonly MapEntry[]; assetsAvailable: boolean; onClose: () => void; onExplore: (variant: MapVariant) => void; onPlan: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [seed, setSeed] = useState(map.variants[0]?.seed ?? null);
  const variant = map.variants.find((item) => item.seed === seed) ?? map.variants[0] ?? null;
  const version = variantLabel(map, all);

  useEffect(() => {
    const element = dialog.current;
    // No close() in a cleanup: StrictMode re-runs effects and the "close" event would dismiss the preview.
    // Unmounting removes the dialog element, which also ends its modal state.
    if (element && !element.open) element.showModal();
  }, []);

  return <dialog ref={dialog} className="map-preview" aria-labelledby="map-preview-title" onClose={onClose} onClick={(event) => { if (event.target === dialog.current) onClose(); }}>
    <header>
      <div>
        <span className="map-card-realm">{realmName(map)}</span>
        <h2 id="map-preview-title">{mapDisplayName(map)}{version ? <small> · {version}</small> : null}</h2>
        {map.name.en ? <p lang="en">{map.name.en} <code>{map.id}</code></p> : null}
      </div>
      <button type="button" className="map-icon-button" onClick={onClose} aria-label="Fermer">✕</button>
    </header>
    <div className="map-preview-body">
      <div className="map-preview-top">
        <MapThumbnail map={map} className="map-preview-image" />
        <div className="map-preview-info">
          {map.variants.length === 0 ? <p className="maps-empty">{map.status === "no-level-package" ? "Cette map n'a pas de niveau procédural dans les fichiers du jeu (map retirée, événement ou contenu à venir)." : "Cette map n'a pas encore été convertie. Lancez scripts/maps/build-all.mjs pour la préparer."}</p> : <>
            <label className="map-variant-select"><span>Variante (graine de génération)</span>
              <select value={variant?.seed ?? ""} onChange={(event) => setSeed(Number(event.target.value))}>
                {map.variants.map((item) => <option key={item.seed} value={item.seed}>Graine {item.seed}</option>)}
              </select>
            </label>
            {map.plan ? <p className="map-plan-summary">Plan 2D : <strong>{map.plan.seeds} graines</strong> pré-générées, toutes jouables{map.plan.playableBefore < map.plan.playableAfter ? ` (${map.plan.playableAfter - map.plan.playableBefore} complétées par l'outil pour atteindre 7 générateurs)` : ""} · {map.plan.potential.generator ?? 0} emplacements de générateur possibles.</p> : null}
            {variant ? <>
              <dl className="map-key-figures">
                <div><dt>Périmètre</dt><dd>{formatMetres(variant.stats.dimensions?.perimeter)}</dd></div>
                <div><dt>Surface</dt><dd>{formatMetres(variant.stats.dimensions?.area, "m²")}</dd></div>
                <div><dt>Générateurs</dt><dd>{variant.stats.counts.generator ?? 0}</dd></div>
                <div><dt>Palettes</dt><dd>{variant.stats.counts.pallet ?? 0}</dd></div>
                <div><dt>Niveaux</dt><dd>{variant.levels.length}</dd></div>
              </dl>
              {variantWarnings(variant.stats).map((warning) => <p key={warning} className="map-warning" role="note">{warning}</p>)}
            </> : null}
          </>}
        </div>
      </div>
      {variant ? <div className="map-stats-groups">
        {variantStatGroups(variant.stats).map((group) => <table key={group.id} className="map-stats">
          <caption>{group.title}</caption>
          <tbody>{group.rows.map((row) => <tr key={row.label} title={row.hint}><th scope="row">{row.label}</th><td>{row.value}</td></tr>)}</tbody>
        </table>)}
      </div> : null}
    </div>
    <footer>
      <button type="button" className="secondary-button" onClick={onClose}>Fermer</button>
      {assetsAvailable ? <button type="button" className={map.plan ? "secondary-button" : "primary-button"} disabled={!variant} onClick={() => variant && onExplore(variant)}>Explorer en 3D</button> : null}
      <button type="button" className="primary-button" disabled={!map.plan} title={!map.plan ? "Plan 2D pas encore publié pour cette map" : undefined} onClick={onPlan}>Voir le plan 2D</button>
    </footer>
  </dialog>;
}
