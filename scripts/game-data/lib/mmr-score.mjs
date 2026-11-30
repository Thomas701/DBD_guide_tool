/**
 * Decodes the "MMRScore" assets (DeadByDaylight/Content/Data/MMRScore): the client-side emblem
 * categories, the score actions that feed them, the tunable values and the "win threshold" tables.
 *
 * Only what is serialised in the assets is reported. How the backend consumes these numbers is
 * NOT visible in the client and must never be inferred here.
 */
import { gameObjectPathToPackage, isRecord, tableIdFromPackage } from "./tunables.mjs";

const MMR_FOLDER = "DeadByDaylight/Content/Data/MMRScore/";

/** @param {Map<string, unknown>} jsonByPackage exports of the MMRScore folder, keyed by package path */
export function extractMmrScoreData(jsonByPackage) {
  const tunableTable = findTunableTable(jsonByPackage);
  const thresholds = {};
  const categories = [];

  for (const [packagePath, exportsJson] of jsonByPackage) {
    if (!packagePath.startsWith(MMR_FOLDER) || !Array.isArray(exportsJson)) continue;
    for (const entry of exportsJson) {
      if (entry?.Type === "MMRScoreWinThresholdData") {
        thresholds[entry.Name] = (entry.Properties?._winThresholds ?? []).map((band) => ({ minPoints: band.MinPoints, maxPoints: band.MaxPoints, winValue: band.WinValue }));
      }
    }
    const category = decodeCategory(packagePath, exportsJson, tunableTable);
    if (category) categories.push(category);
  }

  categories.sort((a, b) => a.side.localeCompare(b.side) || a.name.localeCompare(b.name));
  return { source: `${MMR_FOLDER}*`, tunables: tunableTable, winThresholds: thresholds, categories };
}

function findTunableTable(jsonByPackage) {
  const table = jsonByPackage.get(`${MMR_FOLDER}MMRScoreTunableDB`);
  const rows = Array.isArray(table) ? table.find((entry) => isRecord(entry?.Rows))?.Rows : null;
  return Object.fromEntries(Object.entries(rows ?? {}).map(([row, data]) => [row, data?.Value]));
}

function decodeCategory(packagePath, exportsJson, tunables) {
  const defaults = exportsJson.find((entry) => typeof entry?.Name === "string" && entry.Name.startsWith("Default__") && entry.Properties?._categoryName);
  if (!defaults) return null;
  const resolve = (reference) => resolveLocal(exportsJson, reference);
  const side = /_Killer_/.test(packagePath) ? "killer" : /_Survivor_/.test(packagePath) ? "survivor" : "unknown";
  const thresholdRef = defaults.Properties._winThresholdData?.ObjectPath;

  const actions = (defaults.Properties._scoreActions ?? []).map(resolve).filter(Boolean).map((action) => {
    const tracker = resolve(action.Properties?._actionValueTracker);
    return {
      name: action.Properties?._actionName ?? action.Name,
      tracker: tracker?.Type ?? null,
      trackerParameters: describeProperties(tracker?.Properties, resolve, tunables),
      pointsPerValue: describeValue(resolve(action.Properties?._pointsPerValue), resolve, tunables),
      maxPoints: action.Properties?._maxPoints === undefined ? undefined : describeValue(resolve(action.Properties._maxPoints), resolve, tunables),
      conditions: describeProperties(Object.fromEntries(Object.entries(action.Properties ?? {}).filter(([key]) => /condition/i.test(key))), resolve, tunables),
    };
  });

  return {
    name: defaults.Properties._categoryName,
    side,
    package: packagePath,
    winThresholdTable: thresholdRef ? tableIdFromPackage(gameObjectPathToPackage(thresholdRef)) : null,
    actions,
  };
}

/** Same-package references look like "/Game/.../Asset.7": the suffix is the export index. */
function resolveLocal(exportsJson, reference) {
  const path = reference?.ObjectPath;
  if (typeof path !== "string") return null;
  const index = Number(path.split(".").pop());
  return Number.isInteger(index) ? exportsJson[index] ?? null : null;
}

/** Value strategies are either a literal (`_value: 2`) or a tunable row handle. */
function describeValue(strategy, resolve, tunables) {
  if (!strategy) return null;
  const value = strategy.Properties?._value;
  const row = value?._dataTableRowHandle?.RowName;
  if (typeof row === "string") return { tunableRow: row, value: tunables[row] ?? null };
  if (typeof value === "number") return { value };
  if (strategy.Properties === undefined) return { value: null, note: "class default (not serialised)" };
  return { raw: strategy.Properties };
}

function describeProperties(properties, resolve, tunables) {
  if (!isRecord(properties)) return {};
  const result = {};
  for (const [key, value] of Object.entries(properties)) {
    if (isRecord(value) && typeof value.ObjectPath === "string") {
      const target = resolve(value);
      result[key] = target?.Type?.endsWith("ValueStrategy") ? describeValue(target, resolve, tunables) : { type: target?.Type ?? null, properties: describeProperties(target?.Properties, resolve, tunables) };
    } else if (Array.isArray(value)) {
      result[key] = value.map((item) => (isRecord(item) && typeof item.ObjectPath === "string" ? { type: resolve(item)?.Type ?? null, properties: describeProperties(resolve(item)?.Properties, resolve, tunables) } : item?.TagName ?? item));
    } else result[key] = value;
  }
  return result;
}
