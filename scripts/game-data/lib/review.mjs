/**
 * Builds the human review report for a resolved constants document.
 * `pending` lists values that differ from the file currently used by the site: they must be
 * validated (build-constants --apply --approve) before being published.
 */
export function renderReview(document, committed) {
  const previousById = new Map((committed?.constants ?? []).map((entry) => [entry.id, entry]));
  const pending = [];
  const removed = [];
  for (const entry of document.constants) {
    const before = previousById.get(entry.id);
    if (before && !sameValue(before.value, entry.value)) pending.push({ entry, before: before.value });
    if (!before && committed) pending.push({ entry, before: "absent" });
  }
  for (const [id, entry] of previousById) if (!document.constants.some((item) => item.id === id)) removed.push(entry);

  const lines = [];
  lines.push(`# Revue des constantes — Dead by Daylight ${document.game.version ?? "?"}`, "");
  lines.push(`- Build : \`${document.game.build ?? "inconnu"}\``);
  lines.push(`- Mappings : \`${document.game.mappings ?? "inconnus"}\`${mappingWarning(document.game)}`);
  lines.push(`- Constantes : ${document.constants.length}`, "");

  if (committed) {
    lines.push(`## Changements à valider par rapport au fichier publié (${committed.game?.version ?? "?"})`, "");
    if (!pending.length && !removed.length) lines.push("Aucun changement de valeur.", "");
    else {
      lines.push("| Constante | Avant | Après | Source |", "|---|---:|---:|---|");
      for (const { entry, before } of pending) lines.push(`| ${entry.label} (\`${entry.id}\`) | ${format(before)} | ${format(entry.value)} ${entry.unit} | ${sourceLabel(entry)} |`);
      for (const entry of removed) lines.push(`| ${entry.label} (\`${entry.id}\`) | ${format(entry.value)} | supprimée | — |`);
      lines.push("");
    }
  }

  const corrected = document.constants.filter((entry) => entry.change === "corrected");
  lines.push(`## Valeurs corrigées par rapport à l'ancien menu (${corrected.length})`, "");
  lines.push("| Constante | Ancienne valeur | Nouvelle valeur | Source | Fiabilité |", "|---|---:|---:|---|---|");
  for (const entry of corrected) lines.push(`| ${entry.category} › ${entry.label} | ${format(entry.previous)} | ${format(entry.value)} ${entry.unit} | ${sourceLabel(entry)} | ${entry.reliability} |`);
  lines.push("");

  const flagged = document.constants.filter((entry) => entry.status !== "verified");
  lines.push(`## Conflits et données incertaines (${flagged.length})`, "");
  for (const entry of flagged) lines.push(`- **${entry.label}** (\`${entry.id}\`, ${entry.status}) : ${format(entry.value)} ${entry.unit}. ${entry.crossCheck ?? entry.note ?? ""}`.trim());
  lines.push("");

  const added = document.constants.filter((entry) => entry.change === "added");
  const byCategory = new Map();
  for (const entry of added) byCategory.set(entry.category, (byCategory.get(entry.category) ?? 0) + 1);
  lines.push(`## Constantes ajoutées (${added.length})`, "");
  for (const [category, count] of byCategory) lines.push(`- ${category} : ${count}`);
  lines.push("");
  return { markdown: `${lines.join("\n")}\n`, pending, removed };
}

/** Warns when the mappings were built for another version or for a PTB while the build is live. */
export function mappingWarning(game) {
  if (!game.mappings || !game.version) return "";
  const mappingVersion = game.mappings.match(/(\d+\.\d+\.\d+)/)?.[1];
  const ptb = /ptb/i.test(game.mappings);
  if (mappingVersion && mappingVersion !== game.version) return ` ⚠️ mappings de la version ${mappingVersion}, build ${game.version}`;
  if (ptb && !/ptb/i.test(game.build ?? "")) return " ⚠️ mappings PTB utilisés pour un build live : vérifier les erreurs de lecture";
  return "";
}

function sourceLabel(entry) {
  const origin = entry.origin ?? {};
  if (origin.kind === "game") return `\`${origin.key}\``;
  if (origin.kind === "derived") return `dérivée : ${origin.formula}`;
  return `${origin.kind}${origin.ref ? ` — ${origin.ref}` : ""}`;
}

function format(value) {
  if (value === null || value === undefined) return "—";
  return typeof value === "number" ? String(Math.round(value * 1000) / 1000).replace(".", ",") : String(value);
}

function sameValue(a, b) {
  return typeof a === "number" && typeof b === "number" ? Math.abs(a - b) < 1e-6 : a === b;
}
