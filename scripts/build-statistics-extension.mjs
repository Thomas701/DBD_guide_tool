import { copyFile, mkdir, readFile, writeFile } from "node:fs/promises";
import { spawnSync } from "node:child_process";
import { resolve, join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { APP_URL, SUPABASE_URL } from "../extension/config.mjs";

const root = fileURLToPath(new URL("../", import.meta.url));
const output = join(root, ".tmp-statistics-extension");
const archive = join(root, "dist", "dbd-statistics-extension.zip");
await mkdir(output, { recursive: true });
await mkdir(join(root, "dist"), { recursive: true });
const files = ["manifest.json", "background.mjs", "content.js", "site.js", "policy.mjs", "config.mjs", "behaviour-session.mjs", "INSTALLATION.txt", ...[16, 32, 48, 128].map(size => `icons/${size}.png`)];
for (const file of files) {
  await mkdir(dirname(join(output, file)), { recursive: true });
  await copyFile(join(root, "extension", file), join(output, file));
}
const appUrl = new URL(process.env.VITE_SITE_URL ?? APP_URL);
if (appUrl.protocol !== "https:" && !["localhost", "127.0.0.1"].includes(appUrl.hostname)) throw new Error("Le site de l’extension doit utiliser HTTPS.");
const supabaseUrl = new URL(process.env.VITE_SUPABASE_URL || SUPABASE_URL);
if (supabaseUrl.protocol !== "https:") throw new Error("Le projet Supabase de l’extension doit utiliser HTTPS.");
// The extension only pairs with this project (extension/policy.mjs validPairing).
await writeFile(join(output, "config.mjs"), `export const APP_URL = ${JSON.stringify(appUrl.href)};\nexport const SUPABASE_URL = ${JSON.stringify(supabaseUrl.origin)};\n`);
const manifest = JSON.parse(await readFile(join(output, "manifest.json"), "utf8"));
manifest.externally_connectable.matches = [`${appUrl.origin}/*`];
const appMatch = `${appUrl.origin}${appUrl.pathname}*`;
manifest.content_scripts[1].matches = [appMatch];
manifest.host_permissions = [manifest.host_permissions[0], `${supabaseUrl.origin}/*`, appMatch];
await writeFile(join(output, "manifest.json"), JSON.stringify(manifest, null, 2));

const quote = value => `'${value.replaceAll("'", "''")}'`;
const archiveRoots = [...files.filter(file => !file.includes("/")), "icons"];
const developmentManifest = JSON.stringify(manifest, null, 2);
delete manifest.key;
await writeFile(join(output, "manifest.json"), JSON.stringify(manifest, null, 2));
try {
  const result = process.platform === "win32"
    ? spawnSync("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", `Compress-Archive -LiteralPath ${archiveRoots.map(file => quote(join(output, file))).join(",")} -DestinationPath ${quote(archive)} -Force`], { stdio: "inherit", windowsHide: true })
    : spawnSync("python3", ["-m", "zipfile", "-c", archive, ...archiveRoots], { cwd: output, stdio: "inherit" });
  if (result.error) throw result.error;
  if (result.status !== 0) throw new Error("Création du ZIP de l’extension impossible.");
} finally { await writeFile(join(output, "manifest.json"), developmentManifest); }
console.log(`Extension prête : ${resolve(archive)}`);
