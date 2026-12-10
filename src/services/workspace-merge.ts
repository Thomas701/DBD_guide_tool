import type { WorkspaceData } from "./account-storage.js";

/**
 * State of the open page, specific to each device: tab shown, scroll positions, panel sizes, build being edited.
 * Another device never replaces it while a page is open; the account still restores the last one when a page opens.
 */
const DEVICE_KEYS: ReadonlySet<string> = new Set(["dbd-build-tool.current-session", "dbd-build-tool.assistant-session"]);

const CONFLICT = Symbol("conflict");
type Json = null | boolean | number | string | Json[] | { [key: string]: Json };
type Identified = { id: string } & Record<string, Json>;

/**
 * Three-way merge of a workspace that another device saved meanwhile (`remote`) with the changes made on this device
 * (`local`) since the last version both shared (`base`, null when unknown). Builds and conversations are merged one by
 * one, descriptions, categories and tiers perk by perk. Returns null when the same item was changed differently on
 * both devices (or changed on one and deleted on the other): only the player can choose.
 */
export function mergeWorkspace(base: WorkspaceData | null, local: WorkspaceData, remote: WorkspaceData): WorkspaceData | null {
  const entries: [string, string][] = [];
  for (const key of new Set([...Object.keys(local), ...Object.keys(remote)])) {
    const value = DEVICE_KEYS.has(key) ? deviceValue(base, key, local[key], remote[key]) : mergeText(base === null ? CONFLICT : base[key], local[key], remote[key]);
    if (value === CONFLICT) return null;
    if (value !== undefined) entries.push([key, value]);
  }
  return Object.fromEntries(entries);
}

function deviceValue(base: WorkspaceData | null, key: string, local: string | undefined, remote: string | undefined): string | undefined {
  if (local !== undefined) return local;
  // Removed here since the shared version: it stays removed. Never set here: the other device's state is a start.
  return base !== null && base[key] !== undefined ? undefined : remote;
}

/** `base` is CONFLICT when the shared version is unknown: only identical values can then be merged. */
function mergeText(base: string | undefined | typeof CONFLICT, local: string | undefined, remote: string | undefined): string | undefined | typeof CONFLICT {
  if (local === remote) return local;
  if (base === CONFLICT) return CONFLICT;
  if (local === base) return remote;
  if (remote === base) return local;
  if (local === undefined || remote === undefined) return CONFLICT;
  const shared = parse(base);
  const mine = parse(local);
  const theirs = parse(remote);
  if (shared === CONFLICT || mine === CONFLICT || theirs === CONFLICT || mine === undefined || theirs === undefined) return CONFLICT;
  const merged = mergeJson(shared, mine, theirs);
  return merged === CONFLICT ? CONFLICT : JSON.stringify(merged);
}

function parse(text: string | undefined): Json | undefined | typeof CONFLICT {
  if (text === undefined) return undefined;
  try { return JSON.parse(text) as Json; } catch { return CONFLICT; }
}

function same(left: Json | undefined, right: Json | undefined): boolean {
  return left === right || (left !== undefined && right !== undefined && JSON.stringify(left) === JSON.stringify(right));
}

function merge3(base: Json | undefined, local: Json | undefined, remote: Json | undefined): Json | undefined | typeof CONFLICT {
  if (same(local, remote)) return local;
  if (same(local, base)) return remote;
  if (same(remote, base)) return local;
  if (local === undefined || remote === undefined) return CONFLICT;
  return mergeJson(base, local, remote);
}

/** Both sides changed this value: merge inside it when it is a record or a list of items with an id. */
function mergeJson(base: Json | undefined, local: Json, remote: Json): Json | typeof CONFLICT {
  if (isRecord(local) && isRecord(remote) && (base === undefined || isRecord(base))) return mergeRecords(base ?? {}, local, remote);
  if (isIdentifiedList(local) && isIdentifiedList(remote) && (base === undefined || isIdentifiedList(base))) return mergeLists(base ?? [], local, remote);
  return CONFLICT;
}

function mergeRecords(base: Record<string, Json>, local: Record<string, Json>, remote: Record<string, Json>): Json | typeof CONFLICT {
  const entries: [string, Json][] = [];
  for (const key of new Set([...Object.keys(local), ...Object.keys(remote)])) {
    const value = merge3(own(base, key), own(local, key), own(remote, key));
    if (value === CONFLICT) return CONFLICT;
    if (value !== undefined) entries.push([key, value]);
  }
  return Object.fromEntries(entries);
}

/** Local order first, then what was added on the other device. */
function mergeLists(base: Identified[], local: Identified[], remote: Identified[]): Json | typeof CONFLICT {
  const shared = new Map(base.map(item => [item.id, item]));
  const theirs = new Map(remote.map(item => [item.id, item]));
  const mine = new Set(local.map(item => item.id));
  const merged: Json[] = [];
  for (const item of [...local, ...remote.filter(entry => !mine.has(entry.id))]) {
    const value = merge3(shared.get(item.id), mine.has(item.id) ? item : undefined, theirs.get(item.id));
    if (value === CONFLICT) return CONFLICT;
    if (value !== undefined) merged.push(value);
  }
  return merged;
}

function own(record: Record<string, Json>, key: string): Json | undefined {
  return Object.prototype.hasOwnProperty.call(record, key) ? record[key] : undefined;
}

function isRecord(value: Json | undefined): value is Record<string, Json> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isIdentifiedList(value: Json | undefined): value is Identified[] {
  return Array.isArray(value) && value.every(item => isRecord(item) && typeof item.id === "string")
    && new Set(value.map(item => (item as Identified).id)).size === value.length;
}
