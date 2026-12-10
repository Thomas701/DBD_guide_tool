import { useEffect, useRef, useState, type ClipboardEvent, type FormEvent } from "react";
import { supabase } from "../../app/cloud.js";
import { BEHAVIOUR_LINK_EVENT } from "../../services/cloud-statistics.js";
import {
  BehaviourCodeRefusedError, connectBehaviourWithCode, forgetBehaviourLogin, prepareBehaviourLogin, readBehaviourCode, type BehaviourLogin,
} from "../../services/behaviour-login.js";

/**
 * Behaviour association without the extension (phones, Firefox, Safari, or when the extension's tab does not open): a
 * real link opens Behaviour's login (a tap on a link is never blocked, unlike a script opening a tab), then the player
 * pastes back the address of the page Behaviour ends on, and the server finishes the association.
 */
export function BehaviourCodeLogin() {
  const [login, setLogin] = useState<BehaviourLogin | null>(null);
  const [attempt, setAttempt] = useState(0);
  const [address, setAddress] = useState("");
  const [opened, setOpened] = useState(false);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const busyRef = useRef(false);
  const field = useRef<HTMLInputElement>(null);
  const canPaste = typeof navigator.clipboard?.readText === "function";

  useEffect(() => {
    let active = true;
    void (async () => {
      const { data } = await supabase!.auth.getSession();
      const owner = data.session?.user.id;
      if (!owner) throw new Error("Reconnectez-vous à votre compte.");
      const next = await prepareBehaviourLogin(owner);
      if (active) setLogin(next);
    })().catch((cause: unknown) => { if (active) setError(cause instanceof Error ? cause.message : "Connexion Behaviour indisponible."); });
    return () => { active = false; };
  }, [attempt]);

  async function submit(text: string): Promise<void> {
    if (busyRef.current || !login) return;
    const reading = readBehaviourCode(text);
    if ("error" in reading) { setNotice(null); setError(reading.error); return; }
    busyRef.current = true; setBusy(true); setError(null);
    setNotice("Association en cours, cela peut prendre jusqu’à une minute…");
    try {
      await connectBehaviourWithCode(supabase!, reading.code, login.verifier);
      forgetBehaviourLogin();
      setNotice("Compte Behaviour associé. Vos parties arrivent automatiquement.");
      window.dispatchEvent(new Event(BEHAVIOUR_LINK_EVENT));
    } catch (cause) {
      setNotice(null);
      setError(cause instanceof Error ? cause.message : "Association impossible. Réessayez.");
      // A refused code cannot be used again: the next login starts over with a new verifier.
      if (cause instanceof BehaviourCodeRefusedError) {
        forgetBehaviourLogin(); setLogin(null); setOpened(false); setAddress(""); setAttempt(value => value + 1);
      }
    } finally { busyRef.current = false; setBusy(false); }
  }

  async function paste(): Promise<void> {
    let text: string;
    try { text = await navigator.clipboard.readText(); } catch {
      setNotice(null);
      setError("Le navigateur a refusé le collage automatique : appuyez longuement dans le champ, puis « Coller ».");
      field.current?.focus();
      return;
    }
    setAddress(text);
    await submit(text);
  }

  /** A pasted address holding a code is sent at once: on a phone, pasting is the last step. */
  function pasted(event: ClipboardEvent<HTMLInputElement>): void {
    const text = event.clipboardData.getData("text");
    if (!text || "error" in readBehaviourCode(text)) return;
    event.preventDefault();
    setAddress(text);
    void submit(text);
  }

  function send(event: FormEvent<HTMLFormElement>): void {
    event.preventDefault();
    void submit(address);
  }

  return <div className="behaviour-code-login">
    <ol className="behaviour-code-steps">
      <li>
        <p><strong>Ouvrez la connexion Behaviour</strong> et connectez-vous avec le compte lié à Dead by Daylight (Steam, Xbox, PlayStation, Epic…). Votre mot de passe reste sur le site de Behaviour.</p>
        {login ? <a className="primary-button behaviour-code-open" href={login.url} target="_blank" rel="noopener noreferrer" onClick={() => { setOpened(true); setError(null); }}>
          {opened ? "Rouvrir la connexion Behaviour" : "Ouvrir la connexion Behaviour"}
        </a> : <button className="primary-button" type="button" disabled>Préparation…</button>}
      </li>
      <li>
        <p>Behaviour affiche ensuite <strong>« Une erreur est survenue »</strong> : c’est normal, la connexion a fonctionné. <strong>Copiez l’adresse de cette page</strong> (appui long sur la barre d’adresse puis « Copier », ou bouton Partager puis « Copier »), puis revenez sur ce site.</p>
      </li>
      <li>
        <p><strong>Collez l’adresse ici</strong> : l’association se termine aussitôt.</p>
        <form className="behaviour-code-form" onSubmit={send}>
          <label htmlFor="behaviour-code-address">Adresse de la page Behaviour</label>
          <input id="behaviour-code-address" ref={field} type="text" inputMode="url" autoComplete="off" autoCapitalize="none" autoCorrect="off" spellCheck={false} enterKeyHint="go"
            placeholder="https://stats.deadbydaylight.com/fr?code=…" value={address} disabled={busy}
            onChange={event => setAddress(event.target.value)} onPaste={pasted} />
          <div className="behaviour-code-actions">
            {canPaste && <button className="secondary-button" type="button" disabled={busy || !login} onClick={() => void paste()}>Coller l’adresse copiée</button>}
            <button className="primary-button" type="submit" disabled={busy || !login || !address.trim()}>{busy ? "Association…" : "Valider"}</button>
          </div>
        </form>
      </li>
    </ol>
    {notice && <p role="status" aria-live="polite">{notice}</p>}
    {error && <p className="error" role="alert">{error}</p>}
    <details className="behaviour-code-help"><summary>Un problème ?</summary>
      <ul>
        <li>La page Behaviour s’est ouverte à la place de ce site : copiez son adresse, puis revenez ici (bouton retour ou en rouvrant ce site). L’association reprend où elle en était.</li>
        <li>Behaviour affiche vos statistiques au lieu de « Une erreur est survenue » : déconnectez-vous du site Behaviour (menu en haut, « Se déconnecter »), puis rouvrez la connexion depuis ce site.</li>
        <li>Le code n’est valable que quelques minutes et une seule fois : en cas de refus, rouvrez la connexion et copiez la nouvelle adresse.</li>
      </ul>
    </details>
  </div>;
}
