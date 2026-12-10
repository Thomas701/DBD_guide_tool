import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { chromium, devices } from "playwright";
import { createServer } from "vite";

// A player who associates Behaviour and then loses the association (disabled from the Statistics tab, disabled
// elsewhere, or revoked by Behaviour) must lose access to the site and associate again, without needing a reload.
process.env.VITE_HOSTED_APP = "true";
process.env.VITE_EMAIL_AUTH_ENABLED = "true";
process.env.VITE_SUPABASE_URL = "https://dbd-test.supabase.co";
process.env.VITE_SUPABASE_PUBLISHABLE_KEY = "sb_publishable_test_browser_key";
const carol = { id: "cccccccc-cccc-4ccc-8ccc-cccccccccccc", email: "carol@example.test" };
const notLinked = { connected: false, remote: false, state: "waiting_for_login", message: "Connectez Behaviour pour activer la synchronisation distante.", lastSeenAt: null };
const linked = () => ({ connected: true, remote: true, state: "success", message: "Synchronisé", lastSeenAt: new Date().toISOString() });
let collector = notLinked;
let workspace = null;
/** Replies of the sync-statistics function to an association without the extension, in order; the bodies it received. */
let connectReplies = [];
const connections = [];
const server = await createServer({ server: { host: "127.0.0.1", port: 0, strictPort: false }, logLevel: "error" });
let browser;
function session(user) {
  const now = Math.floor(Date.now() / 1000);
  const payload = { sub: user.id, email: user.email, role: "authenticated", aud: "authenticated", exp: now + 3600, iat: now };
  return { access_token: `${Buffer.from('{"alg":"HS256","typ":"JWT"}').toString("base64url")}.${Buffer.from(JSON.stringify(payload)).toString("base64url")}.test-signature`, token_type: "bearer", expires_in: 3600, expires_at: now + 3600, refresh_token: `refresh-${user.id}`, user: { ...user, aud: "authenticated", role: "authenticated", created_at: new Date().toISOString(), app_metadata: {}, user_metadata: {} } };
}
try {
  await server.listen();
  const origin = `http://127.0.0.1:${server.httpServer.address().port}`;
  browser = await chromium.launch({ headless: true });
  const page = await browser.newPage();
  page.setDefaultTimeout(20_000);
  const errors = [];
  page.on("pageerror", error => errors.push(error.message));
  async function supabase(route) {
    const request = route.request();
    const url = new URL(request.url());
    const body = request.postDataJSON();
    const reply = (data, status = 200) => route.fulfill({ status, headers: { "Content-Type": "application/json", "Access-Control-Allow-Origin": "*", "Access-Control-Allow-Headers": "*" }, body: JSON.stringify(data) });
    if (request.method() === "OPTIONS") return reply({});
    if (url.pathname === "/auth/v1/token") return body?.email === carol.email || body?.refresh_token === `refresh-${carol.id}` ? reply(session(carol)) : reply({ message: "Invalid credentials" }, 400);
    if (url.pathname === "/auth/v1/user") return reply(carol);
    if (url.pathname === "/auth/v1/logout") return reply({});
    if (url.pathname === "/rest/v1/rpc/is_admin" || url.pathname === "/rest/v1/rpc/can_manage_accounts") return reply(false);
    if (url.pathname === "/rest/v1/player_profiles") return reply([{ nickname: "Carol Behaviour" }]);
    if (url.pathname === "/rest/v1/shared_perk_descriptions" || url.pathname === "/rest/v1/shared_perk_names") return reply([]);
    if (url.pathname === "/rest/v1/user_workspaces") return reply(workspace ? [workspace] : []);
    if (url.pathname === "/rest/v1/rpc/save_workspace") {
      workspace = { data: body.workspace_data, revision: (workspace?.revision ?? 0) + 1 };
      return reply(workspace.revision);
    }
    if (url.pathname === "/rest/v1/rpc/touch_account_activity") return reply(null);
    if (url.pathname === "/rest/v1/rpc/statistics_collector_status") return reply(collector);
    if (url.pathname === "/rest/v1/rpc/revoke_statistics_collector") { collector = notLinked; return reply(null); }
    if (url.pathname === "/rest/v1/rpc/create_statistics_collector") return reply("c".repeat(64));
    if (url.pathname === "/functions/v1/sync-statistics") {
      connections.push(body);
      const next = connectReplies.shift() ?? { status: 500, body: { ok: false } };
      if (next.link) collector = linked();
      return reply(next.body, next.status);
    }
    if (url.pathname === "/rest/v1/player_statistics" || url.pathname === "/rest/v1/player_matches") return reply([]);
    if (url.pathname === "/rest/v1/rpc/player_match_accounts") return reply([]);
    throw new Error(`Unexpected mocked endpoint: ${url.pathname}`);
  }
  await page.route("https://dbd-test.supabase.co/**", supabase);

  const gate = page.getByRole("heading", { name: "Synchronisez vos parties Behaviour", exact: true });
  const nav = page.getByRole("navigation", { name: "Navigation principale" });
  const warning = page.locator(".behaviour-gate-warning");
  async function expectLocked(step) {
    await gate.waitFor({ timeout: 8_000 }).catch(() => { throw new Error(`${step} : le site devrait être verrouillé par la synchronisation Behaviour.`); });
    assert.equal(await nav.count(), 0, `${step} : les onglets ne doivent pas être accessibles.`);
  }
  async function expectOpen(step) {
    await nav.waitFor({ timeout: 8_000 }).catch(() => { throw new Error(`${step} : le site devrait être ouvert.`); });
    assert.equal(await gate.count(), 0, `${step} : la porte Behaviour ne doit plus être affichée.`);
  }
  const focus = () => page.evaluate(() => window.dispatchEvent(new Event("focus")));
  async function expectLockedOn(target, heading, step) {
    await heading.waitFor({ timeout: 8_000 }).catch(() => { throw new Error(`${step} : le site devrait être verrouillé.`); });
    assert.equal(await target.getByRole("navigation", { name: "Navigation principale" }).count(), 0, `${step} : les onglets ne doivent pas être accessibles.`);
  }

  // 1. Never associated: the site is locked after signing in.
  await page.goto(`${origin}/`);
  await page.getByLabel("Email", { exact: true }).fill(carol.email);
  await page.getByLabel("Mot de passe", { exact: true }).fill("Test-password-123");
  await page.getByRole("button", { name: "Se connecter", exact: true }).click();
  await page.locator(".account-toolbar").getByText(carol.email, { exact: true }).waitFor();
  await expectLocked("Compte jamais associé");
  assert.equal(await warning.filter({ hasText: "n’est plus valable" }).count(), 0);
  // On a computer the extension comes first, with a way without it when its tab does not open.
  const extensionGuide = page.locator(".behaviour-gate-steps");
  await extensionGuide.waitFor();
  await page.getByRole("button", { name: "Se connecter sans extension", exact: true }).click();
  await page.getByRole("link", { name: "Ouvrir la connexion Behaviour", exact: true }).waitFor();
  assert.equal(await extensionGuide.count(), 0, "Les étapes de l’extension ne concernent pas la connexion sans extension.");
  await page.getByRole("button", { name: "Utiliser plutôt l’extension", exact: true }).click();
  await extensionGuide.waitFor();
  console.log("✓ ordinateur : extension proposée, connexion sans extension en secours");

  // 2. Associates Behaviour: the site opens by itself.
  collector = linked();
  await expectOpen("Association Behaviour confirmée");
  console.log("✓ synchronisation → accès ouvert");

  // 3. Disables the synchronization from the Statistics tab: the site locks again at once, without a reload.
  await nav.getByRole("button", { name: "Statistique", exact: true }).click();
  await page.getByRole("button", { name: "Désactiver la synchronisation", exact: true }).click();
  await expectLocked("Synchronisation désactivée depuis l’onglet Statistique");
  await warning.filter({ hasText: "désactivée" }).waitFor();
  console.log("✓ désynchronisation (onglet Statistique) → accès retiré immédiatement");

  // 4. A reload keeps the site locked.
  await page.reload();
  await page.locator(".account-toolbar").getByText(carol.email, { exact: true }).waitFor();
  await expectLocked("Rechargement après désynchronisation");
  console.log("✓ rechargement → toujours verrouillé");

  // 5. Associating again reopens the site.
  collector = linked();
  await expectOpen("Nouvelle association");
  console.log("✓ resynchronisation → accès rouvert");

  // 6. Disabled from another tab or device: the site locks when the tab gets the focus back.
  collector = notLinked;
  await focus();
  await expectLocked("Synchronisation désactivée ailleurs");
  console.log("✓ désynchronisation depuis un autre onglet → verrouillé au retour sur l’onglet");
  collector = linked();
  await expectOpen("Nouvelle association après désactivation ailleurs");

  // 7. Behaviour revokes the authorization: locked with the reason, until a new association.
  collector = { connected: true, remote: true, state: "waiting_for_login", message: "Behaviour demande une nouvelle connexion.", lastSeenAt: new Date().toISOString() };
  await focus();
  await expectLocked("Autorisation révoquée par Behaviour");
  await warning.filter({ hasText: "Behaviour demande une nouvelle connexion." }).waitFor();
  collector = linked();
  await expectOpen("Nouvelle association après révocation");
  console.log("✓ révocation par Behaviour → verrouillé jusqu’à une nouvelle association");

  // 8. An unreadable status never locks an open site.
  await page.route("https://dbd-test.supabase.co/rest/v1/rpc/statistics_collector_status", route => route.fulfill({ status: 503, headers: { "Content-Type": "application/json", "Access-Control-Allow-Origin": "*", "Access-Control-Allow-Headers": "*" }, body: "{\"message\":\"unavailable\"}" }));
  await focus();
  await page.waitForTimeout(1_000);
  await expectOpen("Statut illisible");
  console.log("✓ serveur indisponible → le site ouvert reste ouvert");

  assert.deepEqual(errors, []);

  // 9. On a phone (no extension possible), the association works without it: a real link opens Behaviour's login in a
  // new tab, the player pastes back the address Behaviour ends on, and the site opens.
  collector = notLinked;
  const phone = await browser.newContext({ ...devices["Pixel 7"], permissions: ["clipboard-read", "clipboard-write"] });
  await phone.route("https://dbd-test.supabase.co/**", supabase);
  // Behaviour itself is never contacted by the test.
  await phone.route("https://account-backend.bhvr.com/**", route => route.fulfill({ status: 200, contentType: "text/html", body: "<title>Behaviour</title><p>Connexion Behaviour</p>" }));
  const mobile = await phone.newPage();
  mobile.setDefaultTimeout(20_000);
  mobile.on("pageerror", error => errors.push(error.message));
  await mobile.goto(`${origin}/`);
  await mobile.getByLabel("Email", { exact: true }).fill(carol.email);
  await mobile.getByLabel("Mot de passe", { exact: true }).fill("Test-password-123");
  await mobile.getByRole("button", { name: "Se connecter", exact: true }).click();
  const mobileGate = mobile.getByRole("heading", { name: "Synchronisez vos parties Behaviour", exact: true });
  await mobileGate.waitFor();
  assert.equal(await mobile.getByText("Installer l’extension", { exact: false }).count(), 0, "Aucune extension ne s’installe sur un téléphone.");
  assert.equal(await mobile.getByText("ce site sur un ordinateur", { exact: false }).count(), 0, "Le téléphone ne doit plus être renvoyé vers un ordinateur.");
  const open = mobile.getByRole("link", { name: "Ouvrir la connexion Behaviour", exact: true });
  const challenge = async () => {
    const href = new URL(await open.getAttribute("href"));
    assert.equal(href.origin + href.pathname, "https://account-backend.bhvr.com/sso/authorize");
    assert.equal(href.searchParams.get("redirect_uri"), "https://stats.deadbydaylight.com/fr");
    return href.searchParams.get("code_challenge");
  };
  const firstChallenge = await challenge();
  assert.equal(await open.getAttribute("target"), "_blank");
  const [behaviourTab] = await Promise.all([phone.waitForEvent("page"), open.tap()]);
  await behaviourTab.waitForLoadState();
  assert.match(behaviourTab.url(), /^https:\/\/account-backend\.bhvr\.com\/sso\/authorize\?/);
  await behaviourTab.close();
  console.log("✓ téléphone : la connexion Behaviour s’ouvre dans un nouvel onglet");

  const address = mobile.getByLabel("Adresse de la page Behaviour", { exact: true });
  const validate = mobile.getByRole("button", { name: "Valider", exact: true });
  const mobileError = mobile.locator(".behaviour-code-login .error");
  await address.fill("https://stats.deadbydaylight.com/fr/statistics");
  await validate.tap();
  await mobileError.filter({ hasText: "ne contient pas de code" }).waitFor();
  assert.equal(connections.length, 0, "Une adresse sans code n’est pas envoyée au serveur.");

  // A refused code (expired or used): explained, and the next login gets a new verifier.
  connectReplies = [{ status: 400, body: { ok: false, error: "Behaviour a refusé ce code de connexion : il a expiré ou a déjà servi.", reason: "login_code" } }];
  await address.fill("https://stats.deadbydaylight.com/fr?code=expired-code");
  await validate.tap();
  await mobileError.filter({ hasText: "a refusé ce code" }).waitFor();
  assert.equal(connections[0].code, "expired-code");
  assert.equal(createHash("sha256").update(connections[0].code_verifier).digest("base64url"), firstChallenge);
  await mobile.waitForFunction(previous => new URL(document.querySelector(".behaviour-code-open")?.href ?? "https://x").searchParams.get("code_challenge") !== previous, firstChallenge);
  const secondChallenge = await challenge();
  assert.notEqual(secondChallenge, firstChallenge);
  await expectLockedOn(mobile, mobileGate, "Code refusé");

  // The address copied on the Behaviour page, pasted with the button: associated, and the site opens without a reload.
  connectReplies = [{ status: 200, body: { ok: true, processed: 1 }, link: true }];
  await mobile.evaluate(() => navigator.clipboard.writeText("https://stats.deadbydaylight.com/fr?code=fresh%2Bcode"));
  await mobile.getByRole("button", { name: "Coller l’adresse copiée", exact: true }).tap();
  await mobile.getByRole("navigation", { name: "Navigation principale" }).waitFor({ timeout: 8_000 });
  assert.equal(await mobileGate.count(), 0);
  assert.deepEqual({ ...connections[1], code_verifier: undefined, timeZone: undefined }, { action: "connect", collector_token: "c".repeat(64), code: "fresh+code", code_verifier: undefined, timeZone: undefined });
  assert.equal(createHash("sha256").update(connections[1].code_verifier).digest("base64url"), secondChallenge);
  console.log("✓ téléphone : adresse Behaviour collée → compte associé, site ouvert sans rechargement");
  await phone.close();

  assert.deepEqual(errors, []);
  console.log("Porte Behaviour vérifiée.");
} finally {
  await browser?.close();
  await server.close();
}
