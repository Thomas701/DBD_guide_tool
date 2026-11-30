#!/usr/bin/env node
/**
 * Step 3 of the game-data pipeline: resolves the constants catalog against a snapshot.
 *
 *   node scripts/game-data/build-constants.mjs --snapshot .data/game-extract/10.3.0/snapshot.json
 *       -> writes a proposal + review report in the snapshot folder; the site is NOT modified.
 *   node scripts/game-data/build-constants.mjs --snapshot ... --apply [--approve]
 *       -> writes src/data/generated/game-constants.json. When values differ from the file currently
 *          committed, --approve is required: the review report is the validation step.
 */
import { existsSync } from "node:fs";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { BASE_CONSTANTS, CATEGORIES, GUIDE } from "./constants-catalog.mjs";
import { emblemCatalog, killerCatalog } from "./generated-catalogs.mjs";
import { parseArgs } from "./lib/cli.mjs";
import { changeStatus, RELIABILITY, resolveCatalog } from "./lib/constants.mjs";
import { renderReview } from "./lib/review.mjs";
import { renderAssistantMarkdown, renderValuesModule } from "./lib/outputs.mjs";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const args = parseArgs(process.argv.slice(2));
const snapshotPath = resolve(args.snapshot ?? fail("--snapshot <file> is required"));
const target = resolve(root, "src/data/generated/game-constants.json");
const valuesTarget = resolve(root, "src/data/generated/game-constant-values.ts");
const assistantTarget = resolve(root, "src/data/generated/game-constants.md");

const snapshot = JSON.parse(await readFile(snapshotPath, "utf8"));
const siteKillers = JSON.parse(await readFile(join(root, "src/data/generated/killers.json"), "utf8"));
const catalog = [...BASE_CONSTANTS, ...killerCatalog(snapshot, siteKillers), ...emblemCatalog(snapshot)];
const { constants, errors } = resolveCatalog(snapshot, catalog);
if (errors.length) {
  console.error(`Catalog errors (${errors.length}):\n - ${errors.join("\n - ")}`);
  process.exit(1);
}

const document = {
  schemaVersion: 1,
  game: {
    version: snapshot.build?.Version ?? null,
    build: snapshot.build?.VersionString ?? null,
    changelist: snapshot.build?.Changelist ?? null,
    platform: "Epic Games Store (PC)",
    mappings: snapshot.mappings ?? null,
  },
  reliabilityLevels: RELIABILITY,
  categories: CATEGORIES,
  guide: GUIDE,
  constants: constants.map((entry) => ({ ...entry, change: changeStatus(entry) })),
};

const committed = existsSync(target) ? JSON.parse(await readFile(target, "utf8")) : null;
const review = renderReview(document, committed);
const outputFolder = dirname(snapshotPath);
await writeFile(join(outputFolder, "game-constants.proposed.json"), `${JSON.stringify(document, null, 2)}\n`);
await writeFile(join(outputFolder, "constants-review.md"), review.markdown);
console.error(`${constants.length} constants resolved · ${review.pending.length} value change(s) vs committed file · review: ${join(outputFolder, "constants-review.md")}`);

if (args.apply) {
  if (committed && review.pending.length > 0 && !args.approve) {
    console.error("Values changed compared with the committed file. Read the review report, then re-run with --approve.");
    process.exit(3);
  }
  await mkdir(dirname(target), { recursive: true });
  await writeFile(target, `${JSON.stringify(document, null, 2)}\n`);
  await writeFile(valuesTarget, renderValuesModule(document));
  await writeFile(assistantTarget, renderAssistantMarkdown(document));
  console.error(`Applied -> ${target}, ${valuesTarget}, ${assistantTarget}`);
}

function fail(message) {
  console.error(`error: ${message}`);
  process.exit(2);
}
