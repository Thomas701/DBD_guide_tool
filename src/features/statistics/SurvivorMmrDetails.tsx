import { useRef } from "react";
import type { MmrEvent } from "../../services/statistics-mmr.js";
import { MMR_PLACEMENT_MATCHES } from "../../services/mmr-ranks.js";
import { EMBLEM_QUALITY_LABELS, EMBLEM_WIN_VALUES, expectedPerformance } from "../../services/performance-mmr.js";
import { CRITERION_LABELS, EMBLEM_LABELS, SURVIVOR_MMR_CONFIG as survivorConfig } from "../../services/survivor-mmr.js";
import { KILLER_CRITERION_LABELS, KILLER_EMBLEM_LABELS, KILLER_MMR_CONFIG as killerConfig } from "../../services/killer-mmr.js";

function sideDefinitions(side: "survivor" | "killer") {
  return side === "killer"
    ? { config: killerConfig, criteria: KILLER_CRITERION_LABELS as Record<string, string>, emblems: KILLER_EMBLEM_LABELS as Record<string, string> }
    : { config: survivorConfig, criteria: CRITERION_LABELS as Record<string, string>, emblems: EMBLEM_LABELS as Record<string, string> };
}

export function SurvivorMmrDetails({ event }: { event: MmrEvent }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const p = event.performance;
  if (!p) return null;
  const { config, criteria, emblems } = sideDefinitions(p.side);
  const weights = config.weights as Record<string, number>;
  const contributions = p.contributions as Record<string, number | null>;
  const emblemResults = p.emblems as Record<string, { level: number | null; winValue: number | null }>;
  return <><button type="button" className="survivor-mmr-open" onClick={() => dialog.current?.showModal()}>Détail MMR</button><dialog ref={dialog} className="survivor-mmr-details" aria-label="Détail du calcul MMR" onClose={event => event.stopPropagation()} onCancel={event => event.stopPropagation()}>
    <header className="mmr-dialog-header"><div><small>ANALYSE DE LA PARTIE</small><h2>Calcul du MMR</h2></div><button type="button" className="secondary-button" aria-label="Fermer le calcul MMR" onClick={() => dialog.current?.close()}>✕</button></header>
    <p className={`mmr-reliability ${p.reliability}`}>{p.reliability === "complete" ? "Données complètes" : p.reliability === "degraded" ? "Estimation dégradée" : "Données insuffisantes"}</p>
    <div className="mmr-result-grid"><div><span>MMR avant → après</span><strong>{event.before} → {event.after}</strong></div><div><span>Variation MMR</span><strong className={event.delta > 0 ? "positive" : event.delta < 0 ? "negative" : ""}>{event.delta > 0 ? "+" : ""}{event.delta}</strong></div><div><span>Performance / 100</span><strong>{p.finalScore?.toFixed(2) ?? "indéterminée"}</strong></div><div><span>Seuil personnel / 100</span><strong>{(p.expected * 100).toFixed(1)}</strong></div></div>
    <h3>Contribution de chaque critère</h3>
    <dl className="mmr-contributions">{config.criteria.map(key => <div key={key}><dt>{criteria[key]} ({weights[key]} %)</dt><dd>{contributions[key] === null ? "Non enregistré" : `${contributions[key]!.toFixed(2)} points`}</dd><progress aria-label={criteria[key]} value={contributions[key] ?? 0} max={100} /></div>)}</dl>
    <h3>Emblèmes</h3>
    <dl className="mmr-contributions">{Object.keys(config.emblems).map(name => {
      const emblem = emblemResults[name];
      return <div key={name}><dt>{emblems[name]}</dt><dd>{emblem?.level === null || emblem === undefined ? "Non enregistré" : `${EMBLEM_QUALITY_LABELS[emblem.level]} · ${emblem.winValue! > 0 ? "+" : ""}${emblem.winValue}`}</dd></div>;
    })}</dl>
    <h3>Fiabilité et ajustements</h3>
    <p>Couverture : {(p.coverage * 100).toFixed(0)} %. Les contributions sont redistribuées sur 100, puis le score est rapproché de 50 selon la couverture.</p>
    <p>Seuil personnel : {(p.expected * 100).toFixed(1)}/100, calculé à partir du MMR avant cette partie. Série avant ce match : {p.streakBefore} ; aucune amplification des gains ou pertes.</p>
    {p.anomalies.length > 0 && <ul>{p.anomalies.map(message => <li key={message}>{message}</li>)}</ul>}
    <small>Modèle {p.version} · estimation indépendante de Behaviour Interactive.</small>
  </dialog></>;
}

