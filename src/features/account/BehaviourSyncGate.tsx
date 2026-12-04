import { useEffect, useState, type ReactNode } from "react";
import type { SupabaseClient } from "@supabase/supabase-js";
import { StatisticsConnection } from "../statistics/StatisticsConnection.js";
import { statisticsBrowser } from "../../services/statistics-extension.js";
import { behaviourLinked, type CollectorStatus } from "../../services/cloud-statistics.js";

type GateState = "checking" | "required" | "open";

/**
 * After signing in, the tabs stay locked until the account is associated with Behaviour (remote statistics
 * synchronization). Administrators and consultants are exempt. The status is checked again every few seconds and
 * whenever the tab gets the focus, so the site opens by itself as soon as the association is confirmed. If the
 * status cannot be read (server unavailable), the site opens rather than locking everyone out.
 */
export function BehaviourSyncGate({ client, exempt, children }: { client: SupabaseClient; exempt: boolean; children: ReactNode }) {
  const [state, setState] = useState<GateState>(exempt ? "open" : "checking");
  const [revoked, setRevoked] = useState<string | null>(null);
  useEffect(() => {
    if (exempt) { setState("open"); return; }
    let active = true, checking = false;
    async function check(): Promise<void> {
      if (checking || !active) return;
      checking = true;
      try {
        const result = await client.rpc("statistics_collector_status");
        if (!active) return;
        if (result.error) { setState(current => current === "checking" ? "open" : current); return; }
        const status = result.data as CollectorStatus | null;
        // Once open, the site stays open for the session (a later revocation is shown in the Statistics tab).
        if (behaviourLinked(status)) { setState("open"); active = false; return; }
        setRevoked(status?.remote && status.lastSeenAt ? status.message ?? "Behaviour demande une nouvelle connexion." : null);
        setState("required");
      } catch {
        if (active) setState(current => current === "checking" ? "open" : current);
      } finally { checking = false; }
    }
    void check();
    const timer = window.setInterval(() => { if (document.visibilityState === "visible") void check(); }, 4_000);
    const refresh = (): void => { void check(); };
    window.addEventListener("focus", refresh);
    return () => { active = false; window.clearInterval(timer); window.removeEventListener("focus", refresh); };
  }, [client, exempt]);
  if (state === "open") return <>{children}</>;
  if (state === "checking") return <main className="account-page"><section className="account-card"><p role="status">Vérification de la synchronisation Behaviour…</p></section></main>;
  return <BehaviourOnboarding revoked={revoked} />;
}

function BehaviourOnboarding({ revoked }: { revoked: string | null }) {
  const browser = statisticsBrowser(navigator.userAgent);
  return <main className="account-page behaviour-gate" aria-labelledby="behaviour-gate-title">
    <section className="account-card behaviour-gate-card">
      <span className="eyebrow">Dernière étape avant d’accéder au site</span>
      <h1 id="behaviour-gate-title">Synchronisez vos parties Behaviour</h1>
      <p className="behaviour-gate-lead">Les onglets (builds, perks, statistiques, classement, maps…) se débloquent <strong>dès que votre compte Behaviour est associé</strong>. Cette opération se fait une seule fois et prend environ deux minutes. La page s’ouvrira ensuite toute seule, sans rechargement.</p>
      {revoked && <p className="behaviour-gate-warning" role="alert">Votre ancienne association n’est plus valable : {revoked} Reconnectez Behaviour ci-dessous.</p>}
      {!browser.supported && <p className="behaviour-gate-warning" role="alert">Ce navigateur ne permet pas l’association. Ouvrez ce site <strong>sur un ordinateur</strong> avec Chrome, Edge, Opera ou Brave, connectez-vous avec le même compte Google, puis suivez les étapes ci-dessous. Vos données seront ensuite consultables ici aussi.</p>}
      <ol className="behaviour-gate-steps">
        <li><strong>Cliquez sur « Installer l’extension et connecter Behaviour »</strong>, juste en dessous des étapes (« Connecter Behaviour » si l’extension est déjà installée). La boutique officielle de l’extension s’ouvre dans un nouvel onglet.</li>
        <li><strong>Ajoutez l’extension</strong> à votre navigateur (bouton « Ajouter à Chrome » ou équivalent), puis <strong>revenez sur cet onglet</strong>. L’extension est détectée automatiquement.</li>
        <li><strong>Connectez-vous à votre compte Behaviour</strong> dans l’onglet officiel qui s’ouvre (le compte lié à Dead by Daylight). Votre mot de passe reste sur le site de Behaviour.</li>
        <li><strong>Attendez la confirmation</strong> « Compte Behaviour associé » : le site se débloque immédiatement. Ensuite, vos parties sont importées automatiquement toutes les 5 minutes, même navigateur fermé.</li>
      </ol>
      <StatisticsConnection />
      <p className="behaviour-gate-why"><strong>Pourquoi ?</strong> Le MMR, le classement et les statistiques reposent sur vos parties. Seule l’autorisation de lecture de vos parties est transmise, chiffrée ; vous pouvez désactiver la synchronisation à tout moment depuis l’onglet Statistiques. Le bouton « Se déconnecter » reste disponible en haut de la page.</p>
    </section>
  </main>;
}
