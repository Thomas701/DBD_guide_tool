import { useRef } from "react";
import type { MmrEvent } from "../../services/statistics-mmr.js";
import { MMR_PLACEMENT_MATCHES } from "../../services/mmr-ranks.js";
import { CRITERION_LABELS, expectedSurvivorPerformance, SURVIVOR_MMR_CONFIG as config, type PerformanceCriterion } from "../../services/survivor-mmr.js";

export function SurvivorMmrDetails({ event }: { event: MmrEvent }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const p = event.performance;
  if (!p) return null;
  return <><button type="button" className="survivor-mmr-open" onClick={() => dialog.current?.showModal()}>Détail MMR</button><dialog ref={dialog} className="survivor-mmr-details" aria-label="Détail du calcul MMR" onClose={event => event.stopPropagation()} onCancel={event => event.stopPropagation()}>
    <header className="mmr-dialog-header"><div><small>ANALYSE DE LA PARTIE</small><h2>Calcul du MMR</h2></div><button type="button" className="secondary-button" aria-label="Fermer le calcul MMR" onClick={() => dialog.current?.close()}>✕</button></header>
    <p className={`mmr-reliability ${p.reliability}`}>{p.reliability === "complete" ? "Données complètes" : p.reliability === "degraded" ? "Estimation dégradée" : "Données insuffisantes"}</p>
    <div className="mmr-result-grid"><div><span>MMR avant → après</span><strong>{event.before} → {event.after}</strong></div><div><span>Variation MMR</span><strong className={event.delta > 0 ? "positive" : event.delta < 0 ? "negative" : ""}>{event.delta > 0 ? "+" : ""}{event.delta}</strong></div><div><span>Performance / 100</span><strong>{p.finalScore?.toFixed(2) ?? "indéterminée"}</strong></div><div><span>Seuil personnel / 100</span><strong>{(p.expected * 100).toFixed(1)}</strong></div></div>
    <h3>Contribution de chaque critère</h3>
    <dl className="mmr-contributions">{(Object.keys(config.weights) as PerformanceCriterion[]).map(key => <div key={key}><dt>{CRITERION_LABELS[key]} ({config.weights[key]} %)</dt><dd>{p.contributions[key] === null ? "Non enregistré" : `${p.contributions[key]!.toFixed(2)} points`}</dd><progress aria-label={CRITERION_LABELS[key]} value={p.contributions[key] ?? 0} max={config.weights[key]} /></div>)}</dl>
    <h3>Fiabilité et ajustements</h3>
    <p>Couverture : {(p.coverage * 100).toFixed(0)} %. Les contributions sont redistribuées sur 100 avant réduction de confiance et Bloodpoints.</p>
    <p>Score après réduction de confiance : {p.score?.toFixed(2) ?? "—"}. Bloodpoints : {p.bloodpointContribution === null ? "ignorés" : `+${p.bloodpointContribution.toFixed(2)} points après ×${1 - config.bloodpointInfluence} du score`}.</p>
    <p>Seuil personnel : {(p.expected * 100).toFixed(1)}/100, calculé à partir du MMR avant cette partie. Courbe interne au site, sans MMR du tueur. Série avant ce match : {p.streakBefore} ; aucune amplification des gains ou pertes.</p>
    {p.anomalies.length > 0 && <ul>{p.anomalies.map(message => <li key={message}>{message}</li>)}</ul>}
    <small>Modèle {p.version} · estimation indépendante de Behaviour Interactive.</small>
  </dialog></>;
}

export function MmrHelp({ killerMode }: { killerMode: boolean }) {
  const dialog = useRef<HTMLDialogElement>(null);
  return <><button type="button" className="mmr-help-button" aria-label="Comment fonctionne le MMR ?" title="Comment fonctionne le MMR ?" onClick={() => dialog.current?.showModal()}>?</button><dialog ref={dialog} className="survivor-mmr-details mmr-help-dialog" aria-label="Comment fonctionne le MMR ?" onClose={event => event.stopPropagation()}>
    <header className="mmr-dialog-header"><h2>Comment fonctionne le MMR ?</h2><button type="button" className="secondary-button" aria-label="Fermer l’explication du MMR" onClick={() => dialog.current?.close()}>✕</button></header>
    {killerMode ? <><p>Le MMR tueur est une estimation propre au site, indépendante du matchmaking officiel de Behaviour Interactive.</p><p>Chaque mode et chaque tueur commence à 600 MMR. Trois éliminations ou plus donnent +9 MMR ; deux ne changent rien ; zéro ou une donnent −9 MMR. Seules les parties archivées de la sélection comptent.</p></> : <SurvivorMmrExplanation expanded />}
    <p>Chaque mode possède son classement et des seuils de rang fixes. Le rang est provisoire avant {MMR_PLACEMENT_MATCHES} parties évaluées ; sans partie exploitable, le joueur est non évalué. Ces rangs sont distincts des grades officiels.</p>
  </dialog></>;
}

