/**
 * Pure helpers that turn CUE4Parse JSON exports into a flat, comparable list of tunables.
 *
 * A "tunable" is any numeric design value the game ships in a DataTable whose row struct is
 * `TunableValue` (global, DLC, character and perk tables), plus per-game-mode overrides
 * (`DBDTunableOverrides`). Values are stored exactly as found: no unit conversion happens here.
 */

/** Converts an export file path (relative to the export root) to the in-game package path. */
export function packagePathFromExportFile(relativeFile) {
  return relativeFile.replace(/\\/g, "/").replace(/\.json$/i, "");
}

/** Short, stable identifier of a table: plugin or DLC folder + table name. */
export function tableIdFromPackage(packagePath) {
  // Plugin tables keep their path below the plugin's Content folder: "K03/Data/Game/HillBillyTunableDB".
  const character = packagePath.match(/\/DBDCharacters\/([^/]+)\/Content\/(.+)$/);
  if (character) return `${character[1]}/${character[2]}`;
  const gameMode = packagePath.match(/\/DBDGameModes\/([^/]+)\/Content\/(.+)$/);
  if (gameMode) return `GameMode/${gameMode[1]}/${gameMode[2]}`;
  // Tables under Content/Data keep their sub-folder ("Dlc/Kenya/TunableValuesDB", "Events/Lunar/TunableValuesDB").
  const data = packagePath.match(/^DeadByDaylight\/Content\/Data\/(.+)$/);
  if (data) return data[1];
  return packagePath.replace(/^DeadByDaylight\//, "");
}

/** Table ids must map to exactly one package, otherwise bindings would be ambiguous. */
export function findAmbiguousTableIds(rows) {
  const packages = new Map();
  for (const row of rows) {
    const set = packages.get(row.table) ?? new Set();
    set.add(row.package);
    packages.set(row.table, set);
  }
  return [...packages].filter(([, set]) => set.size > 1).map(([table, set]) => ({ table, packages: [...set].sort() }));
}

/**
 * Extracts every tunable row of one exported package.
 * @param {unknown} exportJson parsed CUE4Parse export (array of exports)
 * @param {string} packagePath e.g. "DeadByDaylight/Content/Data/TunableValuesDB"
 * @returns {{ table: string, package: string, row: string, value: number, description: string, exportedToBackend: boolean }[]}
 */
export function extractTunableRows(exportJson, packagePath) {
  if (!Array.isArray(exportJson)) return [];
  const rows = [];
  for (const entry of exportJson) {
    if (!isRecord(entry)) continue;
    const rowStruct = entry.Properties?.RowStruct?.ObjectName;
    if (entry.Type === "DataTable" && typeof rowStruct === "string" && /TunableValue'?$/.test(rowStruct.replace(/^Class'|'$/g, "")) && isRecord(entry.Rows)) {
      for (const [row, data] of Object.entries(entry.Rows)) {
        if (!isRecord(data) || typeof data.Value !== "number") continue;
        rows.push({
          table: tableIdFromPackage(packagePath),
          package: packagePath,
          row,
          value: data.Value,
          description: typeof data.Description === "string" ? data.Description.trim() : "",
          exportedToBackend: data.IsExportedToBackend === true,
        });
      }
    }
  }
  return rows;
}

/** Extracts per-mode overrides (`DBDTunableOverrides`). They never replace the base value. */
export function extractTunableOverrides(exportJson, packagePath) {
  if (!Array.isArray(exportJson)) return [];
  const overrides = [];
  for (const entry of exportJson) {
    if (!isRecord(entry) || entry.Type !== "DBDTunableOverrides") continue;
    for (const item of entry.Properties?._overrides ?? []) {
      const handle = item?._dataTableRowHandle;
      const tablePath = handle?.DataTable?.ObjectPath;
      if (typeof handle?.RowName !== "string" || typeof tablePath !== "string" || typeof item._overrideValue !== "number") continue;
      overrides.push({
        source: tableIdFromPackage(packagePath),
        package: packagePath,
        targetTable: tableIdFromPackage(gameObjectPathToPackage(tablePath)),
        row: handle.RowName,
        value: item._overrideValue,
      });
    }
  }
  return overrides;
}

/**
 * Numeric top-level properties of data assets that are not DataTables (e.g. DA_DesignTunables).
 * They are exposed like tunables so the catalog can bind to them with the same "Table::Row" syntax.
 */
export function extractNumericProperties(exportJson, packagePath) {
  if (!Array.isArray(exportJson)) return [];
  const rows = [];
  const table = tableIdFromPackage(packagePath);
  const push = (row, value) => rows.push({ table, package: packagePath, row, value, description: "", exportedToBackend: false, kind: "property" });
  for (const entry of exportJson) {
    if (!isRecord(entry)) continue;
    if (entry.Type === "DataTable") {
      // DataTables that are not TunableValue tables: "<RowName>.<field path>".
      for (const [rowName, data] of Object.entries(entry.Rows ?? {})) flattenNumeric(data, rowName, push);
      continue;
    }
    if (!isRecord(entry.Properties)) continue;
    flattenNumeric(entry.Properties, exportLabel(entry.Name), push);
    // Gameplay modifiers are also addressed by their serialised conditions, which is stable even
    // when a blueprint reorders its ItemModifier components.
    const conditions = (entry.Properties.ModifierData?.Conditions ?? []).map((condition) => /'([^']+?)(_C)?'/.exec(condition?.ObjectName ?? "")?.[1]).filter(Boolean);
    if (conditions.length) flattenNumeric(entry.Properties.ModifierData.Modifiers, `When[${conditions.join("+")}]`, push);
  }
  return rows;
}

