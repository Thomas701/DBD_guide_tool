import { useEffect, useRef, useState, type ReactNode } from "react";
import { supabase } from "../../app/cloud.js";
import { BEHAVIOUR_LINK_EVENT, behaviourLinked } from "../../services/cloud-statistics.js";
import { statisticsBrowser, statisticsExtensionMessage, statisticsStoreUrl } from "../../services/statistics-extension.js";
import { BehaviourCodeLogin } from "./BehaviourCodeLogin.js";

const SETUP_KEY = "dbd-statistics-setup";

/**
 * Behaviour association. Browsers able to install the extension use it; phones and other browsers (and anyone whose
 * extension or Behaviour tab does not open) associate without it, by bringing back the address of Behaviour's login.
 * `guide` (the steps of the extension) is only shown while the extension is the way chosen.
 */
export function StatisticsConnection({ guide }: { guide?: ReactNode } = {}) {
  const browser = statisticsBrowser(navigator.userAgent);
  const [mode, setMode] = useState<"extension" | "code">(browser.supported ? "extension" : "code");
  const [installed, setInstalled] = useState(false);
  const [linked, setLinked] = useState(false);
  const [pending, setPending] = useState(false);
  const [ready, setReady] = useState(false);
  const [busy, setBusy] = useState(false);
  const [storeUrl, setStoreUrl] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const busyRef = useRef(false), attempted = useRef(false), userId = useRef<string | null>(null);
  const generation = useRef(0);

  useEffect(() => {
    let active = true, checking = false;
    void fetch(`${import.meta.env.BASE_URL}extension-store.json`).then(response => response.json()).then(data => {
      if (active) setStoreUrl(statisticsStoreUrl(data.chromeWebStoreUrl));
    }).catch(() => undefined);
    async function check(): Promise<void> {
      if (checking || busyRef.current) return;
      const current = generation.current;
      checking = true;
      try {
        const session = await supabase!.auth.getSession();
        const owner = session.data.session?.user.id ?? null;
        const [server, extension] = await Promise.all([
          supabase!.rpc("statistics_collector_status"),
          statisticsExtensionMessage({ type: "DBD_EXTENSION_STATUS" }).catch(() => null),
        ]);
        if (!active || busyRef.current || current !== generation.current) return;
        userId.current = owner;
        const available = Boolean(extension?.guidedSetupSupported);
        setInstalled(available); setReady(true);
        const waiting = Boolean(owner && sessionStorage.getItem(SETUP_KEY) === owner);
        setPending(waiting);
        if (!server.error) {
          setLinked(behaviourLinked(server.data));
          if (server.data?.remote && server.data.state === "success" && waiting) {
            sessionStorage.removeItem(SETUP_KEY); setPending(false); setError(null);
            setNotice("Synchronisation distante activée. Vous pouvez fermer le navigateur et éteindre votre PC.");
            return;
          }
          if (server.data?.remote && server.data.state === "waiting_for_login" && server.data.lastSeenAt) {
            sessionStorage.removeItem(SETUP_KEY); setPending(false);
            setError(server.data.message ?? "Behaviour demande une nouvelle connexion.");
            return;
          }
          if (server.data?.remote) {
            if (waiting) {
              sessionStorage.removeItem(SETUP_KEY); setPending(false);
              setNotice(server.data.state === "error" ? null : "Compte Behaviour associé. La collecte se poursuit automatiquement, même navigateur fermé.");
            }
            return;
          }
        }
        if (waiting && !server.data?.remote && extension?.userId === owner && extension.status?.includes("indisponible")) setNotice(extension.status);
        if (waiting && available && !attempted.current) { attempted.current = true; void connect(); }
      } finally { checking = false; }
    }
    const refresh = () => { void check().catch(() => undefined); };
    const extensionReady = (event: MessageEvent) => {
      if (event.source === window && event.origin === location.origin && event.data?.source === "DBD_STATISTICS_EXTENSION" && event.data.type === "READY") refresh();
    };
    refresh();
    const timer = window.setInterval(() => { if (sessionStorage.getItem(SETUP_KEY)) refresh(); }, 2_000);
    window.addEventListener("focus", refresh);
    window.addEventListener("message", extensionReady);
    window.addEventListener(BEHAVIOUR_LINK_EVENT, refresh);
    return () => {
      active = false; clearInterval(timer);
      window.removeEventListener("focus", refresh); window.removeEventListener("message", extensionReady); window.removeEventListener(BEHAVIOUR_LINK_EVENT, refresh);
    };
  }, []);

  async function connect(): Promise<void> {
    if (busyRef.current) return;
    generation.current++;
    busyRef.current = true; setBusy(true); setError(null);
    try {
      const extension = await statisticsExtensionMessage({ type: "DBD_EXTENSION_STATUS" });
      if (!extension.guidedSetupSupported) throw new Error("Installez la dernière version de l’extension pour continuer.");
      setInstalled(true); attempted.current = true;
      const session = await supabase!.auth.getSession();
      const owner = session.data.session?.user.id;
      if (!owner) throw new Error("Reconnectez-vous à votre compte.");
      let reply;
      if (extension.userId === owner && !extension.cloudConnected) {
        reply = await statisticsExtensionMessage({ type: "DBD_EXTENSION_LOGIN", userId: owner });
      } else {
        const result = await supabase!.rpc("create_statistics_collector");
        if (result.error) throw result.error;
        reply = await statisticsExtensionMessage({ type: "DBD_EXTENSION_PAIR", openLogin: true, forceLogin: extension.userId === owner && extension.cloudConnected, pairing: {
          userId: owner,
          supabaseUrl: import.meta.env.VITE_SUPABASE_URL,
          publishableKey: import.meta.env.VITE_SUPABASE_PUBLISHABLE_KEY,
          collectorToken: result.data,
        } });
      }
      setNotice(reply.loginRequired ? "Connectez-vous dans l’onglet Behaviour ouvert. L’association se terminera automatiquement." : "Connexion détectée. Transmission sécurisée à Supabase en cours…");
    } catch (cause) { setError(cause instanceof Error ? cause.message : "Connexion impossible."); }
    finally { busyRef.current = false; setBusy(false); }
  }

  function start(): void {
    if (!userId.current || busyRef.current) return;
    sessionStorage.setItem(SETUP_KEY, userId.current);
    setPending(true); setError(null);
    if (!installed && !pending) {
      attempted.current = false;
      setNotice("Installez l’extension dans l’onglet ouvert. Cette page reprendra automatiquement, sans rechargement.");
      window.open(storeUrl ?? `${import.meta.env.BASE_URL}extension-installation.html?setup=1`, "_blank", "noopener,noreferrer");
    } else { void connect(); }
  }

  /** Associating without the extension ends a pending extension setup, so it does not resume behind the player's back. */
  function chooseMode(next: "extension" | "code"): void {
    if (next === "code") { sessionStorage.removeItem(SETUP_KEY); setPending(false); attempted.current = true; }
    setNotice(null); setError(null); setMode(next);
  }

  async function disconnect(): Promise<void> {
    if (busyRef.current) return;
    generation.current++;
    busyRef.current = true; setBusy(true); setError(null);
    try {
      const result = await supabase!.rpc("revoke_statistics_collector");
      if (result.error) throw result.error;
      await statisticsExtensionMessage({ type: "DBD_EXTENSION_DISCONNECT", userId: userId.current }).catch(() => undefined);
      sessionStorage.removeItem(SETUP_KEY); attempted.current = false;
      setPending(false); setLinked(false); setNotice("Synchronisation désactivée. Vos statistiques enregistrées restent conservées.");
      window.dispatchEvent(new Event(BEHAVIOUR_LINK_EVENT));
    } catch (cause) { setError(cause instanceof Error ? cause.message : "Déconnexion impossible."); }
    finally { busyRef.current = false; setBusy(false); }
  }

  const extension = mode === "extension";
  return <>{!linked && extension && guide}<section className="statistics-connection" aria-label="Connexion Behaviour">
    {linked ? <div className="statistics-connection-linked">
      <p role="status">✓ Compte Behaviour associé.</p>
      <button className="secondary-button statistics-disconnect" type="button" disabled={busy} onClick={() => void disconnect()}>Désactiver la synchronisation</button>
    </div> : extension ? <ol className="statistics-setup-steps">
      <li className={installed ? "complete" : ""}>{installed ? "✓ Extension installée" : "Installer l’extension"}</li>
      <li>Se connecter à Behaviour</li>
      <li>Synchronisation automatique</li>
    </ol> : <p className="statistics-connection-mode">{browser.supported ? "Connexion sans extension :" : "Sur ce navigateur, la connexion se fait sans extension, en trois étapes :"}</p>}
    {!linked && (extension ? <>
      <button className="primary-button" type="button" disabled={busy || !ready} onClick={start}>
        {!ready ? "Vérification…" : busy ? "Connexion en cours…" : !installed ? pending ? "Vérifier l’extension installée" : "Installer l’extension et connecter Behaviour" : pending ? "Rouvrir la connexion Behaviour" : "Connecter Behaviour"}
      </button>
      {!installed && pending && <a href={storeUrl ?? `${import.meta.env.BASE_URL}extension-installation.html`} target="_blank" rel="noreferrer">Ouvrir l’installation</a>}
      {!installed && <p>Une confirmation d’installation sera demandée par {browser.name}. Le site reprend ensuite automatiquement.</p>}
      <p className="statistics-connection-alternative">L’extension ne s’installe pas ou l’onglet Behaviour ne s’ouvre pas ?{" "}
        <button className="text-button" type="button" disabled={busy} onClick={() => chooseMode("code")}>Se connecter sans extension</button></p>
    </> : <>
      <BehaviourCodeLogin />
      {browser.supported && <p className="statistics-connection-alternative"><button className="text-button" type="button" onClick={() => chooseMode("extension")}>Utiliser plutôt l’extension</button></p>}
    </>)}
    {extension && pending && !linked && <button className="secondary-button" type="button" disabled={busy} onClick={() => void disconnect()}>Annuler l’association</button>}
    {extension && pending && <p>Gardez le navigateur ouvert jusqu’à la confirmation de l’association.</p>}
    {notice && <p role="status" aria-live="polite">{notice}</p>}
    {error && <p className="error" role="alert">{error}</p>}
    <details><summary>Aide et confidentialité</summary>
      <p>Seule l’autorisation Behaviour est transmise à Supabase, où elle est conservée chiffrée. Votre mot de passe reste sur le site officiel. Une reconnexion sera nécessaire si Behaviour révoque l’autorisation.</p>
      <p>Désactiver la synchronisation supprime les jetons du serveur et verrouille le site jusqu’à une nouvelle association. Vos parties enregistrées sont conservées. Sur un ordinateur partagé, utilisez un profil de navigateur distinct pour chaque joueur.</p>
      <a href={`${import.meta.env.BASE_URL}extension-installation.html`} target="_blank" rel="noreferrer">Aide à l’installation de l’extension</a>
    </details>
  </section></>;
}
