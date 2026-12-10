import type { SupabaseClient } from "@supabase/supabase-js";

/**
 * Behaviour association without the extension (phones, Firefox, Safari): the site opens Behaviour's own login (OAuth with
 * PKCE, as the official statistics site does), Behaviour returns to its statistics site with a code in the address, the
 * player copies that address back here, and the server exchanges the code with the verifier kept by this browser. The
 * official site leaves such a code unused: it only exchanges the codes of logins it started itself.
 */
const AUTHORIZE_URL = "https://account-backend.bhvr.com/sso/authorize";
/** Must stay equal to BEHAVIOUR_LOGIN_REDIRECT_URI of extension/behaviour-api.mjs, which the server exchanges the code with. */
export const BEHAVIOUR_LOGIN_REDIRECT_URI = "https://stats.deadbydaylight.com/fr";
const STORAGE_KEY = "dbd-behaviour-login";
/** A login kept longer starts again with a new verifier (a code is only valid for a few minutes anyway). */
const LOGIN_LIFETIME_MS = 60 * 60_000;

export interface BehaviourLogin { url: string; verifier: string }
interface SavedLogin { userId: string; verifier: string; createdAt: number }

const base64Url = (bytes: Uint8Array): string => btoa(String.fromCharCode(...bytes)).replaceAll("+", "-").replaceAll("/", "_").replaceAll("=", "");

/**
 * The address of the Behaviour login and its verifier. The verifier is kept in the browser, so a login opened in the same
 * tab (some in-app browsers) or a reload of the page still matches the code the player brings back.
 */
export async function prepareBehaviourLogin(userId: string, storage: Pick<Storage, "getItem" | "setItem"> | null = safeStorage(), now = Date.now()): Promise<BehaviourLogin> {
  let saved = readSaved(storage);
  if (!saved || saved.userId !== userId || !(now - saved.createdAt >= 0 && now - saved.createdAt < LOGIN_LIFETIME_MS)) {
    saved = { userId, verifier: base64Url(crypto.getRandomValues(new Uint8Array(32))), createdAt: now };
    try { storage?.setItem(STORAGE_KEY, JSON.stringify(saved)); } catch { /* Private browsing: the login still works while this page stays open. */ }
  }
  const challenge = base64Url(new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(saved.verifier))));
  const url = new URL(AUTHORIZE_URL);
  url.search = new URLSearchParams({
    client_id: "DBDStats", response_type: "code", redirect_uri: BEHAVIOUR_LOGIN_REDIRECT_URI,
    code_challenge: challenge, code_challenge_method: "S256", action: "login", lang: "fr",
  }).toString();
  return { url: url.href, verifier: saved.verifier };
}

/** Forgets the login once used (associated, or its code refused), so the next one gets a new verifier. */
export function forgetBehaviourLogin(storage: Pick<Storage, "removeItem"> | null = safeStorage()): void {
  try { storage?.removeItem(STORAGE_KEY); } catch { /* Nothing kept. */ }
}

export type BehaviourCodeReading = { code: string } | { error: string };

/** Reads the code from the copied address of the Behaviour page (or from the code alone). */
export function readBehaviourCode(text: string): BehaviourCodeReading {
  const value = text.trim();
  if (!value) return { error: "Collez l’adresse de la page Behaviour." };
  // An address copied without its scheme ("stats.deadbydaylight.com/fr?code=…") is read as one too.
  const address = /^[a-z][a-z0-9+.-]*:\/\//i.test(value) ? value
    : /^[\w.-]+\.[a-z]{2,}[/?#]/i.test(value) || /^[\w.-]*(?:deadbydaylight|bhvr)\.com$/i.test(value) ? `https://${value}` : null;
  if (address) {
    let url: URL;
    try { url = new URL(address); } catch { return { error: "Cette adresse est incomplète. Copiez toute l’adresse de la page Behaviour." }; }
    const code = url.searchParams.get("code");
    if (code && /^[\x21-\x7e]{1,2048}$/.test(code)) return { code };
    if (url.searchParams.has("error")) return { error: "La connexion Behaviour a été annulée. Rouvrez la connexion Behaviour." };
    if (url.hostname === "stats.deadbydaylight.com") {
      return { error: "Cette adresse ne contient pas de code. Si la page Behaviour affiche vos statistiques au lieu de « Une erreur est survenue », déconnectez-vous du site Behaviour puis rouvrez la connexion d’ici." };
    }
    return { error: "Ce n’est pas l’adresse de la page Behaviour. Copiez l’adresse de la page stats.deadbydaylight.com affichée après la connexion." };
  }
  const code = /(?:^|[?&])code=([^&#\s]+)/.exec(value)?.[1];
  if (code) {
    try { return { code: decodeURIComponent(code) }; } catch { return { error: "Cette adresse est incomplète. Copiez toute l’adresse de la page Behaviour." }; }
  }
  return /^[\x21-\x7e]{8,2048}$/.test(value) ? { code: value } : { error: "Ce n’est pas l’adresse de la page Behaviour. Copiez l’adresse de la page stats.deadbydaylight.com affichée après la connexion." };
}

/** Thrown when Behaviour refuses the code: the player must open the login again. */
export class BehaviourCodeRefusedError extends Error {}

/** Associates the signed-in account with the Behaviour account of the code (the server then collects every 5 minutes). */
export async function connectBehaviourWithCode(client: SupabaseClient, code: string, verifier: string): Promise<void> {
  const collector = await client.rpc("create_statistics_collector");
  if (collector.error || typeof collector.data !== "string") throw new Error("Association impossible pour le moment. Réessayez dans quelques instants.");
  const { data, error } = await client.functions.invoke("sync-statistics", {
    body: { action: "connect", collector_token: collector.data, code, code_verifier: verifier, timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone },
  });
  if (!error && data?.ok) return;
  const context: unknown = error && "context" in error ? error.context : null;
  const reply: unknown = context instanceof Response ? await context.json().catch(() => null) : data;
  const { error: message, reason } = reply && typeof reply === "object" ? reply as Record<string, unknown> : {};
  const text = typeof message === "string" && message ? message : null;
  if (reason === "login_code") throw new BehaviourCodeRefusedError(text ?? "Behaviour a refusé ce code de connexion. Rouvrez la connexion Behaviour.");
  throw new Error(text ?? "Synchronisation distante indisponible. Réessayez dans quelques instants.");
}

function readSaved(storage: Pick<Storage, "getItem"> | null): SavedLogin | null {
  try {
    const value: unknown = JSON.parse(storage?.getItem(STORAGE_KEY) ?? "null");
    if (!value || typeof value !== "object") return null;
    const { userId, verifier, createdAt } = value as Record<string, unknown>;
    return typeof userId === "string" && typeof verifier === "string" && /^[A-Za-z0-9_-]{43}$/.test(verifier) && typeof createdAt === "number"
      ? { userId, verifier, createdAt } : null;
  } catch { return null; }
}

function safeStorage(): Storage | null {
  try { return globalThis.localStorage ?? null; } catch { return null; }
}