export function SurvivorMmrExplanation({ expanded = false }: { expanded?: boolean }) {
  return <details className="survivor-mmr-explanation" open={expanded || undefined}><summary>Comment fonctionne le MMR survivant ?</summary>
    <p>Ce MMR est une estimation indépendante. La valeur officielle détenue par Behaviour Interactive et son algorithme ne sont pas accessibles.</p>
    <p>Votre contribution compte : réparer, aider et poursuivre permettent de progresser même en mourant. Une évasion avec peu de participation peut entraîner une perte. Tous les survivants peuvent gagner ou perdre lors d’une même partie.</p>
    <dl>{(Object.keys(config.weights) as PerformanceCriterion[]).map(key => <div key={key}><dt>{CRITERION_LABELS[key]}</dt><dd>{config.weights[key]} %</dd></div>)}</dl>
    <p>Les emblèmes Aucun, Bronze, Argent, Or et Iridescent valent respectivement 0, 0,25, 0,50, 0,75 et 1. Le résultat collectif est la proportion des autres survivants échappés.</p>
    <p>S = {(Object.entries(config.weights) as [PerformanceCriterion, number][]).map(([key, weight]) => `${weight} × ${CRITERION_LABELS[key]}`).join(" + ")}. Sf = {1 - config.bloodpointInfluence} × S + {100 * config.bloodpointInfluence} × clamp(BP / {config.bloodpointCap.toLocaleString("fr-FR")}, 0, 1).</p>
    <p>Les Bloodpoints complètent les actions à hauteur de {config.bloodpointInfluence * 100} %. Un score absent, négatif ou supérieur au plafond brut est ignoré : les bonus éventuels ne peuvent pas être séparés dans les archives.</p>
    <p>Plus votre MMR monte, plus la performance nécessaire pour continuer à progresser augmente. Une performance régulière finit par stabiliser le MMR ; accumuler des parties identiques ne suffit plus à monter indéfiniment.</p>
    <p>Seuil R = 1 / (1 + 10^(({config.referenceRating} − MMR survivant) / {config.performanceScale})). Δ = {config.k} × (Sf / 100 − R), arrondi au point le plus proche. Cette courbe fixe est indépendante du classement des autres joueurs et n’utilise aucun MMR de tueur.</p>
    <p>Repères de la courbe : {[config.referenceRating, config.referenceRating + 400, config.referenceRating + 800, config.referenceRating + 1200].map(rating => `${rating} MMR : ${(expectedSurvivorPerformance(rating) * 100).toFixed(1)}/100`).join(" ; ")}. L’arrondi peut donner une variation nulle près du seuil.</p>
    <p>Les séries de MMR, d’évasions et de morts sont toujours suivies. Elles ne multiplient plus les gains ni les pertes : une défaite après plusieurs défaites ne reçoit aucune pénalité supplémentaire.</p>
    <p>Il faut au moins {config.minimumCoverage * 100} % des pondérations et {config.minimumActionEmblems} emblèmes parmi objectifs, altruisme et poursuite. Sinon le MMR reste inchangé. Pour les données partielles, les poids disponibles sont redistribués puis le score est rapproché de 50 selon leur couverture : S = 50 + couverture × (score redistribué − 50).</p>
    <p>Déconnexion et abandon identifiés valent une absence d’évasion ; leur contribution reste évaluée par les emblèmes. Une trappe explicitement identifiée vaut une évasion. Un statut inconnu reste manquant. L’AFK et le sacrifice volontaire ne sont pas déduits des scores. Les parties annulées sont exclues du calcul.</p>
    <p>Départ : {config.initialRating} par mode. Limites : {config.minimumRating} à {config.maximumRating} MMR, ±{config.maximumDelta} points par partie. L’historique est rejoué dans l’ordre des dates et identifiants ; les corrections et suppressions recalculent les parties suivantes.</p>
    <p>À {config.referenceRating} MMR, une performance de 70/100 dépasse le seuil et donne un gain. À {config.referenceRating + 800} MMR, elle reste sous le seuil et donne une perte. Mourir avec une contribution suffisante peut toujours faire progresser ; une évasion avec peu de participation peut faire perdre des points.</p>
    <p>Le niveau réel des adversaires n’est pas mesuré. Les rangs du site expriment une estimation de vos performances archivées, distincte du matchmaking officiel.</p>
    <small>Version : {config.version}.</small>
  </details>;
}
