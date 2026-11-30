import { useDeferredValue, useEffect, useMemo, useRef, useState } from "react";
import {
  filterConstants, formatConstantValue, formatNumber, formatRawValue, groupConstants, ORIGIN_LABELS,
  type GameConstant, type GameConstantsDocument,
} from "../../data/game-constants.js";

const STATUS_LABELS: Record<GameConstant["status"], string | null> = {
  verified: null,
  uncertain: "À vérifier",
  conflict: "Sources en désaccord",
  inactive: "Inactif en ligne",
};

/** The full registry (~350 kB) is only downloaded when the menu is opened. */
function loadConstants(): Promise<GameConstantsDocument> {
  return import("../../data/generated/game-constants.json").then((module) => module.default as unknown as GameConstantsDocument);
}

export function ConstantsView({ scrollTop, onScroll }: { scrollTop: number; onScroll: (scrollTop: number) => void }) {
  const [registry, setRegistry] = useState<GameConstantsDocument | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [query, setQuery] = useState("");
  const [category, setCategory] = useState<string>("all");
  const [onlyFlagged, setOnlyFlagged] = useState(false);
  const deferredQuery = useDeferredValue(query);
  const pageRef = useRef<HTMLElement>(null);

  useEffect(() => {
    let active = true;
    loadConstants().then((loaded) => { if (active) setRegistry(loaded); }).catch(() => { if (active) setError("Les constantes n'ont pas pu être chargées."); });
    return () => { active = false; };
  }, []);

  useEffect(() => {
    if (registry) pageRef.current?.scrollTo({ top: scrollTop, behavior: "auto" });
  }, [registry]);

  const sections = useMemo(() => {
    if (!registry) return [];
    const visible = filterConstants(registry.constants, { query: deferredQuery, category, onlyFlagged });
    return groupConstants(visible, registry.categories);
  }, [registry, deferredQuery, category, onlyFlagged]);
  const visibleCount = sections.reduce((total, section) => total + section.groups.reduce((sum, group) => sum + group.constants.length, 0), 0);

  return <main className="constants-page" ref={pageRef} onScroll={(event) => onScroll(event.currentTarget.scrollTop)}>
    <header className="constants-header">
      <div>
        <span className="eyebrow">Dead by Daylight</span>
        <h1>Constantes</h1>
        <p>Valeurs de référence, sources et niveaux de fiabilité.{registry?.game.version ? <> Données de la version <strong>{registry.game.version}</strong> ({registry.game.platform}).</> : null}</p>
      </div>
      <label className="constants-search"><span>Rechercher</span><input type="search" value={query} onChange={(event) => setQuery(event.target.value)} placeholder="Ex. générateur, 4,6 m/s, Nurse…" autoComplete="off" /></label>
    </header>

    {error ? <p className="constants-empty" role="alert">{error}</p> : !registry ? <p className="constants-empty">Chargement des constantes…</p> : <>
      <div className="constants-toolbar" role="group" aria-label="Filtres">
        <div className="constants-chips">
          <button type="button" className={category === "all" ? "active" : ""} aria-pressed={category === "all"} onClick={() => setCategory("all")}>Toutes</button>
          {registry.categories.map((item) => <button type="button" key={item.id} className={category === item.id ? "active" : ""} aria-pressed={category === item.id} onClick={() => setCategory(item.id)}>{item.label}</button>)}
        </div>
        <label className="constants-toggle"><input type="checkbox" checked={onlyFlagged} onChange={(event) => setOnlyFlagged(event.target.checked)} /> Seulement les données incertaines ou non vérifiées</label>
        <span className="constants-count" aria-live="polite">{visibleCount} constante{visibleCount > 1 ? "s" : ""}</span>
      </div>

      <details className="constants-legend">
        <summary>Sources et niveaux de fiabilité</summary>
        <ul>{Object.entries(registry.reliabilityLevels).map(([level, label]) => <li key={level}><b>{level}</b> {label}</li>)}</ul>
        <p>Les valeurs « Fichiers du jeu » sont lues dans le client {registry.game.build ? <code>{registry.game.build}</code> : null}. Le serveur de Behaviour peut les remplacer : une confirmation officielle est indiquée lorsqu'elle existe. Les valeurs dérivées sont calculées à partir d'autres constantes et ne sont jamais présentées comme extraites.</p>
      </details>

      <section className="constants-content" aria-label="Constantes de Dead by Daylight">
        {sections.length === 0 ? <p className="constants-empty">Aucune constante ne correspond à cette recherche.</p> : sections.map(({ category: section, groups }) => <section key={section.id} className="constants-section" aria-labelledby={`constants-${section.id}`}>
          <h2 id={`constants-${section.id}`} className="constants-heading level-1">{section.label}</h2>
          <p className="constants-note">{section.description}</p>
          {groups.map((group) => <div key={group.subcategory}>
            <h3 className="constants-heading level-2">{group.subcategory}</h3>
            <div className="constants-table-wrap">
              <table className="constants-table">
                <thead><tr><th scope="col">Constante</th><th scope="col">Valeur</th><th scope="col">Source</th><th scope="col">Fiabilité</th></tr></thead>
                <tbody>{group.constants.map((constant) => <ConstantRow key={constant.id} constant={constant} levels={registry.reliabilityLevels} />)}</tbody>
              </table>
            </div>
          </div>)}
        </section>)}
      </section>

      {category === "all" && !deferredQuery && !onlyFlagged ? <section className="constants-guide" aria-labelledby="constants-guide">
        <h2 id="constants-guide" className="constants-heading level-1">Guide de lecture</h2>
        <dl>{registry.guide.map((item) => <div key={item.title}><dt>{item.title}</dt><dd>{item.body}</dd></div>)}</dl>
      </section> : null}
    </>}
  </main>;
}