export function MmrHelp({ killerMode }: { killerMode: boolean }) {
  const dialog = useRef<HTMLDialogElement>(null);
  return <><button type="button" className="mmr-help-button" aria-label="Comment fonctionne le MMR ?" title="Comment fonctionne le MMR ?" onClick={() => dialog.current?.showModal()}>?</button><dialog ref={dialog} className="survivor-mmr-details mmr-help-dialog" aria-label="Comment fonctionne le MMR ?" onClose={event => event.stopPropagation()}>
    <header className="mmr-dialog-header"><h2>Comment fonctionne le MMR ?</h2><button type="button" className="secondary-button" aria-label="Fermer l’explication du MMR" onClick={() => dialog.current?.close()}>✕</button></header>
    {killerMode ? <KillerMmrExplanation expanded /> : <SurvivorMmrExplanation expanded />}
    <p>Chaque mode possède son classement et des seuils de rang fixes. Le rang est provisoire avant {MMR_PLACEMENT_MATCHES} parties évaluées ; sans partie exploitable, le joueur est non évalué. Ces rangs sont distincts des grades officiels.</p>
  </dialog></>;
}

function EmblemScaleExplanation({ high }: { high: string }) {
  return <p>Comme dans les fichiers du jeu (barème « MMRScore »), chaque emblème est converti par paliers : Aucun {EMBLEM_WIN_VALUES.standard[0]}, Bronze {EMBLEM_WIN_VALUES.standard[1]}, Argent {EMBLEM_WIN_VALUES.standard[2]}, Or +{EMBLEM_WIN_VALUES.standard[3]}, Irisé +{EMBLEM_WIN_VALUES.standard[4]}. {high} utilise le barème renforcé du jeu : Irisé +{EMBLEM_WIN_VALUES.high[4]}. La somme est ramenée sur 100 entre le pire et le meilleur total possibles. La correspondance entre qualité visible et points du jeu est une approximation du site.</p>;
}

function CommonRules({ config }: { config: typeof survivorConfig | typeof killerConfig }) {
  return <>
    <p>Seuil R = 1 / (1 + 10^(({config.referenceRating} − MMR) / {config.performanceScale})). Δ = {config.k} × (P / 100 − R), arrondi au point le plus proche. Plus votre MMR monte, plus la performance nécessaire pour progresser augmente : une performance régulière finit par stabiliser le MMR.</p>
    <p>Repères : {[config.referenceRating, config.referenceRating + 400, config.referenceRating + 800, config.referenceRating + 1200].map(rating => `${rating} MMR : ${(expectedPerformance(rating, config) * 100).toFixed(1)}/100`).join(" ; ")}.</p>
    <p>Départ : {config.initialRating} par mode. Limites : {config.minimumRating} à {config.maximumRating} MMR, ±{config.maximumDelta} points par partie. L’historique est rejoué dans l’ordre des dates ; les corrections et suppressions recalculent les parties suivantes. Les séries sont suivies mais ne multiplient pas les gains ni les pertes.</p>
    <p>Le niveau réel des adversaires n’est pas mesuré. Ce MMR est une estimation indépendante ; la valeur officielle de Behaviour Interactive et son algorithme ne sont pas accessibles.</p>
    <small>Version : {config.version}.</small>
  </>;
}

export function SurvivorMmrExplanation({ expanded = false }: { expanded?: boolean }) {
  const config = survivorConfig;
  return <details className="survivor-mmr-explanation" open={expanded || undefined}><summary>Comment fonctionne le MMR survivant ?</summary>
    <p>Votre contribution compte : réparer, aider, poursuivre et survivre permettent de progresser même en mourant. Une évasion avec peu de participation peut entraîner une perte.</p>
    <dl>{config.criteria.map(key => <div key={key}><dt>{CRITERION_LABELS[key]}</dt><dd>{config.weights[key]} %</dd></div>)}</dl>
    <EmblemScaleExplanation high="Inébranlable (survie)" />
    <p>P = {config.criteria.map(key => `${config.weights[key]} % × ${CRITERION_LABELS[key]}`).join(" + ")}. Le résultat collectif est la proportion des autres survivants échappés. Les points de sang ne comptent plus : rien ne les relie au rating du jeu.</p>
    <p>Il faut au moins {config.minimumCoverage * 100} % des pondérations et {config.minimumActionEmblems} emblèmes parmi objectifs, altruisme et poursuite ; sinon le MMR reste inchangé. Une déconnexion ou un abandon vaut une absence d’évasion. Les parties annulées sont exclues.</p>
    <CommonRules config={config} />
  </details>;
}

export function KillerMmrExplanation({ expanded = false }: { expanded?: boolean }) {
  const config = killerConfig;
  return <details className="survivor-mmr-explanation" open={expanded || undefined}><summary>Comment fonctionne le MMR tueur ?</summary>
    <p>Chaque tueur a son propre MMR, dans chaque mode. Comme pour le rating officiel, chaque survivant donne un résultat : éliminé ou échappé. Un survivant déconnecté ou qui abandonne compte comme éliminé.</p>
    <dl>{config.criteria.map(key => <div key={key}><dt>{KILLER_CRITERION_LABELS[key]}</dt><dd>{config.weights[key]} %</dd></div>)}</dl>
    <EmblemScaleExplanation high="Dévot (sacrifices)" />
    <p>P = {config.criteria.map(key => `${config.weights[key]} % × ${KILLER_CRITERION_LABELS[key]}`).join(" + ")}. Tant qu’un résultat de survivant manque, le MMR reste inchangé ; il est recalculé dès que les données sont complètes. Sans emblèmes, le score est rapproché de 50.</p>
    <CommonRules config={config} />
  </details>;
}
