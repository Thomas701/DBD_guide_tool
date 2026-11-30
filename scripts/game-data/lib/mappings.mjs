/**
 * Chooses the .usmap mappings for an installed build. Mappings are published by the community
 * repository Masusder/FModel-DbdMappings (MIT); the index lists one entry per game version
 * ("10.2.2", "10.3.0_ptb", ...). A live build should use live mappings: PTB mappings can make some
 * structs unreadable (empty DataTables) even when most assets parse.
 */
import { existsSync } from "node:fs";
import { mkdir, readdir, stat, writeFile } from "node:fs/promises";
import { join } from "node:path";

export const MAPPINGS_INDEX_URL = "https://masusder.github.io/FModel-DbdMappings/index.json";

/** Pure selection logic: returns the index key that best matches the installed build, if any. */
export function selectMappingsKey(index, version, branch) {
  const isPtb = /ptb/i.test(branch ?? "");
  const exact = isPtb ? `${version}_ptb` : version;
  if (index[exact]) return { key: exact, exact: true };
  if (!isPtb && index[`${version}_ptb`]) return { key: `${version}_ptb`, exact: false };
  return index.latest ? { key: "latest", exact: false } : null;
}

export async function pickMappings({ version, branch, offline, cacheDir, localDirs, fetchImpl = globalThis.fetch }) {
  const warnings = [];
  if (!offline) {
    try {
      const response = await fetchImpl(MAPPINGS_INDEX_URL, { headers: { "User-Agent": "dbd-build-tool-game-data" } });
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      const index = await response.json();
      const selected = selectMappingsKey(index, version, branch);
      if (selected) {
        const entry = index[selected.key];
        if (!selected.exact) warnings.push(`Pas de mappings publiés pour ${version}${/ptb/i.test(branch ?? "") ? " PTB" : " live"} : utilisation de « ${entry.fileName} ». Vérifier les DataTables vides dans l'export.`);
        await mkdir(cacheDir, { recursive: true });
        const target = join(cacheDir, entry.fileName);
        if (!existsSync(target)) {
          const file = await fetchImpl(entry.url);
          if (!file.ok) throw new Error(`HTTP ${file.status} pour ${entry.url}`);
          await writeFile(target, Buffer.from(await file.arrayBuffer()));
        }
        return { path: target, warnings };
      }
    } catch (error) {
      warnings.push(`Index des mappings indisponible (${error.message}) : repli sur les mappings locaux.`);
    }
  }
  const local = await newestLocal([cacheDir, ...localDirs]);
  if (!local) throw new Error("Aucun fichier .usmap disponible. Lancer FModel une fois ou passer --mappings.");
  if (!local.includes(version)) warnings.push(`Les mappings locaux (${local}) ne correspondent pas explicitement à la version ${version}.`);
  return { path: local, warnings };
}

async function newestLocal(directories) {
  let best = null;
  for (const directory of directories) {
    if (!existsSync(directory)) continue;
    for (const name of await readdir(directory)) {
      if (!name.endsWith(".usmap")) continue;
      const path = join(directory, name);
      const modified = (await stat(path)).mtimeMs;
      if (!best || modified > best.modified) best = { path, modified };
    }
  }
  return best?.path ?? null;
}
