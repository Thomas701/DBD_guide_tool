import { diffValues, tunableKey } from "./tunables.mjs";

/** Tunable-level differences between two snapshots, keyed by "Table::Row". */
export function diffSnapshots(previous, next) {
  const toMap = (snapshot) => Object.fromEntries(snapshot.tunables.map((row) => [tunableKey(row), row.value]));
  return diffValues(toMap(previous), toMap(next));
}

export function renderSnapshotDiff(previous, next, diff, { limit = 500 } = {}) {
  const version = (snapshot) => snapshot.build?.Version ?? snapshot.build?.VersionString ?? "?";
  const lines = [`# Différences de tunables : ${version(previous)} → ${version(next)}`, ""];
  lines.push(`- Ajoutées : ${diff.added.length}`, `- Supprimées : ${diff.removed.length}`, `- Modifiées : ${diff.changed.length}`, "");
  const section = (title, rows, render) => {
    lines.push(`## ${title}`, "");
    if (!rows.length) lines.push("Aucune.", "");
    else {
      lines.push(...rows.slice(0, limit).map(render));
      if (rows.length > limit) lines.push(`- … ${rows.length - limit} autres`);
      lines.push("");
    }
  };
  section("Modifiées", diff.changed, (row) => `- \`${row.key}\` : ${row.before} → ${row.after}`);
  section("Ajoutées", diff.added, (row) => `- \`${row.key}\` = ${row.value}`);
  section("Supprimées", diff.removed, (row) => `- \`${row.key}\` (était ${row.value})`);
  return `${lines.join("\n")}\n`;
}
