import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import test from "node:test";
import { createClient } from "@supabase/supabase-js";
import { BEHAVIOUR_LOGIN_REDIRECT_URI, BehaviourCodeRefusedError, connectBehaviourWithCode, forgetBehaviourLogin, prepareBehaviourLogin, readBehaviourCode } from "../src/services/behaviour-login.js";

// The server module (plain JavaScript) is read from the sources: this test runs compiled, from dist/tests.
const server = await import(new URL("../../extension/behaviour-api.mjs", import.meta.url).href) as { BEHAVIOUR_LOGIN_REDIRECT_URI: string };

const userId = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
function memoryStorage() {
  const values = new Map<string, string>();
  return { getItem: (key: string) => values.get(key) ?? null, setItem: (key: string, value: string) => { values.set(key, value); }, removeItem: (key: string) => { values.delete(key); } };
}

test("le site ouvre la connexion officielle de Behaviour avec un défi PKCE vérifiable par le serveur", async () => {
  assert.equal(BEHAVIOUR_LOGIN_REDIRECT_URI, server.BEHAVIOUR_LOGIN_REDIRECT_URI, "Behaviour only accepts the code with the address it was asked for");
  const storage = memoryStorage();
  const login = await prepareBehaviourLogin(userId, storage, 1_000);
  const url = new URL(login.url);
  assert.equal(url.origin + url.pathname, "https://account-backend.bhvr.com/sso/authorize");
  assert.equal(url.searchParams.get("client_id"), "DBDStats");
  assert.equal(url.searchParams.get("response_type"), "code");
  assert.equal(url.searchParams.get("redirect_uri"), "https://stats.deadbydaylight.com/fr");
  assert.equal(url.searchParams.get("code_challenge_method"), "S256");
  assert.match(login.verifier, /^[A-Za-z0-9_-]{43}$/);
  assert.equal(url.searchParams.get("code_challenge"), createHash("sha256").update(login.verifier).digest("base64url"));

  // A reload, or a login opened in the same tab, keeps the verifier matching the code brought back.
  assert.equal((await prepareBehaviourLogin(userId, storage, 60_000)).verifier, login.verifier);
  // Another account, an old login or a used one gets a new verifier.
  assert.notEqual((await prepareBehaviourLogin("bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb", storage, 61_000)).verifier, login.verifier);
  const renewed = await prepareBehaviourLogin(userId, storage, 62_000);
  assert.notEqual((await prepareBehaviourLogin(userId, storage, 62_000 + 2 * 3600_000)).verifier, renewed.verifier);
  const current = await prepareBehaviourLogin(userId, storage, 63_000);
  forgetBehaviourLogin(storage);
  assert.notEqual((await prepareBehaviourLogin(userId, storage, 63_000)).verifier, current.verifier);
  // Without storage (private browsing), the login still works for the open page.
  assert.match((await prepareBehaviourLogin(userId, null)).verifier, /^[A-Za-z0-9_-]{43}$/);
});

test("le code est lu dans l’adresse copiée sur un téléphone, sous toutes ses formes", () => {
  assert.deepEqual(readBehaviourCode("https://stats.deadbydaylight.com/fr?code=abc-123_XYZ"), { code: "abc-123_XYZ" });
  assert.deepEqual(readBehaviourCode("  https://stats.deadbydaylight.com/?code=abc%2B123&state=1 \n"), { code: "abc+123" });
  assert.deepEqual(readBehaviourCode("stats.deadbydaylight.com/fr?code=abc123"), { code: "abc123" });
  assert.deepEqual(readBehaviourCode("Dead by Daylight | Statistiques https://stats.deadbydaylight.com/fr?code=abc123"), { code: "abc123" });
  assert.deepEqual(readBehaviourCode("a1b2c3d4-e5f6-4a7b-8c9d-0e1f2a3b4c5d"), { code: "a1b2c3d4-e5f6-4a7b-8c9d-0e1f2a3b4c5d" });
  const missing = readBehaviourCode("https://stats.deadbydaylight.com/fr/statistics");
  assert.ok("error" in missing && /déconnectez-vous du site Behaviour/.test(missing.error));
  const cancelled = readBehaviourCode("https://stats.deadbydaylight.com/fr?error=access_denied");
  assert.ok("error" in cancelled && /annulée/.test(cancelled.error));
  for (const wrong of ["", "   ", "https://thomas701.github.io/DBD_guide_tool/", "stats.deadbydaylight.com", "bonjour", "copier coller"]) {
    assert.ok("error" in readBehaviourCode(wrong), wrong);
  }
});

test("l’association transmet le code au serveur et signale un code refusé", async () => {
  const requests: { path: string; body: Record<string, unknown> }[] = [];
  let reply: { status: number; body: unknown } = { status: 200, body: { ok: true, processed: 1 } };
  const client = createClient("https://dbd-test.supabase.co", "sb_publishable_test_browser_key", {
    auth: { persistSession: false, autoRefreshToken: false },
    global: { fetch: async (input, init) => {
      const path = new URL(String(input instanceof Request ? input.url : input)).pathname;
      requests.push({ path, body: JSON.parse(String(init?.body ?? "{}")) });
      if (path === "/rest/v1/rpc/create_statistics_collector") return Response.json("c".repeat(64));
      return Response.json(reply.body, { status: reply.status });
    } },
  });
  await connectBehaviourWithCode(client, "behaviour-code", "v".repeat(43));
  assert.deepEqual(requests.map(request => request.path), ["/rest/v1/rpc/create_statistics_collector", "/functions/v1/sync-statistics"]);
  assert.deepEqual({ ...requests[1]!.body, timeZone: undefined }, { action: "connect", collector_token: "c".repeat(64), code: "behaviour-code", code_verifier: "v".repeat(43), timeZone: undefined });
  assert.equal(typeof requests[1]!.body.timeZone, "string");

  reply = { status: 400, body: { ok: false, error: "Behaviour a refusé ce code de connexion.", reason: "login_code" } };
  await assert.rejects(connectBehaviourWithCode(client, "used", "v".repeat(43)), (error: unknown) => error instanceof BehaviourCodeRefusedError && error.message === "Behaviour a refusé ce code de connexion.");
  reply = { status: 503, body: { ok: false, error: "Synchronisation distante indisponible. Réessayez dans quelques instants." } };
  await assert.rejects(connectBehaviourWithCode(client, "code", "v".repeat(43)), (error: unknown) => !(error instanceof BehaviourCodeRefusedError) && error instanceof Error && /indisponible/.test(error.message));
});
