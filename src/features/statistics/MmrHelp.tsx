import { useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { MmrRankLegend } from "../../components/MmrRankBadge.js";
import { MMR_PLACEMENT_MATCHES } from "../../services/mmr-ranks.js";
import { EMBLEM_WIN_VALUES, EMBLEM_QUALITY_LABELS, evaluatePerformance, expectedPerformance, type EmblemScale } from "../../services/performance-mmr.js";
import { EMBLEM_LABELS, SURVIVOR_MMR_CONFIG as survivorConfig, type SurvivorEmblem } from "../../services/survivor-mmr.js";
import { KILLER_EMBLEM_LABELS, KILLER_MMR_CONFIG as killerConfig, type KillerEmblem } from "../../services/killer-mmr.js";

/**
 * "Comment fonctionne le MMR ?" window of the leaderboard. Every number shown here is computed from the
 * MMR configuration (weights, emblem scales, threshold curve, limits), so the text follows the formula.
 */

type Side = "survivor" | "killer";
type HelpConfig = {
  k: number; initialRating: number; referenceRating: number; performanceScale: number;
  minimumRating: number; maximumRating: number; maximumDelta: number; version: string;
  weights: Record<string, number>; emblems: Record<string, EmblemScale>;
};

const RATING_MARKERS = [300, 600, 900, 1200, 1600] as const;
const format = (value: number, digits = 1) => value.toLocaleString("fr-FR", { maximumFractionDigits: digits });
const signed = (value: number) => `${value > 0 ? "+" : value < 0 ? "−" : ""}${Math.abs(value)}`;

function clampedDelta(config: HelpConfig, rating: number, score: number): number {
  const raw = config.k * (score / 100 - expectedPerformance(rating, config));
  const rounded = Math.sign(raw) * Math.floor(Math.abs(raw) + 0.5);
  return Math.min(config.maximumDelta, Math.max(-config.maximumDelta, rounded));
}

const emblemSpan = (scale: EmblemScale) => EMBLEM_WIN_VALUES[scale][4] - EMBLEM_WIN_VALUES[scale][0];
const totalEmblemSpan = (config: HelpConfig) => Object.values(config.emblems).reduce((sum, scale) => sum + emblemSpan(scale), 0);
/** Points (out of 100) an emblem moves between "Aucun" and "Irisé" when every criterion is known. */
const emblemImpact = (config: HelpConfig, name: string) => config.weights.emblems! * emblemSpan(config.emblems[name]!) / totalEmblemSpan(config);
/** Points (out of 100) gained for each quality step of a standard emblem. */
const emblemStep = (config: HelpConfig) => config.weights.emblems! / totalEmblemSpan(config);

function survivorScenario(levels: Record<SurvivorEmblem, number>, escape: number, team: number) {
  const { performance, delta } = evaluatePerformance({ config: survivorConfig, values: { escape, team }, levels, rating: survivorConfig.initialRating, streakBefore: 0, reliableExtra: true, anomalies: [], insufficientReason: "" });
  return { score: performance.finalScore ?? 0, delta };
}

function killerScenario(levels: Record<KillerEmblem, number>, result: number) {
  const { performance, delta } = evaluatePerformance({ config: killerConfig, values: { result }, levels, rating: killerConfig.initialRating, streakBefore: 0, reliableExtra: true, anomalies: [], insufficientReason: "" });
  return { score: performance.finalScore ?? 0, delta };
}

export function MmrHelp({ killerMode }: { killerMode: boolean }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const body = useRef<HTMLDivElement>(null);
  const [side, setSide] = useState<Side>(killerMode ? "killer" : "survivor");
  const open = () => {
    setSide(killerMode ? "killer" : "survivor");
    dialog.current?.showModal();
    if (body.current) body.current.scrollTop = 0;
  };
  const close = () => dialog.current?.close();
  const content = <dialog ref={dialog} className="mmr-help-dialog" aria-label="Comment fonctionne le MMR ?"
    onClose={event => event.stopPropagation()} onCancel={event => event.stopPropagation()}
    onClick={event => { if (event.target === event.currentTarget) close(); }}>
    <header className="mmr-help-header">
      <div><small>CLASSEMENT · GUIDE DU MMR</small><h2>Comment fonctionne le MMR ?</h2></div>
      <button type="button" className="secondary-button" aria-label="Fermer l’explication du MMR" onClick={close}>✕</button>
    </header>
    <div className="mmr-help-side" role="group" aria-label="Camp expliqué">
      <button type="button" aria-pressed={side === "survivor"} onClick={() => setSide("survivor")}>Survivant</button>
      <button type="button" aria-pressed={side === "killer"} onClick={() => setSide("killer")}>Tueur</button>
    </div>
    <div ref={body} className="mmr-help-body">
      {side === "killer" ? <KillerGuide /> : <SurvivorGuide />}
      <RanksSection />
      <GoodToKnow side={side} />
    </div>
  </dialog>;
  return <>
    <button type="button" className="mmr-help-button" aria-label="Comment fonctionne le MMR ?" title="Comment fonctionne le MMR ?" aria-haspopup="dialog" onClick={open}>?</button>
    {/* Rendered at the root of the page: inside the table header it would inherit the header's bold, non-wrapping text. */}
    {typeof document === "undefined" ? content : createPortal(content, document.body)}
  </>;
}

function Section({ title, children, className = "" }: { title: string; children: ReactNode; className?: string }) {
  return <section className={`mmr-help-section ${className}`}><h3>{title}</h3>{children}</section>;
}

function Summary({ config, separate }: { config: HelpConfig; separate: string }) {
  return <Section title="En bref" className="mmr-help-summary">
    <ol>
      <li><strong>Chaque partie reçoit une note de performance sur 100.</strong> Elle mesure ce que vous avez accompli, pas seulement la victoire.</li>
      <li><strong>Cette note est comparée à une note à atteindre</strong>, qui dépend de votre MMR avant la partie : {format(expectedPerformance(config.initialRating, config) * 100)}/100 à {config.initialRating} MMR, puis de plus en plus haute quand votre MMR monte.</li>
      <li><strong>Au-dessus, vous gagnez des points ; en dessous, vous en perdez.</strong> Plus l’écart est grand, plus la variation est forte (au maximum ±{config.maximumDelta} points par partie).</li>
    </ol>
    <p>Tout le monde commence à {config.initialRating} MMR. {separate}</p>
  </Section>;
}

function Criteria({ items }: { items: { label: string; weight: number; text: ReactNode }[] }) {
  return <ul className="mmr-help-criteria">{items.map(item => <li key={item.label}>
    <div className="mmr-help-criterion-head"><strong>{item.label}</strong><span>{item.weight} % de la note</span></div>
    <div className="mmr-help-meter" aria-hidden="true"><span style={{ width: `${item.weight}%` }} /></div>
    <p>{item.text}</p>
  </li>)}</ul>;
}

function EmblemTable({ config, labels, descriptions }: { config: HelpConfig; labels: Record<string, string>; descriptions: Record<string, string> }) {
  return <>
    <div className="mmr-help-table-wrap"><table className="mmr-help-table">
      <thead><tr><th scope="col">Emblème</th><th scope="col">Ce qu’il récompense dans le jeu</th><th scope="col">Poids max.</th></tr></thead>
      <tbody>{Object.keys(config.emblems).map(name => <tr key={name}>
        <th scope="row">{labels[name]}{config.emblems[name] === "high" && <em className="mmr-help-tag">barème renforcé</em>}</th>
        <td>{descriptions[name]}</td>
        <td>{format(emblemImpact(config, name))} pts</td>
      </tr>)}</tbody>
    </table></div>
    <p className="mmr-help-muted">Chaque qualité vaut des points, comme dans le barème « MMRScore » du jeu : {EMBLEM_QUALITY_LABELS.map((label, level) => `${label} ${signed(EMBLEM_WIN_VALUES.standard[level]!)}`).join(" · ")}. Le barème renforcé donne {signed(EMBLEM_WIN_VALUES.high[4])} pour Irisé. Chaque palier gagné sur un emblème vaut environ {format(emblemStep(config))} points de note, que ce soit de Aucun à Bronze ou de Or à Irisé. La correspondance entre qualité visible et points du jeu est une estimation du site.</p>
  </>;
}

function ThresholdSection({ config, example }: { config: HelpConfig; example: ReactNode }) {
  const good = 70, bad = 30;
  return <Section title="Comment une partie fait varier votre MMR">
    <p>Variation = {config.k} × (note − note à atteindre) ÷ 100, arrondie et limitée à ±{config.maximumDelta}. Par exemple, à {config.initialRating} MMR, une note de {good}/100 rapporte <b className="positive">{signed(clampedDelta(config, config.initialRating, good))}</b> et une note de {bad}/100 coûte <b className="negative">{signed(clampedDelta(config, config.initialRating, bad))}</b>.</p>
    <div className="mmr-help-table-wrap"><table className="mmr-help-table mmr-help-thresholds">
      <thead><tr><th scope="col">Votre MMR</th><th scope="col">Note à atteindre</th><th scope="col">Gain max. (note 100)</th><th scope="col">Perte max. (note 0)</th></tr></thead>
      <tbody>{RATING_MARKERS.map(rating => <tr key={rating}>
        <th scope="row">{rating}</th>
        <td>{format(expectedPerformance(rating, config) * 100)}/100</td>
        <td className="positive">{signed(clampedDelta(config, rating, 100))}</td>
        <td className="negative">{signed(clampedDelta(config, rating, 0))}</td>
      </tr>)}</tbody>
    </table></div>
    <p>Conséquence : plus vous montez, plus il faut bien jouer pour continuer à progresser, et plus une mauvaise partie coûte cher. Votre MMR se stabilise là où votre note moyenne égale la note à atteindre. Il reste toujours entre {config.minimumRating} et {config.maximumRating}.</p>
    {example}
  </Section>;
}

function Scenarios({ items }: { items: { label: string; score: number; delta: number }[] }) {
  return <div className="mmr-help-scenarios">{items.map(item => <div key={item.label}>
    <span>{item.label}</span>
    <strong>Note {format(item.score)}/100 → <b className={item.delta > 0 ? "positive" : item.delta < 0 ? "negative" : ""}>{signed(item.delta)} MMR</b></strong>
  </div>)}</div>;
}

function Advice({ items, ignored }: { items: { title: string; impact: string; text: ReactNode }[]; ignored: string[] }) {
  return <Section title="Quelles actions prioriser pour obtenir un bon MMR" className="mmr-help-advice">
    <p className="mmr-help-muted">Classées de la plus rentable à la moins rentable, d’après le poids réel de chaque élément dans la note.</p>
    <ol>{items.map((item, index) => <li key={item.title}>
      <span className="mmr-help-priority" aria-hidden="true">{index + 1}</span>
      <div><div className="mmr-help-advice-head"><strong>{item.title}</strong><span>{item.impact}</span></div><p>{item.text}</p></div>
    </li>)}</ol>
    <div className="mmr-help-ignored"><strong>N’influence pas le MMR</strong><ul>{ignored.map(text => <li key={text}>{text}</li>)}</ul></div>
  </Section>;
}

function SurvivorGuide() {
  const config = survivorConfig as unknown as HelpConfig;
  const unbroken = emblemImpact(config, "Unbroken"), action = emblemImpact(config, "Lightbringer");
  const teammate = survivorConfig.weights.team / 3;
  const passive = survivorScenario({ Lightbringer: 0, Benevolent: 0, Evader: 1, Unbroken: 3 }, 1, 0);
  const helpful = survivorScenario({ Lightbringer: 3, Benevolent: 3, Evader: 3, Unbroken: 1 }, 0, 2 / 3);
  const complete = survivorScenario({ Lightbringer: 3, Benevolent: 2, Evader: 3, Unbroken: 4 }, 1, 2 / 3);
  return <>
    <Summary config={config} separate="Chaque mode de jeu (1 contre 4, 2 contre 8, Lights Out) a son propre MMR survivant." />
    <Section title="Ce qui compte dans la note">
      <Criteria items={[
        { label: "Emblèmes", weight: survivorConfig.weights.emblems, text: "La qualité de vos quatre emblèmes de fin de partie. C’est de loin le plus important : votre contribution compte plus que le résultat." },
        { label: "Votre évasion", weight: survivorConfig.weights.escape, text: "Tout ou rien : 100 si vous vous échappez (porte ou trappe), 0 si vous mourez. Une déconnexion ou un abandon compte comme une mort." },
        { label: "Évasion des coéquipiers", weight: survivorConfig.weights.team, text: `La part des autres survivants qui s’échappent : environ ${format(teammate)} points par coéquipier en 1 contre 4. Un coéquipier affiché sans résultat avec 0 point a perdu la connexion : il compte comme non échappé.` },
      ]} />
      <EmblemTable config={config} labels={EMBLEM_LABELS} descriptions={{
        Lightbringer: "Avancer les objectifs, surtout la réparation des générateurs.",
        Benevolent: "Aider l’équipe : décrocher, soigner, relever, protéger.",
        Evader: "Occuper le tueur en poursuite et lui échapper.",
        Unbroken: "Survivre : partir vivant. Dans le barème du jeu, chaque coup, mise au sol ou crochet subi le fait baisser.",
      }} />
    </Section>
    <ThresholdSection config={config} example={<><p>Exemples à {survivorConfig.initialRating} MMR, calculés avec la formule du site (1 contre 4) :</p><Scenarios items={[
      { label: "Évasion passive : Aucun en objectifs et altruisme, Bronze en poursuite, Or en survie, aucun coéquipier échappé", ...passive },
      { label: "Mort, mais Or en objectifs, altruisme et poursuite ; 2 coéquipiers échappés", ...helpful },
      { label: "Évasion avec Or en objectifs et poursuite, Argent en altruisme, Irisé en survie ; 2 coéquipiers échappés", ...complete },
    ]} /></>} />
    <Section title="Quand une partie ne compte pas">
      <ul>
        <li>Il faut connaître au moins {survivorConfig.minimumCoverage * 100} % de la note et au moins {survivorConfig.minimumActionEmblems} des emblèmes d’action (objectifs, altruisme, poursuite). Sinon, le MMR ne change pas.</li>
        <li>Si une partie de la note manque (par exemple le résultat d’un coéquipier), le reste est recalculé sur 100 puis rapproché de 50 : le gain comme la perte sont atténués.</li>
        <li>Les parties annulées sont ignorées.</li>
        <li>Une partie de 0:00 (tueur parti au chargement) n’a pas pu se jouer : ni gain ni perte, même avec des emblèmes affichés. Si le tueur part plus tard, la partie compte comme Behaviour l’enregistre : les survivants encore en vie sont notés échappés, ceux déjà sacrifiés ont perdu.</li>
      </ul>
    </Section>
    <Advice items={[
      { title: "Survivre et s’échapper sans prendre de coups inutiles", impact: `jusqu’à ${format(survivorConfig.weights.escape + unbroken)} pts`, text: <>Votre évasion vaut {survivorConfig.weights.escape} points à elle seule, et l’emblème de survie (Inébranlable) jusqu’à {format(unbroken)} points grâce à son barème renforcé. Évitez les coups, mises au sol et crochets qui le font baisser : ne prenez pas de risques gratuits, surtout en fin de partie.</> },
      { title: "Contribuer sur les trois emblèmes d’action", impact: `jusqu’à ${format(action)} pts chacun`, text: <>Réparer (objectifs), aider l’équipe (altruisme) et tenir les poursuites pèsent autant les uns que les autres, soit {format(3 * action)} points à eux trois : autant que l’évasion et la survie réunies. Chaque palier vaut environ {format(emblemStep(config))} points : remonter un emblème de Aucun à Argent rapporte autant que passer de Argent à Irisé, et c’est souvent plus facile. Ne laissez aucun emblème vide ; une évasion passive peut faire perdre des points.</> },
      { title: "Jouer pour l’équipe jusqu’au bout", impact: `≈ ${format(teammate)} pts par coéquipier`, text: <>Chaque coéquipier qui s’échappe vous rapporte des points, et décrocher ou soigner améliore aussi votre emblème d’altruisme. Mais votre propre évasion pèse plus que celle d’un coéquipier : ne vous sacrifiez pas sans raison.</> },
      { title: "Ne jamais quitter ni abandonner", impact: `${survivorConfig.weights.escape} pts perdus`, text: "Une déconnexion ou un abandon compte comme une mort : les points de l’évasion sont perdus d’office. Après une déconnexion, Behaviour n’affiche aucun emblème : ils sont tous notés « Aucun », la pire défaite possible. En restant, vous pouvez encore remonter vos emblèmes, trouver la trappe ou aider vos coéquipiers à sortir." },
      { title: "Importer des parties complètes", impact: "condition", text: "Sans au moins deux emblèmes d’action enregistrés, la partie ne compte pas. Importez vos parties avec leurs emblèmes et le résultat de tous les survivants pour qu’elles soient évaluées pleinement." },
    ]} ignored={[
      "Les points de sang (Bloodpoints).",
      "Le niveau réel de vos adversaires : il n’est pas mesuré.",
      "Les séries de victoires ou de MMR : elles sont affichées mais ne multiplient pas les gains ni les pertes.",
      "Votre grade officiel, le personnage ou les perks en eux-mêmes : seul ce que vous accomplissez avec eux compte.",
    ]} />
  </>;
}

function KillerGuide() {
  const config = killerConfig as unknown as HelpConfig;
  const perElimination = killerConfig.weights.result / 4;
  const devout = emblemImpact(config, "Devout"), other = emblemImpact(config, "Malicious");
  const twoKills = killerScenario({ Gatekeeper: 3, Devout: 3, Malicious: 3, Chaser: 3 }, 2 / 4);
  const fourKills = killerScenario({ Gatekeeper: 2, Devout: 2, Malicious: 2, Chaser: 2 }, 1);
  const oneKill = killerScenario({ Gatekeeper: 1, Devout: 1, Malicious: 2, Chaser: 2 }, 1 / 4);
  return <>
    <Summary config={config} separate="Chaque tueur a son propre MMR, séparé pour chaque mode de jeu : changer de tueur repart de sa propre valeur." />
    <Section title="Ce qui compte dans la note">
      <Criteria items={[
        { label: "Survivants éliminés", weight: killerConfig.weights.result, text: `La part des survivants tués ou sacrifiés : ${format(perElimination)} points par survivant en 1 contre 4. Un survivant déconnecté ou qui abandonne compte comme éliminé, y compris un survivant affiché sans résultat avec 0 point (connexion perdue).` },
        { label: "Emblèmes", weight: killerConfig.weights.emblems, text: "La qualité de vos quatre emblèmes de fin de partie." },
      ]} />
      <EmblemTable config={config} labels={KILLER_EMBLEM_LABELS} descriptions={{
        Gatekeeper: "Ralentir la réparation : dans le barème du jeu, chaque coup de pied dans un générateur et chaque générateur non réparé en fin de partie comptent.",
        Devout: "Crochets et sacrifices : chaque crochet, chaque sacrifice ou mori, avec un bonus si les quatre survivants ont été accrochés.",
        Malicious: "Pression : premier crochet de chaque survivant, chaque crochet et chaque état de santé retiré.",
        Chaser: "Poursuites : des poursuites courtes terminées par une mise au sol. Un survivant qui vous sème le fait baisser.",
      }} />
    </Section>
    <ThresholdSection config={config} example={<><p>Exemples à {killerConfig.initialRating} MMR, calculés avec la formule du site (1 contre 4) :</p><Scenarios items={[
      { label: "1 élimination, Bronze en générateurs et sacrifices, Argent ailleurs", ...oneKill },
      { label: "2 éliminations avec Or sur les quatre emblèmes", ...twoKills },
      { label: "4 éliminations avec Argent sur les quatre emblèmes", ...fourKills },
    ]} /></>} />
    <Section title="Quand une partie ne compte pas">
      <ul>
        <li>Le résultat de chaque survivant (éliminé ou échappé) est indispensable : tant qu’il en manque un, le MMR ne change pas. Il est recalculé dès que les données sont complètes.</li>
        <li>Si un survivant s’est déconnecté, la partie ne peut pas vous faire perdre de MMR : avec un survivant de moins à accrocher et à poursuivre, vos emblèmes baissent sans que vous y soyez pour rien. Une perte est ramenée à 0, un gain est conservé.</li>
        <li>Sans emblèmes enregistrés, seule la moitié de la note est connue : elle est rapprochée de 50, ce qui atténue la variation dans un sens comme dans l’autre.</li>
        <li>Les parties annulées sont ignorées.</li>
      </ul>
    </Section>
    <Advice items={[
      { title: "Éliminer le plus de survivants possible", impact: `${format(perElimination)} pts par survivant`, text: <>Les éliminations font la moitié de la note : passer de 2 à 4 éliminations rapporte {format(2 * perElimination)} points. C’est le levier le plus puissant ; une partie à 3 éliminations ou plus est aussi comptée comme une victoire dans le classement.</> },
      { title: "Accrocher tout le monde, puis sacrifier", impact: `jusqu’à ${format(devout)} pts`, text: <>L’emblème Dévot a un barème renforcé : c’est l’emblème qui pèse le plus. Répartir les crochets sur les quatre survivants et conclure par des sacrifices ou des moris le fait monter.</> },
      { title: "Mettre la pression sur toute la carte", impact: `jusqu’à ${format(other)} pts chacun`, text: <>Malveillant (crochets et coups portés), Chasseur (poursuites courtes qui finissent par une mise au sol) et Gardien (générateurs défendus et encore à réparer en fin de partie) valent autant chacun. Abandonnez une poursuite qui s’éternise plutôt que de laisser les générateurs avancer. Chaque palier vaut environ {format(emblemStep(config))} points.</> },
      { title: "Se spécialiser sur un tueur", impact: "régularité", text: "Chaque tueur a son propre MMR. Jouer souvent le même tueur fait progresser un seul classement au lieu de disperser vos parties." },
      { title: "Importer des parties complètes", impact: "condition", text: "Il faut le résultat de tous les survivants pour que la partie compte, et les emblèmes pour qu’elle soit évaluée à 100 %." },
    ]} ignored={[
      "Les points de sang (Bloodpoints).",
      "Le niveau réel des survivants affrontés : il n’est pas mesuré.",
      "Les séries de victoires ou de MMR : elles sont affichées mais ne multiplient pas les gains ni les pertes.",
      "Le nombre de crochets en lui-même : il ne compte qu’à travers vos emblèmes (Dévot, Malveillant). Seul le résultat final de chaque survivant entre directement dans la note.",
    ]} />
  </>;
}

function RanksSection() {
  return <Section title="Rangs et parties de placement">
    <MmrRankLegend className="mmr-help-ranks" />
    <ul>
      <li>Chaque rang (sauf Demon) se divise en trois sous-rangs : <strong>III</strong> (entrée du rang), <strong>II</strong> puis <strong>I</strong> (le plus haut). Le nombre de losanges sous le logo indique le sous-rang.</li>
      <li>Une partie est <strong>évaluée</strong> quand elle reçoit une note (voir « Quand une partie ne compte pas »).</li>
      <li>Avant {MMR_PLACEMENT_MATCHES} parties évaluées, votre rang est <strong>provisoire</strong> : il peut encore beaucoup bouger. Sans aucune partie évaluée, vous êtes <strong>non évalué</strong> et classé après les joueurs évalués.</li>
      <li>Le classement trie par MMR, puis par nombre de victoires. Ces rangs sont propres au site et distincts des grades officiels du jeu.</li>
    </ul>
  </Section>;
}

function GoodToKnow({ side }: { side: Side }) {
  const config = side === "killer" ? killerConfig : survivorConfig;
  return <Section title="Bon à savoir">
    <ul>
      <li>Seul votre MMR avant la partie fixe la note à atteindre : le niveau des adversaires n’est pas mesuré.</li>
      <li>La colonne « MMR Streak » additionne les variations de vos dernières parties de même signe ; elle n’amplifie rien.</li>
      <li>L’historique est rejoué dans l’ordre des dates : corriger ou supprimer une partie recalcule toutes les suivantes.</li>
      <li>Ce MMR est une estimation indépendante. Le MMR officiel de Behaviour Interactive et son algorithme ne sont pas publics.</li>
    </ul>
    <small className="mmr-help-muted">Modèle {config.version}.</small>
  </Section>;
}
