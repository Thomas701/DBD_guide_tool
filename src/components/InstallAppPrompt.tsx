import { useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from "react";
import { createPortal } from "react-dom";
import { isHostedApp } from "../app/cloud.js";

/** Chrome, Edge and Samsung Internet only: the browser's own installation dialog, kept until the player asks for it. */
interface BeforeInstallPromptEvent extends Event {
  prompt(): Promise<void>;
  readonly userChoice: Promise<{ outcome: "accepted" | "dismissed" }>;
}

/**
 * - ios: Safari has no installation API, the player adds the page from the Share menu;
 * - prompt: the browser can install it in one tap, once it has announced that the page is installable;
 * - menu: other Android browsers (Firefox…) install it from their own menu.
 */
type InstallPlatform = "ios" | "prompt" | "menu";

const STORAGE_KEY = "dbd-build-tool:install-prompt";
const SNOOZE_MS = 7 * 24 * 60 * 60 * 1000;
const SHOW_DELAY_MS = 1200;

function installPlatform(): InstallPlatform | null {
  const standalone = window.matchMedia("(display-mode: standalone), (display-mode: fullscreen)").matches
    || (navigator as Navigator & { standalone?: boolean }).standalone === true;
  if (standalone) return null;
  const agent = navigator.userAgent;
  // iPadOS presents itself as a Mac: only its touch screen tells them apart.
  if (/iPhone|iPad|iPod/.test(agent) || (/Macintosh/.test(agent) && navigator.maxTouchPoints > 1)) return "ios";
  if (!/Android|Mobi/.test(agent)) return null;
  return "onbeforeinstallprompt" in window ? "prompt" : "menu";
}

function offerAllowed(): boolean {
  try {
    const saved = JSON.parse(localStorage.getItem(STORAGE_KEY) ?? "null") as { never?: boolean; installed?: boolean; until?: number } | null;
    return !saved?.never && !saved?.installed && !(typeof saved?.until === "number" && saved.until > Date.now());
  } catch { return true; }
}

function remember(choice: { never: true } | { installed: true } | { until: number }) {
  try { localStorage.setItem(STORAGE_KEY, JSON.stringify(choice)); } catch { /* private browsing: asked again next visit */ }
}

// Only the published site: the local application runs on a computer, not served over HTTPS.
const platform = isHostedApp && typeof window !== "undefined" ? installPlatform() : null;
let deferredPrompt: BeforeInstallPromptEvent | null = null;
const promptListeners = new Set<() => void>();
const notifyPrompt = () => promptListeners.forEach(listener => listener());

// Registered with the module, before React renders: the browser can announce installability as soon as the page loads.
if (platform) {
  window.addEventListener("beforeinstallprompt", event => {
    if (!offerAllowed()) return; // The player declined the window; the top bar's button (wide screens) still offers it.
    event.preventDefault();
    deferredPrompt = event as BeforeInstallPromptEvent;
    notifyPrompt();
  });
  window.addEventListener("appinstalled", () => {
    remember({ installed: true });
    deferredPrompt = null;
    notifyPrompt();
  });
}

function subscribePrompt(listener: () => void) {
  promptListeners.add(listener);
  return () => { promptListeners.delete(listener); };
}

/** Phones and tablets only: offers to add the site to the home screen so that it opens as an app, without the browser. */
export function InstallAppPrompt() {
  const [allowed, setAllowed] = useState(() => platform !== null && offerAllowed());
  const [delayElapsed, setDelayElapsed] = useState(false);
  const [installing, setInstalling] = useState(false);
  const installEvent = useSyncExternalStore(subscribePrompt, () => deferredPrompt, () => null);

  useEffect(() => {
    if (!allowed) return;
    const timer = window.setTimeout(() => setDelayElapsed(true), SHOW_DELAY_MS);
    return () => window.clearTimeout(timer);
  }, [allowed]);

  const ready = platform === "prompt" ? installEvent !== null : platform !== null;
  if (!allowed || !delayElapsed || !ready || !platform) return null;

  function close(choice: { never: true } | { installed: true } | { until: number }) {
    remember(choice);
    setAllowed(false);
  }

  async function install() {
    const event = deferredPrompt;
    if (!event) return;
    setInstalling(true);
    try {
      await event.prompt();
      const { outcome } = await event.userChoice;
      // The event can only be used once; the browser announces it again on the next visit.
      deferredPrompt = null;
      close(outcome === "accepted" ? { installed: true } : { until: Date.now() + SNOOZE_MS });
    } catch {
      setInstalling(false);
    }
  }

  return <InstallDialog platform={platform} installing={installing}
    onInstall={() => { void install(); }}
    onLater={() => close({ until: Date.now() + SNOOZE_MS })}
    onNever={() => close({ never: true })} />;
}

function InstallDialog({ platform, installing, onInstall, onLater, onNever }: {
  platform: InstallPlatform;
  installing: boolean;
  onInstall: () => void;
  onLater: () => void;
  onNever: () => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const primary = useRef<HTMLButtonElement>(null);
  useLayoutEffect(() => {
    const element = dialog.current!;
    element.showModal();
    primary.current?.focus();
    return () => element.close();
  }, []);

  return createPortal(<dialog ref={dialog} className="app-modal install-app-dialog" aria-labelledby="install-app-title" aria-describedby="install-app-summary"
    onCancel={event => { event.preventDefault(); onLater(); }}
    onClick={event => { if (event.target === event.currentTarget) onLater(); }}>
    <header>
      <img src={`${import.meta.env.BASE_URL}icons/icon-192.png`} alt="" width="44" height="44" />
      <h2 id="install-app-title">Installer l’application</h2>
      <button type="button" aria-label="Fermer" onClick={onLater}>×</button>
    </header>
    <div className="install-app-content">
      <p id="install-app-summary">Ajoutez <strong>DBD Build Tool</strong> à votre écran d’accueil : il s’ouvre en plein écran, comme une application, sans passer par le navigateur.</p>
      {platform === "ios" && <>
        <ol className="install-app-steps">
          <li>Touchez le bouton <strong>Partager</strong> <ShareIcon /> du navigateur (dans Safari, il peut se trouver dans le menu <strong>⋯</strong>).</li>
          <li>Choisissez <strong>Sur l’écran d’accueil</strong> (faites défiler la liste si besoin).</li>
          <li>Touchez <strong>Ajouter</strong>, puis ouvrez l’application depuis son icône et connectez-vous une fois.</li>
        </ol>
        <p className="install-app-hint">Option absente ? Ouvrez d’abord cette page dans Safari.</p>
      </>}
      {platform === "menu" && <ol className="install-app-steps">
        <li>Ouvrez le menu du navigateur <strong>⋮</strong>.</li>
        <li>Choisissez <strong>Installer</strong> ou <strong>Ajouter à l’écran d’accueil</strong>.</li>
      </ol>}
      <div className="install-app-actions">
        {platform === "prompt"
          ? <button ref={primary} className="primary-button" type="button" disabled={installing} onClick={onInstall}>{installing ? "Installation…" : "Installer"}</button>
          : <button ref={primary} className="primary-button" type="button" onClick={onLater}>J’ai compris</button>}
        {platform === "prompt" && <button className="secondary-button" type="button" onClick={onLater}>Plus tard</button>}
        <button className="text-button" type="button" onClick={onNever}>Ne plus me le proposer</button>
      </div>
    </div>
  </dialog>, document.body);
}

function ShareIcon() {
  return <svg className="install-app-share" viewBox="0 0 24 24" aria-label="(carré avec une flèche vers le haut)" role="img">
    <path d="M12 3v12M7.5 7.5 12 3l4.5 4.5M8 10H6v11h12V10h-2" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" />
  </svg>;
}
