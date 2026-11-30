#!/usr/bin/env node
/**
 * Regenerates the tables of docs/game-data/CONSTANTS_AUDIT_<version>.md from the published registry.
 * The narrative part of the audit lives in docs/game-data/constants-audit.intro.md.
 *
 *   node scripts/game-data/render-audit.mjs
 */
import { readFile, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const registry = JSON.parse(await readFile(join(root, "src/data/generated/game-constants.json"), "utf8"));
const intro = await readFile(join(root, "docs/game-data/constants-audit.intro.md"), "utf8");
const categories = Object.fromEntries(registry.categories.map((category) => [category.id, category.label]));
const SOURCE = { game: "Fichiers", "game-structure": "Fichiers", official: "Officiel", community: "Wiki", site: "Site", derived: "Dérivée", unavailable: "—" };
const STATUS = { verified: "", uncertain: "à vérifier", conflict: "désaccord", inactive: "inactif en ligne" };
const format = (value) => (value === null || value === undefined ? "—" : typeof value === "number" ? String(Math.round(value * 1000) / 1000).replace(".", ",") : String(value));
const source = (entry) => `${SOURCE[entry.origin.kind]}${entry.confirmedBy ? " + officiel" : ""}`;
const isKiller = (entry) => /^killer\.k\d+\./.test(entry.id);

const lines = [intro.trimEnd(), ""];
lines.push("## Annexe A — Anciennes et nouvelles valeurs (constantes déjà présentes)", "");
lines.push("| Catégorie | Constante | Ancienne | Nouvelle | Source | Fiab. | Remarque |", "|---|---|---:|---:|---|:-:|---|");
for (const entry of registry.constants.filter((item) => item.previous !== null && !isKiller(item))) {
  lines.push(`| ${categories[entry.category]} | ${entry.label} | ${format(entry.previous)} | ${format(entry.value)} ${entry.unit} | ${source(entry)} | ${entry.reliability} | ${STATUS[entry.status]} |`);
}
lines.push("", "## Annexe B — Tueurs : vitesse et rayon de terreur (fichiers du jeu)", "");
lines.push("| Code | Tueur | Vitesse | % survivant | Rayon de terreur | Fichier |", "|---|---|---:|---:|---:|---|");
const killers = new Map();
for (const entry of registry.constants.filter(isKiller)) {
  const [, code, field] = entry.id.split(".");
  const row = killers.get(code) ?? { label: entry.label };
  row[field] = entry;
  killers.set(code, row);
}
for (const [code, row] of killers) {
  lines.push(`| ${code.toUpperCase()} | ${row.label} | ${format(row.speed?.value)} m/s | ${format(row.speed_percent?.value)} % | ${format(row.terror_radius?.value)} m | \`${row.speed?.origin.key?.split("::")[0] ?? "—"}\` |`);
}
lines.push("", "## Annexe C — Constantes ajoutées", "");
lines.push("| Catégorie | Sous-catégorie | Constante | Valeur | Source | Fiab. | Remarque |", "|---|---|---|---:|---|:-:|---|");
for (const entry of registry.constants.filter((item) => item.change === "added" && !isKiller(item))) {
  lines.push(`| ${categories[entry.category]} | ${entry.subcategory} | ${entry.label} | ${format(entry.value)} ${entry.value === null ? "" : entry.unit} | ${source(entry)} | ${entry.reliability} | ${STATUS[entry.status]} |`);
}
const output = join(root, `docs/game-data/CONSTANTS_AUDIT_${registry.game.version}.md`);
await writeFile(output, `${lines.join("\n")}\n`);
console.error(`-> ${output}`);
