import { perkIconUrl } from "../../app/assets.js";
import type { PlayedBuild } from "../../services/played-builds.js";

export function PlayedBuilds({ builds, readOnly, onAdd, onDismiss }: { builds: readonly PlayedBuild[]; readOnly: boolean; onAdd: (build: PlayedBuild) => void; onDismiss: (key: string) => void }) {
  return <section className="build-summary-content played-builds" aria-label="Builds joués">
    <div className="compact-section-heading"><div><h2>Builds joués</h2></div></div>
    <p>Retrouvez les builds de votre historique qui ne sont pas encore enregistrés.</p>
    <ul>{builds.map(build => <li key={build.key}>
      <strong>{build.draft.name}</strong>
      <div className="played-build-perks">{build.perks.map(perk => <img key={perk.id} src={perkIconUrl(perk) ?? undefined} alt={perk.name.fr ?? perk.name.en ?? perk.id} title={perk.name.fr ?? perk.name.en ?? perk.id} loading="lazy" />)}</div>
      <div className="played-build-actions"><button type="button" className="secondary-button" disabled={readOnly} onClick={() => onAdd(build)}>Ajouter ce build</button><button type="button" className="text-button" disabled={readOnly} aria-label={`Ne plus proposer ${build.draft.name}`} title="Ne plus proposer ce build" onClick={() => onDismiss(build.key)}>✕</button></div>
    </li>)}</ul>
  </section>;
}
