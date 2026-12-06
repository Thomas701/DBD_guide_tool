import { createContext, useContext, useLayoutEffect, useRef } from "react";
import { createPortal } from "react-dom";
import { RichDescription } from "../../components/RichDescription.js";
import { perkFor, statisticsImage } from "./StatisticsRankings.js";

export interface PerkTexts {
  descriptionOverrides: Readonly<Record<string, string>>;
  perkNames: Readonly<Record<string, string>>;
}

const PerkTextsContext = createContext<PerkTexts>({ descriptionOverrides: {}, perkNames: {} });
export const PerkTextsProvider = PerkTextsContext.Provider;

/** French name of a perk seen in Behaviour statistics (custom name first), or its raw label when unknown. */
export function usePerkName(): (icon: { url: string; label: string | null }) => string {
  const { perkNames } = useContext(PerkTextsContext);
  return icon => {
    const perk = perkFor(icon.label ?? "", icon.url);
    return (perk && (perkNames[perk.id] ?? perk.name.fr ?? perk.name.en)) || icon.label || "Perk inconnue";
  };
}

/** Modal description of a perk icon from Behaviour statistics (leaderboard builds, match history loadouts). */
export function PerkDescriptionDialog({ icon, onClose }: { icon: { url: string; label: string | null }; onClose: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const { descriptionOverrides } = useContext(PerkTextsContext);
  const perk = perkFor(icon.label ?? "", icon.url);
  const name = usePerkName()(icon);
  useLayoutEffect(() => { const element = dialog.current!; element.showModal(); return () => element.close(); }, []);
  // Rendered in <body> so that it does not inherit the styles of the dialog or card that opened it. React still
  // bubbles its events to the opener: its "close" must not close a participant dialog that contains the perk.
  return createPortal(<dialog ref={dialog} className="app-modal leaderboard-perk-dialog" aria-label={`Description de ${name}`}
    onClose={event => event.stopPropagation()}
    onCancel={event => { event.preventDefault(); event.stopPropagation(); onClose(); }}
    onClick={event => { event.stopPropagation(); if (event.target === event.currentTarget) onClose(); }}>
    <header><h2>{name}</h2><button type="button" aria-label="Fermer la description" onClick={onClose}>×</button></header>
    <div className="leaderboard-perk-description"><img src={statisticsImage(icon.url, icon.label ?? "") ?? undefined} alt="" />
      <RichDescription description={perk?.description.fr ?? perk?.description.en ?? null} editableHtml={perk ? descriptionOverrides[perk.id] ?? perk.nativeDescriptionHtml ?? null : null} />
    </div>
  </dialog>, document.body);
}
