import assert from "node:assert/strict";
import test from "node:test";
import type { SupabaseClient } from "@supabase/supabase-js";
import { createAccountStorage, readWorkspaceData, type AppStorage, type WorkspaceData } from "../src/services/account-storage.js";
import { CloudWorkspace, WorkspaceConflictError, workspaceRemote, type WorkspaceRemote } from "../src/services/cloud-workspace.js";
import { mergeDescriptions } from "../src/services/shared-perks.js";
import { mergeWorkspace } from "../src/services/workspace-merge.js";

function memory(): AppStorage {
  const data = new Map<string, string>();
  return { getItem: key => data.get(key) ?? null, setItem: (key, value) => { data.set(key, value); }, removeItem: key => { data.delete(key); } };
}
const key = "dbd-build-tool.builds";

test("les conflits HTTP 409 et les anciens codes sont reconnus sans perte locale", async () => {
  for (const code of ["PT409", "40001"]) {
    const client = { rpc: async () => ({ data: null, error: { code, message: "Workspace changed on another device" } }) } as unknown as SupabaseClient;
    await assert.rejects(workspaceRemote(client, "alice").save({ [key]: "mon build" }, 1), WorkspaceConflictError);
  }
});

test("un conflit arrête les sauvegardes automatiques jusqu'au rechargement explicite", async () => {
  const local = createAccountStorage(memory(), "alice", () => {});
  local.replace({ [key]: "version 1" }, 1);
  local.storage.setItem(key, "modification locale");
  let saves = 0;
  const sync = new CloudWorkspace(local, {
    read: async () => ({ data: { [key]: "autre appareil" }, revision: 2 }),
    save: async (_data, revision) => {
      saves++;
      if (revision === 1) throw new WorkspaceConflictError();
      return revision + 1;
    },
  });
  await assert.rejects(sync.flush(), WorkspaceConflictError);
  await assert.rejects(sync.flush(), WorkspaceConflictError);
  local.storage.setItem(key, "nouvelle modification locale");
  await assert.rejects(sync.flush(), WorkspaceConflictError);
  assert.equal(saves, 1);
  assert.equal(local.pending(), true);
  assert.equal(local.storage.getItem(key), "nouvelle modification locale");
  await sync.load(true);
  assert.equal(local.storage.getItem(key), "autre appareil");
  local.storage.setItem(key, "modification après rechargement");
  await sync.flush();
  assert.equal(saves, 2);
  assert.equal(local.revision(), 3);
  assert.equal(local.pending(), false);
});

const session = "dbd-build-tool.current-session";
const tiers = "dbd-build-tool.tier-overrides";
const build = (id: string, name: string) => ({ id, name, killerId: "trapper", side: "killer", perkIds: [] });
const builds = (...list: ReturnType<typeof build>[]) => JSON.stringify(list);

test("deux appareils qui modifient des éléments différents sont fusionnés sans conflit", async () => {
  const local = createAccountStorage(memory(), "alice", () => {});
  local.replace({ [key]: builds(build("a", "Commun")), [session]: '{"activeView":"build"}' }, 1);
  // PC : nouveau build et navigation ; téléphone (révision 2) : autre build et autre onglet.
  local.storage.setItem(key, builds(build("a", "Commun"), build("pc", "Build PC")));
  local.storage.setItem(session, '{"activeView":"perks"}');
  let remote = { data: { [key]: builds(build("a", "Commun"), build("phone", "Build téléphone")), [session]: '{"activeView":"maps"}' } as WorkspaceData, revision: 2 };
  const changes: string[][] = [];
  const sync = new CloudWorkspace(local, {
    read: async () => remote,
    save: async (data, revision) => {
      if (revision !== remote.revision) throw new WorkspaceConflictError();
      remote = { data, revision: revision + 1 };
      return remote.revision;
    },
  }, keys => changes.push(keys));
  await sync.flush();
  assert.deepEqual(JSON.parse(remote.data[key]!).map((entry: { id: string }) => entry.id), ["a", "pc", "phone"]);
  assert.equal(remote.data[session], '{"activeView":"perks"}', "chaque appareil garde son onglet");
  assert.equal(remote.revision, 3);
  assert.equal(local.pending(), false);
  assert.equal(local.storage.getItem(key), remote.data[key]);
  assert.deepEqual(changes, [[key]], "la page ouverte rafraîchit les builds du téléphone");
});