/** "Default__GeneratorDamage_C" -> "GeneratorDamage" so bindings survive blueprint recompilation. */
function exportLabel(name) {
  return String(name ?? "").replace(/^Default__/, "").replace(/_C$/, "");
}

/**
 * Walks nested structs/arrays and emits every number with a readable path. Array items carrying a
 * unique `Type` string (item modifiers) are addressed by that type instead of their index.
 */
function arrayItemLabel(item) {
  if (!isRecord(item)) return null;
  const type = typeof item.Type === "string" ? item.Type : item.Type?.TagName;
  if (typeof type !== "string" || type === "None") return null;
  return type.replace(/^GameplayModifierType\./, "");
}

export function flattenNumeric(value, path, push, depth = 0) {
  if (depth > 8 || value === null || value === undefined) return;
  if (typeof value === "number") {
    push(path, value);
    return;
  }
  if (Array.isArray(value)) {
    // Items with a unique type are addressed by it; untyped ("None") or repeated types keep their index.
    const types = value.map((item) => arrayItemLabel(item));
    const count = (type) => types.filter((other) => other === type).length;
    value.forEach((item, index) => flattenNumeric(item, `${path}[${types[index] && count(types[index]) === 1 ? types[index] : index}]`, push, depth + 1));
    return;
  }
  if (isRecord(value)) {
    if (typeof value.ObjectPath === "string") return; // references are not values
    for (const [key, child] of Object.entries(value)) flattenNumeric(child, path ? `${path}.${key}` : key, push, depth + 1);
  }
}

/** Character code -> display name, read from CharacterDescription rows ("[K01] The Trapper"). */
export function extractCharacters(exportJson) {
  if (!Array.isArray(exportJson)) return [];
  const characters = [];
  for (const entry of exportJson) {
    if (!isRecord(entry?.Rows)) continue;
    for (const row of Object.values(entry.Rows)) {
      const match = typeof row?.DebugName === "string" ? row.DebugName.match(/^\[([KS]\d+)\]\s*(.+)$/) : null;
      if (match) characters.push({ code: match[1], name: match[2].trim(), codename: row.CharacterCodename ?? null, role: row.Role ?? null });
    }
  }
  return characters;
}

/** "/Game/Data/Dlc/Kenya/TunableValuesDB.0" ->"DeadByDaylight/Content/Data/Dlc/Kenya/TunableValuesDB" */
export function gameObjectPathToPackage(objectPath) {
  const withoutIndex = objectPath.replace(/\.[^./]+$/, "");
  if (withoutIndex.startsWith("/Game/")) return `DeadByDaylight/Content/${withoutIndex.slice("/Game/".length)}`;
  return withoutIndex.replace(/^\//, "");
}

/** Stable key used to compare snapshots across game versions. */
export function tunableKey(row) {
  return `${row.table}::${row.row}`;
}

/**
 * Compares two keyed maps of values and returns added / removed / changed entries.
 * Numbers are compared with a small tolerance so float noise never shows up as a change.
 */
export function diffValues(previous, next, { epsilon = 1e-6 } = {}) {
  const added = [];
  const removed = [];
  const changed = [];
  for (const [key, value] of Object.entries(next)) {
    if (!(key in previous)) added.push({ key, value });
    else if (!sameValue(previous[key], value, epsilon)) changed.push({ key, before: previous[key], after: value });
  }
  for (const [key, value] of Object.entries(previous)) if (!(key in next)) removed.push({ key, value });
  const byKey = (a, b) => a.key.localeCompare(b.key);
  return { added: added.sort(byKey), removed: removed.sort(byKey), changed: changed.sort(byKey) };
}

function sameValue(a, b, epsilon) {
  if (typeof a === "number" && typeof b === "number") return Math.abs(a - b) <= epsilon * Math.max(1, Math.abs(a), Math.abs(b));
  return JSON.stringify(a) === JSON.stringify(b);
}

export function isRecord(value) {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
