/**
 * Catalog entries generated from the snapshot itself, so they follow the game automatically:
 *   - one speed and one terror-radius entry per killer (new killers appear without code changes);
 *   - the emblem ("MMRScore") point values and win-threshold bands.
 */
import { derived, game } from "./lib/constants.mjs";

/** Killers whose base stats live in a table under Content/Data instead of their plugin. */
const KILLER_TABLE_FALLBACKS = { K01: "TrapperTunableDB", K05: "WitchTunableDB" };

/**
 * @param {object} snapshot
 * @param {{ name: { en: string, fr?: string }, speed?: number, terrorRadius?: number }[]} siteKillers killers.json
 */
export function killerCatalog(snapshot, siteKillers = []) {
  const byEnglishName = new Map(siteKillers.map((killer) => [normalizeName(killer.name.en), killer]));
  const killers = snapshot.characters.filter((character) => /Slasher/.test(character.role ?? "") || /^K\d+$/.test(character.code));
  const entries = [];
  for (const killer of killers.filter((character) => character.code.startsWith("K"))) {
    const table = findKillerTable(snapshot, killer.code);
    if (!table) continue;
    const site = byEnglishName.get(normalizeName(killer.name));
    const label = site?.name.fr ? capitalize(site.name.fr) : killer.name;
    const keywords = [killer.name, killer.code, killer.codename].filter(Boolean);
    entries.push({
      id: `killer.${killer.code.toLowerCase()}.speed`, category: "tueurs", subcategory: "Vitesse de déplacement", label, unit: "m/s",
      source: game(`${table}::MaxWalkSpeed`, { transform: "cmToM", rawUnit: "cm/s" }), previous: site?.speed ?? null, keywords,
      note: site ? null : "Tueur absent du catalogue du site.",
    });
    entries.push({
      id: `killer.${killer.code.toLowerCase()}.speed_percent`, category: "tueurs", subcategory: "Vitesse de déplacement (en % d'un survivant)", label, unit: "%",
      source: derived("vitesse du tueur / course d'un survivant", [`killer.${killer.code.toLowerCase()}.speed`, "survivor.run_speed"], (v) => (v[`killer.${killer.code.toLowerCase()}.speed`] / v["survivor.run_speed"]) * 100), keywords,
    });
    entries.push({
      id: `killer.${killer.code.toLowerCase()}.terror_radius`, category: "tueurs", subcategory: "Rayon de terreur", label, unit: "m",
      source: game(`${table}::TerrorRadius`, { transform: "cmToM", rawUnit: "cm" }), previous: site?.terrorRadius ?? null, keywords,
      note: killer.code === "K06" ? "Valeur de base 0 : le rayon dépend du palier d'Evil Within." : null,
    });
  }
  return entries;
}

function findKillerTable(snapshot, code) {
  const candidates = snapshot.tunables.filter((row) => row.row === "MaxWalkSpeed" && row.table.startsWith(`${code}/`) && !row.table.includes("/PerkDescription/"));
  if (candidates.length) return candidates[0].table;
  const fallback = KILLER_TABLE_FALLBACKS[code];
  return fallback && snapshot.tunables.some((row) => row.table === fallback && row.row === "MaxWalkSpeed") ? fallback : null;
}

const EMBLEM_LABELS = {
  Lightbringer: "Porteur de lumière (Lightbringer)", Benevolent: "Bienveillant (Benevolent)", Evader: "Évasif (Evader)", Unbroken: "Inébranlable (Unbroken)",
  Gatekeeper: "Gardien (Gatekeeper)", Devout: "Dévot (Devout)", Malicious: "Malveillant (Malicious)", Chaser: "Chasseur (Chaser)",
};
const ROW_SUFFIX_LABELS = { PointsPerValue: "points par occurrence", MaxPoints: "plafond de points", MaxDuration: "durée maximale (s)", Range: "portée (m)" };

export function emblemCatalog(snapshot) {
  const entries = [];
  for (const row of snapshot.tunables.filter((tunable) => tunable.table === "MMRScore/MMRScoreTunableDB")) {
    const [emblem, action, ...rest] = row.row.split("_");
    const suffix = rest.join("_");
    const category = snapshot.mmrScore.categories.find((item) => item.name === emblem);
    const isRange = suffix === "Range";
    entries.push({
      id: `emblem.${emblem.toLowerCase()}.${action.toLowerCase()}.${suffix.toLowerCase()}`,
      category: "emblemes",
      subcategory: `${category?.side === "killer" ? "Tueur" : "Survivant"} : ${EMBLEM_LABELS[emblem] ?? emblem}`,
      label: `${splitCamel(action)} : ${ROW_SUFFIX_LABELS[suffix] ?? suffix}`,
      unit: isRange ? "m" : suffix === "MaxDuration" ? "s" : "points",
      source: game(`MMRScore/MMRScoreTunableDB::${row.row}`, isRange ? { transform: "cmToM", rawUnit: "cm" } : {}),
      description: category ? describeAction(category, action) : null,
      keywords: ["MMRScore", "emblème", emblem],
    });
  }
  for (const [name, bands] of Object.entries(snapshot.mmrScore.winThresholds)) {
    const usedBy = snapshot.mmrScore.categories.filter((category) => category.winThresholdTable?.endsWith(name)).map((category) => category.name).join(", ");
    for (const band of bands) {
      entries.push({
        id: `emblem.threshold.${name.replace("DA_MMRScoreWinThreshold", "").toLowerCase()}.${band.minPoints}`,
        category: "emblemes", subcategory: `Barème « WinValue » ${name.replace("DA_MMRScoreWinThreshold", "")}`,
        label: band.minPoints === band.maxPoints ? `${band.minPoints} points` : `${band.minPoints} à ${band.maxPoints} points`,
        unit: "WinValue", source: { kind: "game-structure", value: band.winValue, ref: `MMRScore/${name}::_winThresholds` },
        reliability: 2, description: `Valeur transmise pour un emblème dans cette plage. Utilisé par : ${usedBy || "aucune catégorie"}.`,
        keywords: ["MMRScore", "WinValue", "emblème"],
      });
    }
  }
  return entries;
}

function describeAction(category, actionName) {
  const action = category.actions.find((item) => item.name.toLowerCase() === actionName.toLowerCase());
  if (!action) return null;
  const events = action.trackerParameters?._eventTags?.join(", ");
  return [`Suivi : ${action.tracker?.replace("MMRScoreActionValueTracker_", "")}`, events ? `événements ${events}` : null].filter(Boolean).join(" · ");
}

const splitCamel = (text) => text.replace(/([a-z])([A-Z])/g, "$1 $2");
const normalizeName = (name) => name.toLowerCase().normalize("NFD").replace(/[̀-ͯ]/g, "").replace(/[^a-z0-9]/g, "");
const capitalize = (text) => text.charAt(0).toLocaleUpperCase("fr") + text.slice(1);