function ConstantRow({ constant, levels }: { constant: GameConstant; levels: Record<string, string> }) {
  const flag = STATUS_LABELS[constant.status];
  const raw = formatRawValue(constant.origin);
  const value = formatConstantValue(constant);
  return <tr className={constant.status === "verified" ? undefined : `is-${constant.status}`}>
    <td>
      <details className="constants-details">
        <summary>{constant.label}{flag ? <span className={`constants-flag ${constant.status}`}>{flag}</span> : null}</summary>
        <div className="constants-meta">
          {constant.description ? <p>{constant.description}</p> : null}
          {constant.conditions ? <p><b>Conditions :</b> {constant.conditions}</p> : null}
          {constant.exceptions ? <p><b>Exceptions :</b> {constant.exceptions}</p> : null}
          {constant.crossCheck ? <p><b>Vérification croisée :</b> {constant.crossCheck}</p> : null}
          {constant.note ? <p><b>Note :</b> {constant.note}</p> : null}
          {constant.origin.kind === "game" ? <p><b>Fichier :</b> <code>{constant.origin.key}</code>{raw ? <> · valeur brute <code>{raw}</code></> : null}{constant.origin.developerDescription ? <> · « {constant.origin.developerDescription} »</> : null}</p> : null}
          {constant.origin.kind === "derived" ? <p><b>Formule :</b> {constant.origin.formula}</p> : null}
          {constant.origin.ref && constant.origin.kind !== "game" ? <p><b>Référence :</b> {constant.origin.ref}</p> : null}
          {constant.confirmedBy ? <p><b>Confirmation officielle :</b> {constant.confirmedBy.url ? <a href={constant.confirmedBy.url} target="_blank" rel="noreferrer noopener">{constant.confirmedBy.ref}</a> : constant.confirmedBy.ref}</p> : null}
          {constant.change === "corrected" && constant.previous !== null ? <p><b>Ancienne valeur du site :</b> {typeof constant.previous === "number" ? formatNumber(constant.previous) : constant.previous}</p> : null}
        </div>
      </details>
    </td>
    <td className="constants-value"><strong>{value}</strong>{constant.value !== null ? <span> {constant.unit}</span> : null}{constant.change === "corrected" ? <small className="constants-previous">avant : {typeof constant.previous === "number" ? formatNumber(constant.previous) : String(constant.previous)}</small> : null}</td>
    <td><span className={`constants-origin origin-${constant.origin.kind}`}>{ORIGIN_LABELS[constant.origin.kind]}</span>{constant.confirmedBy ? <span className="constants-origin origin-official" title={constant.confirmedBy.ref}>+ officiel</span> : null}</td>
    <td><span className={`constants-reliability level-${constant.reliability}`} title={levels[String(constant.reliability)]}>{constant.reliability}</span></td>
  </tr>;
}
