#!/usr/bin/env node
/**
 * Compares two snapshots (any two game versions) and writes a markdown report of the tunables that
 * were added, removed or changed. Used after each game update to spot what the catalog must review.
 *
 *   node scripts/game-data/diff-snapshots.mjs --previous .data/game-extract/10.3.0/snapshot.json --next .data/game-extract/10.4.0/snapshot.json [--out report.md]
 */
import { readFile, writeFile } from "node:fs/promises";
import { parseArgs } from "./lib/cli.mjs";
import { diffSnapshots, renderSnapshotDiff } from "./lib/snapshot-diff.mjs";

const args = parseArgs(process.argv.slice(2));
if (!args.previous || !args.next) {
  console.error("usage: diff-snapshots.mjs --previous <snapshot.json> --next <snapshot.json> [--out report.md]");
  process.exit(2);
}
const previous = JSON.parse(await readFile(args.previous, "utf8"));
const next = JSON.parse(await readFile(args.next, "utf8"));
const diff = diffSnapshots(previous, next);
const markdown = renderSnapshotDiff(previous, next, diff);
if (args.out) await writeFile(args.out, markdown);
else process.stdout.write(markdown);
console.error(`+${diff.added.length} −${diff.removed.length} ~${diff.changed.length} tunables`);
