import { useRef } from "react";
import type { MmrEvent } from "../../services/statistics-mmr.js";
import { CRITERION_LABELS, SURVIVOR_MMR_CONFIG as config, type PerformanceCriterion } from "../../services/survivor-mmr.js";

export function SurvivorMmrDetails({ event }: { event: MmrEvent }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const p = event.performance;
  if (!p) return null;
  return <><button type="button" className="survivor-mmr-open" onClick={() => dialog.current?.showModal()}>Détail MMR</button><dialog ref={dialog} className="survivor-mmr-details" aria-label="Détail du calcul MMR">
    <form method="dialog"><button type="submit">Fermer le calcul MMR</button></form>
    <h3>Calcul MMR · {p.reliability === "complete" ? "données complètes" : p.reliability === "degraded" ? "estimation dégradée" : "données insuffisantes"}</h3>
    <p>{event.before} → {event.after} MMR ({event.delta > 0 ? "+" : ""}{event.delta}) · Performance : {p.finalScore?.toFixed(2) ?? "indéterminée"}/100</p>
    <dl>{(Object.keys(config.weights) as PerformanceCriterion[]).map(key => <div key={key}><dt>{CRITERION_LABELS[key]} ({config.weights[key]} %)</dt><dd>{p.contributions[key] === null ? "Non enregistré" : `${p.contributions[key]!.toFixed(2)} points`}</dd></div>)}</dl>
    <p>Couverture : {(p.coverage * 100).toFixed(0)} %. Les contributions sont redistribuées sur 100 avant réduction de confiance et Bloodpoints.</p>
    <p>Score après réduction de confiance : {p.score?.toFixed(2) ?? "—"}. Bloodpoints : {p.bloodpointContribution === null ? "ignorés" : `+${p.bloodpointContribution.toFixed(2)} points après ×${1 - config.bloodpointInfluence} du score`}.</p>
    <p>Attente : {(p.expected * 100).toFixed(1)} % ({p.opponentSource === "neutral" ? "MMR historique du tueur indisponible ou non comparable" : "MMR historique comparable"}). Série avant ce match : {p.streakBefore} · multiplicateur ×{p.streakMultiplier}.</p>
    {p.anomalies.length > 0 && <ul>{p.anomalies.map(message => <li key={message}>{message}</li>)}</ul>}
    <small>Modèle {p.version} · estimation indépendante de Behaviour Interactive.</small>
  </dialog></>;
}

export function SurvivorMmrExplanation() {
  return <details className="survivor-mmr-explanation"><summary>Comment fonctionne le MMR survivant ?</summary>
    <p>Ce MMR est une estimation indépendante. La valeur officielle détenue par Behaviour Interactive et son algorithme ne sont pas accessibles.</p>
    <p>Votre contribution compte : réparer, aider et poursuivre permettent de progresser même en mourant. Une évasion avec peu de participation peut entraîner une perte. Tous les survivants peuvent gagner ou perdre lors d’une même partie.</p>
    <dl>{(Object.keys(config.weights) as PerformanceCriterion[]).map(key => <div key={key}><dt>{CRITERION_LABELS[key]}</dt><dd>{config.weights[key]} %</dd></div>)}</dl>
    <p>Les emblèmes Aucun, Bronze, Argent, Or et Iridescent valent respectivement 0, 0,25, 0,50, 0,75 et 1. Le résultat collectif est la proportion des autres survivants échappés.</p>
    <p>S = {(Object.entries(config.weights) as [PerformanceCriterion, number][]).map(([key, weight]) => `${weight} × ${CRITERION_LABELS[key]}`).join(" + ")}. Sf = {1 - config.bloodpointInfluence} × S + {100 * config.bloodpointInfluence} × clamp(BP / {config.bloodpointCap.toLocaleString("fr-FR")}, 0, 1).</p>
    <p>Les Bloodpoints complètent les actions à hauteur de {config.bloodpointInfluence * 100} %. Un score absent, négatif ou supérieur au plafond brut est ignoré : les bonus éventuels ne peuvent pas être séparés dans les archives.</p>
    <p>Attente R = 1 / (1 + 10^((MMR tueur − MMR survivant) / {config.eloScale})). Δ = {config.k} × (Sf / 100 − R) × série, arrondi au point le plus proche. Sans MMR historique comparable du tueur, R = 0,5. Un tueur plus fort abaisse le seuil si une telle mesure devient disponible.</p>
    <p>Une série suit les gains ou pertes de MMR. Elle augmente seulement une nouvelle variation du même signe : {config.streakMultipliers.map((value, index) => `${index === config.streakMultipliers.length - 1 ? `${index}+` : index} : ×${value}`).join(" ; ")}. Un résultat neutre interrompt la série. Les séries d’évasions et de morts restent des statistiques séparées.</p>
    <p>Il faut au moins {config.minimumCoverage * 100} % des pondérations et {config.minimumActionEmblems} emblèmes parmi objectifs, altruisme et poursuite. Sinon le MMR reste inchangé. Pour les données partielles, les poids disponibles sont redistribués puis le score est rapproché de 50 selon leur couverture : S = 50 + couverture × (score redistribué − 50).</p>
    <p>Déconnexion et abandon identifiés valent une absence d’évasion ; leur contribution reste évaluée par les emblèmes. Une trappe explicitement identifiée vaut une évasion. Un statut inconnu reste manquant. L’AFK et le sacrifice volontaire ne sont pas déduits des scores. Les parties annulées sont exclues du calcul.</p>
    <p>Départ : {config.initialRating} par mode. Limites : {config.minimumRating} à {config.maximumRating} MMR, ±{config.maximumDelta} points par partie. L’historique est rejoué dans l’ordre des dates et identifiants ; les corrections et suppressions recalculent les parties suivantes.</p>
    <p>Exemples avec un adversaire neutre, des données complètes et aucune série : mourir avec quatre emblèmes iridescents, trois coéquipiers échappés et 40 000 BP donne 76,25/100 et +8 MMR. S’échapper seul avec quatre emblèmes Aucun et 0 BP donne 23,75/100 et −8 MMR. Quatre évasions et quatre emblèmes iridescents chacun permettent quatre gains de +16.</p>
    <small>Version : {config.version}. Les séries sont une hypothèse expérimentale {config.streaksEnabled ? "activée" : "désactivée"}.</small>
  </details>;
}
