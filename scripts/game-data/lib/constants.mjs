/**
 * Resolves the constants catalog against a game snapshot.
 *
 * Every constant declares where its value comes from:
 *   - game(key)        a tunable read from the client files ("Table::Row"), with an optional unit conversion
 *   - official(value)  a value published by Behaviour Interactive (patch notes, dev updates)
 *   - community(value) a value from the community wiki or reproducible community tests
 *   - site(value)      an estimate or convention owned by this site (never presented as official)
 *   - derived(fn)      computed from other constants; always kept distinct from extracted data
 *
 * Reliability scale (shown on the site):
 *   1 confirmed in game files · 2 present in files, usage unconfirmed · 3 official BHVR statement ·
 *   4 deduction from several elements · 5 unverified (community / estimate) · 6 server-side · 7 not found
 */

export const RELIABILITY = {
  1: "Confirmé dans les fichiers du jeu",
  2: "Présent dans les fichiers, usage non confirmé",
  3: "Confirmé par Behaviour Interactive",
  4: "Déduction fondée sur plusieurs éléments",
  5: "Non vérifié (source communautaire ou estimation)",
  6: "Géré côté serveur",
  7: "Introuvable",
};

const DEFAULT_RELIABILITY = { game: 1, "game-structure": 1, official: 3, community: 5, site: 5, derived: 4, unavailable: 7 };

/** Unit conversions applied to raw game values. Raw values are always kept alongside. */
export const TRANSFORMS = {
  identity: (value) => value,
  cmToM: (value) => value / 100,
  ratioToPercent: (value) => value * 100,
  negativeRatioToPercent: (value) => -value * 100,
};

export const game = (key, options = {}) => ({ kind: "game", key, transform: "identity", ...options });
export const official = (value, ref, options = {}) => ({ kind: "official", value, ref, ...options });
export const community = (value, ref, options = {}) => ({ kind: "community", value, ref, ...options });
export const site = (value, ref, options = {}) => ({ kind: "site", value, ref, ...options });
export const unavailable = (ref, options = {}) => ({ kind: "unavailable", value: null, ref, ...options });
/** @param {string[]} inputs ids of the constants used  @param {(values: Record<string, number>) => number} compute */
export const derived = (formula, inputs, compute, options = {}) => ({ kind: "derived", formula, inputs, compute, ...options });

/**
 * @param {{ tunables: {table: string, row: string, value: number, package: string, description: string}[], build?: object }} snapshot
 * @param {object[]} catalog constant definitions
 * @returns {{ constants: object[], errors: string[] }}
 */
export function resolveCatalog(snapshot, catalog) {
  const errors = [];
  const tunables = new Map(snapshot.tunables.map((row) => [`${row.table}::${row.row}`, row]));
  const ids = new Set();
  const resolved = new Map();

  for (const definition of catalog) {
    if (ids.has(definition.id)) errors.push(`Duplicate constant id: ${definition.id}`);
    ids.add(definition.id);
    for (const field of ["id", "category", "subcategory", "label", "unit", "source"]) {
      if (definition[field] === undefined || definition[field] === "") errors.push(`${definition.id ?? "?"}: missing ${field}`);
    }
  }

  // Non-derived first so derived values can reference any of them, then derived in declaration order.
  const ordered = [...catalog.filter((d) => d.source?.kind !== "derived"), ...catalog.filter((d) => d.source?.kind === "derived")];
  for (const definition of ordered) {
    const source = definition.source ?? {};
    let value = null;
    let raw = null;
    const origin = { kind: source.kind };

    if (source.kind === "game") {
      const row = tunables.get(source.key);
      if (!row) {
        errors.push(`${definition.id}: tunable not found ${source.key}`);
      } else {
        const transform = TRANSFORMS[source.transform];
        if (!transform) errors.push(`${definition.id}: unknown transform ${source.transform}`);
        raw = row.value;
        value = round(transform ? transform(row.value) : row.value);
        Object.assign(origin, { key: source.key, package: row.package, row: row.row, rawValue: row.value, rawUnit: source.rawUnit ?? null, developerDescription: row.description || null });
      }
    } else if (source.kind === "derived") {
      const inputs = Object.fromEntries(source.inputs.map((id) => [id, resolved.get(id)?.value]));
      const missing = source.inputs.filter((id) => typeof inputs[id] !== "number");
      if (missing.length) errors.push(`${definition.id}: derived inputs missing ${missing.join(", ")}`);
      else value = round(source.compute(inputs));
      Object.assign(origin, { formula: source.formula, inputs: source.inputs });
    } else if (["official", "community", "site", "unavailable", "game-structure"].includes(source.kind)) {
      value = source.value;
      Object.assign(origin, { ref: source.ref ?? null, url: source.url ?? null });
    } else {
      errors.push(`${definition.id}: unknown source kind ${source.kind}`);
    }

    if (source.ref && source.kind === "game") origin.ref = source.ref;
    const entry = {
      id: definition.id,
      category: definition.category,
      subcategory: definition.subcategory,
      label: definition.label,
      value,
      unit: definition.unit,
      description: definition.description ?? null,
      conditions: definition.conditions ?? null,
      exceptions: definition.exceptions ?? null,
      reliability: definition.reliability ?? DEFAULT_RELIABILITY[source.kind] ?? 5,
      status: definition.status ?? "verified",
      note: definition.note ?? null,
      crossCheck: definition.crossCheck ?? null,
      confirmedBy: definition.confirmedBy ?? null,
      previous: definition.previous === undefined ? null : definition.previous,
      keywords: definition.keywords ?? [],
      origin,
    };
    if (raw !== null && typeof raw !== "number") errors.push(`${definition.id}: non numeric raw value`);
    resolved.set(definition.id, entry);
  }

  const constants = catalog.map((definition) => resolved.get(definition.id)).filter(Boolean);
  return { constants, errors };
}

/** Classifies each constant against the value the site displayed before this update. */
export function changeStatus(entry) {
  if (entry.previous === null || entry.previous === undefined) return "added";
  if (entry.previous === "absent") return "added";
  // The old menu displayed rounded values: 52,94 s for 52,941 s is not a correction.
  if (typeof entry.previous === "number" && typeof entry.value === "number") return roundTo(entry.value, decimals(entry.previous)) === entry.previous ? "unchanged" : "corrected";
  return String(entry.previous) === String(entry.value) ? "unchanged" : "corrected";
}

function decimals(value) {
  const text = String(value);
  return text.includes(".") ? text.split(".")[1].length : 0;
}

function roundTo(value, digits) {
  const factor = 10 ** digits;
  return Math.round(value * factor) / factor;
}

export function round(value) {
  return typeof value === "number" ? Math.round(value * 10000) / 10000 : value;
}
