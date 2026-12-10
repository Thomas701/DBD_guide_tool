export type AppStorage = Pick<Storage, "getItem" | "setItem" | "removeItem">;
export type WorkspaceData = Record<string, string>;

export const WORKSPACE_KEYS = [
  "dbd-build-tool.builds",
  "dbd-build-tool.current-session",
  "dbd-build-tool.perk-description-overrides",
  "dbd-build-tool.perk-category-overrides",
  "dbd-build-tool.tier-overrides",
  "dbd-build-tool.assistant-conversations",
  "dbd-build-tool.assistant-build-keys",
  "dbd-build-tool.assistant-session",
  "dbd-build-tool.assistant-provider",
] as const;

export function readWorkspaceData(value: unknown): WorkspaceData {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("Sauvegarde du compte invalide.");
  const entries = Object.entries(value);
  if (!entries.every(([key, item]) => WORKSPACE_KEYS.includes(key as typeof WORKSPACE_KEYS[number]) && typeof item === "string")) {
    throw new Error("La sauvegarde contient des données non reconnues ; elle est conservée sans modification.");
  }
  return Object.fromEntries(entries) as WorkspaceData;
}

export function createAccountStorage(backing: AppStorage, userId: string, onChange: () => void) {
  const prefix = `dbd-build-tool.account.${userId}.`;
  const dirtyKey = `${prefix}pending`;
  const revisionKey = `${prefix}revision`;
  // The version this device last shared with the account: tells its own changes apart from another device's.
  const baseKey = `${prefix}base`;
  function remember(revision: number, data: WorkspaceData): void {
    try { backing.setItem(baseKey, JSON.stringify({ revision, data })); }
    catch { backing.removeItem(baseKey); } // Storage full: changes made on two devices are no longer merged.
  }
  function changed(key: string): void {
    if (!WORKSPACE_KEYS.includes(key as typeof WORKSPACE_KEYS[number])) return;
    backing.setItem(dirtyKey, "true");
    onChange();
  }
  const storage: AppStorage = {
    getItem: (key) => backing.getItem(`${prefix}${key}`),
    setItem(key, value) {
      if (storage.getItem(key) === value) return;
      backing.setItem(`${prefix}${key}`, value);
      changed(key);
    },
    removeItem(key) {
      if (storage.getItem(key) === null) return;
      backing.removeItem(`${prefix}${key}`);
      changed(key);
    },
  };
  const revision = () => Number(backing.getItem(revisionKey) ?? 0);
  return {
    storage,
    prefix,
    pending: () => backing.getItem(dirtyKey) === "true",
    revision,
    /** The account's data at `revision()`, as this device last saved or loaded it; null when unknown. */
    base(): WorkspaceData | null {
      if (revision() === 0) return {};
      try {
        const saved = JSON.parse(backing.getItem(baseKey) ?? "null") as { revision?: unknown; data?: unknown } | null;
        return saved?.revision === revision() ? readWorkspaceData(saved.data) : null;
      } catch { return null; }
    },
    snapshot: (): WorkspaceData => Object.fromEntries(WORKSPACE_KEYS.flatMap((key) => {
      const value = storage.getItem(key);
      return value === null ? [] : [[key, value]];
    })),
    replace(data: WorkspaceData, revision: number) {
      const validated = readWorkspaceData(data);
      for (const key of WORKSPACE_KEYS) {
        if (validated[key] === undefined) backing.removeItem(`${prefix}${key}`);
        else backing.setItem(`${prefix}${key}`, validated[key]!);
      }
      backing.setItem(revisionKey, String(revision));
      remember(revision, validated);
      backing.removeItem(dirtyKey);
    },
    saved(revision: number, snapshot: WorkspaceData) {
      backing.setItem(revisionKey, String(revision));
      remember(revision, snapshot);
      if (JSON.stringify(this.snapshot()) === JSON.stringify(snapshot)) backing.removeItem(dirtyKey);
    },
    /**
     * Another device saved `remote` (at `revision`): this device now holds `merged`, its changes applied on top.
     * Returns the keys whose value changed here, for the open page to refresh them.
     */
    rebase(merged: WorkspaceData, remote: WorkspaceData, revision: number): string[] {
      const validated = readWorkspaceData(merged);
      // Without changes of its own, a device does not save again what differs only by its page state: two open
      // devices would otherwise save over each other at every refresh.
      const hadChanges = backing.getItem(dirtyKey) === "true";
      const changed = WORKSPACE_KEYS.filter(key => storage.getItem(key) !== (validated[key] ?? null));
      for (const key of changed) {
        if (validated[key] === undefined) backing.removeItem(`${prefix}${key}`);
        else backing.setItem(`${prefix}${key}`, validated[key]!);
      }
      backing.setItem(revisionKey, String(revision));
      remember(revision, readWorkspaceData(remote));
      if (hadChanges && WORKSPACE_KEYS.some(key => (validated[key] ?? null) !== (remote[key] ?? null))) backing.setItem(dirtyKey, "true");
      else backing.removeItem(dirtyKey);
      return changed;
    },
  };
}

export type AccountStorage = ReturnType<typeof createAccountStorage>;
let currentStorage: AppStorage | null = null;
export function setAccountStorage(storage: AppStorage | null): void { currentStorage = storage; }

export const appStorage: AppStorage = {
  getItem: (key) => (currentStorage ?? window.localStorage).getItem(key),
  setItem: (key, value) => (currentStorage ?? window.localStorage).setItem(key, value),
  removeItem: (key) => (currentStorage ?? window.localStorage).removeItem(key),
};