test("un build modifié différemment sur deux appareils reste un conflit", async () => {
  const local = createAccountStorage(memory(), "alice", () => {});
  local.replace({ [key]: builds(build("a", "Commun"), build("b", "Autre")) }, 1);
  local.storage.setItem(key, builds(build("a", "Renommé sur PC"), build("b", "Autre")));
  let saves = 0;
  const sync = new CloudWorkspace(local, {
    read: async () => ({ data: { [key]: builds(build("a", "Renommé sur téléphone"), build("b", "Autre")) }, revision: 2 }),
    save: async () => { saves++; throw new WorkspaceConflictError(); },
  });
  await assert.rejects(sync.flush(), WorkspaceConflictError);
  await assert.rejects(sync.flush(), WorkspaceConflictError);
  assert.equal(saves, 1);
  assert.match(local.storage.getItem(key)!, /Renommé sur PC/);
});

test("la fusion respecte suppressions, tiers et descriptions élément par élément", () => {
  const base = { [key]: builds(build("a", "A"), build("b", "B")), [tiers]: '{"killers":{"trapper":"S"},"perks":{}}' };
  const local = { [key]: builds(build("b", "B")), [tiers]: '{"killers":{"trapper":"S","nurse":"A"},"perks":{}}' };
  const remote = { [key]: builds(build("a", "A"), build("b", "B"), build("c", "C")), [tiers]: '{"killers":{"trapper":"S"},"perks":{"bbq":"B"}}' };
  const merged = mergeWorkspace(base, local, remote)!;
  assert.deepEqual(JSON.parse(merged[key]!).map((entry: { id: string }) => entry.id), ["b", "c"], "supprimé ici, ajouté ailleurs");
  assert.deepEqual(JSON.parse(merged[tiers]!), { killers: { trapper: "S", nurse: "A" }, perks: { bbq: "B" } });
  // Modifié sur un appareil, supprimé sur l'autre : le joueur choisit.
  assert.equal(mergeWorkspace(base, { [key]: builds(build("a", "A modifié"), build("b", "B")) }, { [key]: builds(build("b", "B")) }), null);
  // Version commune inconnue (données d'avant la fusion) : seules la session et les valeurs identiques se fusionnent.
  assert.deepEqual(mergeWorkspace(null, { [key]: "x", [session]: "pc" }, { [key]: "x", [session]: "téléphone" }), { [key]: "x", [session]: "pc" });
  assert.equal(mergeWorkspace(null, { [key]: "x" }, { [key]: "y" }), null);
});

test("un appareil sans changement reçoit ceux de l'autre sans les renvoyer", async () => {
  const local = createAccountStorage(memory(), "alice", () => {});
  local.replace({ [key]: builds(build("a", "A")), [session]: '{"activeView":"build"}' }, 4);
  local.storage.setItem(session, '{"activeView":"statistics"}');
  let saves = 0;
  const remote = { data: { [key]: builds(build("a", "A"), build("phone", "Téléphone")), [session]: '{"activeView":"maps"}' }, revision: 6 };
  const changes: string[][] = [];
  const sync = new CloudWorkspace(local, { read: async () => remote, save: async (_data, revision) => { saves++; return revision + 1; } }, keys => changes.push(keys));
  await sync.flush();
  assert.equal(saves, 1);
  await sync.refresh();
  assert.equal(local.revision(), 6);
  assert.equal(local.storage.getItem(key), remote.data[key]);
  assert.equal(local.storage.getItem(session), '{"activeView":"statistics"}', "l'onglet ouvert ne change pas");
  assert.equal(local.pending(), false, "pas de sauvegarde en retour : deux appareils ouverts ne s'écrasent pas en boucle");
  assert.deepEqual(changes, [[key]]);
  await sync.refresh();
  assert.equal(saves, 1);
});

test("une sauvegarde d'avant la fusion dont seule la session diffère se recharge sans conflit", async () => {
  const backing = memory();
  const local = createAccountStorage(backing, "alice", () => {});
  local.replace({ [key]: "mes builds", [session]: "pc" }, 1);
  backing.removeItem("dbd-build-tool.account.alice.base");
  local.storage.setItem(session, "pc, autre onglet");
  const sync = new CloudWorkspace(local, { read: async () => ({ data: { [key]: "mes builds", [session]: "téléphone" }, revision: 3 }), save: async (_data, revision) => revision + 1 });
  await sync.load();
  assert.equal(local.revision(), 3);
  assert.equal(local.storage.getItem(session), "pc, autre onglet");
  await sync.flush();
  assert.equal(local.revision(), 4);
  assert.equal(local.pending(), false);
});

test("les descriptions communes remplacent les anciennes versions privées, y compris après réinitialisation", () => {
  assert.deepEqual(mergeDescriptions({ agitation: "ancien", bond: "ancien", hope: "local" }, { agitation: "commun", bond: null }), { agitation: "commun", hope: "local" });
});

test("un timeout Supabase explique la conservation locale et la reprise automatique", async () => {
  const client = { rpc: async () => ({ data: null, error: { message: "upstream request timeout" } }) } as unknown as SupabaseClient;
  await assert.rejects(workspaceRemote(client, "alice").save({ [key]: "mon build" }, 0), /Vos changements restent sur cet appareil.*automatiquement/);
});

