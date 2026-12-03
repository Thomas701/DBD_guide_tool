#!/usr/bin/env node
/**
 * Optional: checks out CUE4Parse (public GitHub repository, Apache-2.0) at a pinned commit in .data/vendor/CUE4Parse.
 * When the checkout exists, tools/dbd-extractor builds against it instead of the CUE4Parse NuGet packages; the
 * pinned commit is the one used to validate the map exports (same output as FModel's USD export).
 *
 *   node scripts/maps/fetch-cue4parse.mjs [--commit <sha>]
 */
import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "../game-data/lib/cli.mjs";

export const CUE4PARSE_REPOSITORY = "https://github.com/FabianFG/CUE4Parse.git";
export const CUE4PARSE_COMMIT = "f2add6564b4b0b0a2e94bec24cdcee25d5281b9c";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const args = parseArgs(process.argv.slice(2));
const commit = String(args.commit ?? CUE4PARSE_COMMIT);
const target = join(root, ".data/vendor/CUE4Parse");

const git = (...parameters) => {
  const result = spawnSync("git", parameters, { stdio: "inherit" });
  if (result.status !== 0) { console.error(`error: git ${parameters[0]} a échoué.`); process.exit(result.status ?? 1); }
};

if (!existsSync(join(target, ".git"))) git("clone", "--filter=blob:none", CUE4PARSE_REPOSITORY, target);
git("-C", target, "fetch", "origin", commit);
git("-C", target, "checkout", "--detach", commit);
git("-C", target, "submodule", "update", "--init", "--recursive");
console.error(`CUE4Parse ${commit.slice(0, 8)} → ${target}`);
