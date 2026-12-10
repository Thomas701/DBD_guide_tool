import type { SupabaseClient } from "@supabase/supabase-js";
import { readWorkspaceData, type AccountStorage, type WorkspaceData } from "./account-storage.js";
import { mergeWorkspace } from "./workspace-merge.js";

export class WorkspaceConflictError extends Error {
  constructor() { super("Un même élément (build, description, catégorie ou tier) a été modifié différemment sur un autre appareil. Exportez vos changements locaux, puis rechargez les données en ligne."); }
}

export interface WorkspaceRemote {
  read(): Promise<{ data: WorkspaceData; revision: number }>;
  save(data: WorkspaceData, revision: number): Promise<number>;
}

export function workspaceRemote(client: SupabaseClient, userId: string): WorkspaceRemote {
  return {
    async read() {
      const { data, error } = await client.from("user_workspaces").select("data,revision").eq("user_id", userId).maybeSingle();
      if (error) throw new Error(`Lecture du compte impossible : ${error.message}`);
      return data ? { data: readWorkspaceData(data.data), revision: Number(data.revision) } : { data: {}, revision: 0 };
    },
    async save(data, revision) {
      const result = await client.rpc("save_workspace", { workspace_data: data, expected_revision: revision });
      // PT409 (HTTP 409) since 202611270001; 40001 before it. The message is the server's, whatever its code.
      if (result.error?.code === "PT409" || result.error?.code === "40001" || result.error?.message === "Workspace changed on another device") throw new WorkspaceConflictError();
      if (result.error && /timeout|timed out/i.test(result.error.message)) throw new Error("Sauvegarde impossible : le serveur a mis trop de temps à répondre. Vos changements restent sur cet appareil ; une nouvelle tentative sera effectuée automatiquement.");
      if (result.error) throw new Error(`Sauvegarde impossible : ${result.error.message}`);
      if (!Number.isSafeInteger(result.data) || result.data < 1) throw new Error("Version de sauvegarde invalide.");
      return result.data as number;
    },
  };
}

export class CloudWorkspace {
  private flushing: Promise<void> | null = null;
  private conflict: WorkspaceConflictError | null = null;
  /** `onChange` receives the keys another device changed here, for the open page to refresh them. */
  constructor(readonly local: AccountStorage, private readonly remote: WorkspaceRemote, private readonly onChange: (keys: string[]) => void = () => {}) {}

  async load(discardLocal = false): Promise<void> {
    const saved = await this.remote.read();
    if (!discardLocal && this.local.pending()) {
      if (saved.revision !== this.local.revision()) {
        if (saved.revision === this.local.revision() + 1 && sameData(saved.data, this.local.snapshot())) this.local.saved(saved.revision, saved.data);
        else this.merge(saved);
      }
      this.conflict = null;
      return;
    }
    this.local.replace(saved.data, saved.revision);
    this.conflict = null;
  }

  async flush(): Promise<void> {
    if (this.conflict) throw this.conflict;
    if (this.flushing) return this.flushing;
    this.flushing = this.savePending().finally(() => { this.flushing = null; });
    return this.flushing;
  }

  /**
   * Nothing waiting to be saved here: brings in what another device saved meanwhile. Never holds up a save: its reading
   * is dropped when a save started or ended meanwhile (here or in another tab of this browser).
   */
  async refresh(): Promise<void> {
    if (this.conflict || this.flushing || this.local.pending()) return;
    const revision = this.local.revision();
    const saved = await this.remote.read();
    if (this.conflict || this.flushing || this.local.revision() !== revision || saved.revision === revision) return;
    this.merge(saved);
  }

  /**
   * Another device saved `saved`: this device keeps its own changes on top of it, unless both changed the same item.
   * Synchronous from the snapshot to the writes, so that no change made on this page in between can be lost.
   */
  private merge(saved: { data: WorkspaceData; revision: number }): void {
    // Nothing waiting here: this device still holds the version it last shared, whatever it remembers of it.
    const snapshot = this.local.snapshot();
    const merged = mergeWorkspace(this.local.pending() ? this.local.base() : snapshot, snapshot, saved.data);
    if (!merged) {
      this.conflict = new WorkspaceConflictError();
      throw this.conflict;
    }
    const changed = this.local.rebase(merged, saved.data, saved.revision);
    if (changed.length > 0) this.onChange(changed);
  }

  private async savePending(): Promise<void> {
    if (this.conflict) throw this.conflict;
    let merges = 0;
    while (this.local.pending()) {
      const snapshot = this.local.snapshot();
      const expected = this.local.revision();
      let revision: number;
      try { revision = await this.remote.save(snapshot, expected); }
      catch (cause) {
        if (cause instanceof WorkspaceConflictError) {
          // Saved meanwhile on another device: merge with its version, then save the result over it.
          if (++merges > 3) throw new Error("Sauvegarde impossible : ce compte est modifié en continu sur un autre appareil. Vos changements restent sur cet appareil ; une nouvelle tentative sera effectuée automatiquement.");
          this.merge(await this.remote.read());
          continue;
        }
        // A timeout can hide a committed save; acknowledge only this exact snapshot and revision.
        const saved = await this.remote.read().catch(() => null);
        if (!saved || saved.revision !== expected + 1 || !sameData(saved.data, snapshot)) throw cause;
        revision = saved.revision;
      }
      this.local.saved(revision, snapshot);
    }
  }
}

function sameData(left: WorkspaceData, right: WorkspaceData): boolean {
  return Object.keys(left).length === Object.keys(right).length && Object.entries(right).every(([key, value]) => left[key] === value);
}