test("les comptes et le mode local ne partagent pas leurs données", () => {
  const backing = memory();
  backing.setItem(key, "ancien mode local");
  const alice = createAccountStorage(backing, "alice", () => {});
  const bob = createAccountStorage(backing, "bob", () => {});
  alice.storage.setItem(key, "build Alice");
  assert.equal(bob.storage.getItem(key), null);
  assert.equal(backing.getItem(key), "ancien mode local");
  assert.deepEqual(alice.snapshot(), { [key]: "build Alice" });
  assert.throws(() => readWorkspaceData({ "supabase.auth.token": "secret" }));
});

test("un chargement distant en conflit conserve les changements locaux", async () => {
  const local = createAccountStorage(memory(), "alice", () => {});
  local.replace({ [key]: "version 1" }, 1);
  local.storage.setItem(key, "modification hors ligne");
  let saves = 0;
  const sync = new CloudWorkspace(local, { read: async () => ({ data: { [key]: "autre appareil" }, revision: 2 }), save: async () => { saves++; return 3; } });
  await assert.rejects(sync.load(), WorkspaceConflictError);
  await assert.rejects(sync.flush(), WorkspaceConflictError);
  assert.equal(saves, 0);
  assert.equal(local.storage.getItem(key), "modification hors ligne");
  assert.equal(local.pending(), true);
});

test("une sauvegarde en échec reste en attente puis peut être reprise", async () => {
  const local = createAccountStorage(memory(), "alice", () => {});
  local.storage.setItem(key, "mon build");
  let fail = true;
  const remote: WorkspaceRemote = { read: async () => ({ data: {}, revision: 0 }), save: async (_data, revision) => {
    assert.equal(revision, 0);
    if (fail) throw new Error("hors ligne");
    return 1;
  } };
  const sync = new CloudWorkspace(local, remote);
  await assert.rejects(sync.flush(), /hors ligne/);
  assert.equal(local.pending(), true);
  fail = false;
  await sync.flush();
  assert.equal(local.pending(), false);
  assert.equal(local.revision(), 1);
});

test("les modifications pendant une sauvegarde sont envoyées avec la nouvelle version", async () => {
  const local = createAccountStorage(memory(), "alice", () => {});
  const saves: { data: WorkspaceData; revision: number }[] = [];
  const remote: WorkspaceRemote = { read: async () => ({ data: {}, revision: 0 }), save: async (data, revision) => {
    saves.push({ data, revision });
    if (saves.length === 1) local.storage.setItem(key, "deuxième build");
    return revision + 1;
  } };
  local.storage.setItem(key, "premier build");
  await new CloudWorkspace(local, remote).flush();
  assert.deepEqual(saves, [{ data: { [key]: "premier build" }, revision: 0 }, { data: { [key]: "deuxième build" }, revision: 1 }]);
  assert.equal(local.pending(), false);
});

test("une réponse perdue après validation distante ne crée pas de faux conflit", async () => {
  const local = createAccountStorage(memory(), "alice", () => {});
  local.storage.setItem(key, "mon build");
  let saved = { data: {} as WorkspaceData, revision: 0 };
  const remote: WorkspaceRemote = {
    read: async () => saved,
    save: async (data, revision) => { saved = { data, revision: revision + 1 }; throw new Error("upstream request timeout"); },
  };
  await new CloudWorkspace(local, remote).flush();
  assert.equal(local.pending(), false);
  assert.equal(local.revision(), 1);
});

test("un timeout avec une sauvegarde distante différente conserve les changements locaux", async () => {
  const local = createAccountStorage(memory(), "alice", () => {});
  local.storage.setItem(key, "mon build");
  const remote: WorkspaceRemote = {
    read: async () => ({ data: { [key]: "autre appareil" }, revision: 1 }),
    save: async () => { throw new Error("upstream request timeout"); },
  };
  await assert.rejects(new CloudWorkspace(local, remote).flush(), /timeout/);
  assert.equal(local.pending(), true);
  assert.equal(local.storage.getItem(key), "mon build");
});

test("un rechargement reconnaît une sauvegarde validée dont la réponse a été perdue", async () => {
  const local = createAccountStorage(memory(), "alice", () => {});
  local.storage.setItem(key, "mon build");
  await new CloudWorkspace(local, {
    read: async () => ({ data: { [key]: "mon build" }, revision: 1 }),
    save: async () => { throw new Error("No duplicate save expected"); },
  }).load();
  assert.equal(local.pending(), false);
  assert.equal(local.revision(), 1);
  assert.equal(local.storage.getItem(key), "mon build");
});
