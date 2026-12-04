/**
 * Browser check of the public 2D plan viewer (« Maps » → « Voir le plan 2D »): loading, seed change (keyboard,
 * input, random), drawn pixels, categories, potential locations (right click), heat maps (flames, far from the hooks),
 * playable completion, marker size, measure tool, mobile layout.
 *
 *   npm run test:map-plan [-- --screenshots <directory>]
 *
 * Uses the plans published in public/map-plans (scripts/maps/publish-plans.mjs); skipped when there is none.
 */
import assert from "node:assert/strict";
import { mkdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { chromium } from "playwright";
import { createServer } from "vite";

process.env.VITE_HOSTED_APP = "false";
process.env.VITE_SUPABASE_URL = "";
process.env.VITE_SUPABASE_PUBLISHABLE_KEY = "";
const screenshotIndex = process.argv.indexOf("--screenshots");
const screenshots = screenshotIndex > 0 ? process.argv[screenshotIndex + 1] : null;
const manifest = JSON.parse(await readFile(new URL("../src/data/generated/maps-manifest.json", import.meta.url), "utf8"));
const target = manifest.maps.find((map) => map.plan);
if (!target) {
  console.log("Aucun plan publié dans public/map-plans : vérification ignorée.");
  process.exit(0);
}
const plan = JSON.parse(await readFile(new URL(`../public/map-plans/${target.id}/plan.json`, import.meta.url), "utf8"));
if (screenshots) await mkdir(screenshots, { recursive: true });

const server = await createServer({ server: { host: "127.0.0.1", port: 0, strictPort: false }, logLevel: "error" });
let browser;
try {
  await server.listen();
  browser = await chromium.launch({ headless: true });
  const page = await browser.newPage({ viewport: { width: 1500, height: 950 } });
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  // The local API of the app is not started here: its refused connections are expected.
  page.on("console", (message) => { if (message.type() === "error" && !/ERR_CONNECTION_REFUSED/.test(message.text())) errors.push(message.text()); });
  await page.goto(`http://127.0.0.1:${server.httpServer.address().port}`);
  await page.getByRole("button", { name: /Maps$/ }).click();
  await page.locator(".map-card").first().waitFor();
  // Map icons are published with the site (public/map-thumbnails).
  await page.locator(".map-card-image.loaded img").first().waitFor({ timeout: 30_000 });
  assert.match(await page.locator(".map-card-image img").first().getAttribute("src"), /map-thumbnails\//);
  await page.getByRole("searchbox").fill(target.id);
  assert.match(await page.locator(".map-card").first().innerText(), /Plan 2D/);
  await page.locator(".map-card").first().click();
  const preview = page.getByRole("dialog");
  await preview.waitFor();
  // Preview: the plan button sits next to the title; no footer, no seed choice, no warning.
  assert.equal(await preview.locator("header .primary-button", { hasText: "Voir le plan 2D" }).count(), 1);
  assert.equal(await preview.locator("footer, .secondary-button, select, .map-warning, .map-plan-summary").count(), 0);
  if (screenshots) await page.screenshot({ path: join(screenshots, "preview.png") });
  await preview.getByRole("button", { name: "Voir le plan 2D" }).click();

  const legend = page.locator(".map-plan .map-legend");
  await legend.getByText(`Graine ${plan.seeds[0].seed} ·`).waitFor({ timeout: 60_000 });
  const canvas = page.locator(".map-plan .map-viewer-canvas");
  await page.waitForFunction(() => document.querySelector(".map-plan-seed input")?.value !== "");
  const painted = () => page.evaluate(() => {
    const element = document.querySelector(".map-plan .map-viewer-canvas");
    const context = element.getContext("2d");
    const { data } = context.getImageData(0, 0, element.width, element.height);
    let colored = 0;
    const seen = new Set();
    for (let index = 0; index < data.length; index += 4 * 37) {
      if (data[index] !== 11 || data[index + 1] !== 14 || data[index + 2] !== 17) colored += 1;
      seen.add(`${data[index] >> 4},${data[index + 1] >> 4},${data[index + 2] >> 4}`);
    }
    return { colored, colors: seen.size };
  });
  await page.waitForTimeout(300);
  const first = await painted();
  assert.ok(first.colored > 1000 && first.colors > 20, `Le plan est dessiné (${JSON.stringify(first)})`);
  if (screenshots) await page.screenshot({ path: join(screenshots, "plan-desktop.png") });

  // Generators: 7 in the playable version, as in the legend.
  assert.match(await legend.innerText(), /Générateurs\s+7\s*\//, "7 générateurs dans la version jouable");
  assert.equal(await page.getByLabel("Version jouable (7 générateurs)").count(), 0);

  // Next seed with the keyboard: near-instant.
  await canvas.click({ position: { x: 700, y: 400 } });
  const started = Date.now();
  await page.keyboard.press("ArrowRight");
  await legend.getByText(`Graine ${plan.seeds[1].seed} ·`).waitFor();
  const elapsed = Date.now() - started;
  assert.ok(elapsed < 1500, `Changement de graine en ${elapsed} ms`);
  console.log(`Changement de graine : ${elapsed} ms`);
  // Seed typed in the input.
  const wanted = plan.seeds[Math.min(41, plan.seeds.length - 1)].seed;
  await page.locator(".map-plan-seed input").fill(String(wanted));
  await legend.getByText(`Graine ${wanted} ·`).waitFor();
  await page.getByRole("button", { name: "Au hasard" }).click();

  // A seed completed by the tool: always shown with its 7 generators.
  const completed = plan.seeds.find((seed) => seed.add?.length);
  if (completed) {
    await page.locator(".map-plan-seed input").fill(String(completed.seed));
    await legend.getByText(`Graine ${completed.seed} ·`).waitFor();
    assert.match(await legend.innerText(), /ajouté/);
    assert.match(await legend.innerText(), /Générateurs\s+7\s*\//);
  }

  // Potential locations of one category: right click on its legend entry, a second right click hides them.
  const generators = legend.locator("li", { hasText: "Générateurs" });
  await page.waitForTimeout(300);
  const before = await painted();
  await generators.locator("label").click({ button: "right" });
  await generators.getByText("possibles").waitFor();
  await page.waitForTimeout(300);
  assert.notDeepEqual(await painted(), before, "Les emplacements possibles des générateurs sont dessinés");
  await page.getByLabel("Apparition des survivants").check();
  if (screenshots) await page.screenshot({ path: join(screenshots, "plan-potential.png") });
  await generators.locator("label").click({ button: "right" });
  assert.equal(await generators.getByText("possibles").count(), 0);

  // Heat maps: one flame at a time; the "far from the hooks" map is computed in the background.
  const flame = (label) => page.getByRole("button", { name: `Carte de chaleur : ${label}` });
  await flame("Générateurs").click();
  await legend.getByText("Carte de chaleur · Générateurs").waitFor();
  await flame("Trappe").click();
  assert.equal(await flame("Générateurs").getAttribute("aria-pressed"), "false");
  assert.equal(await flame("Trappe").getAttribute("aria-pressed"), "true");
  if (screenshots) await page.screenshot({ path: join(screenshots, "plan-heat.png") });
  const hooks = page.getByLabel("Meilleurs endroits où tomber (loin des crochets)");
  await hooks.check();
  assert.equal(await flame("Trappe").getAttribute("aria-pressed"), "false");
  await legend.getByText(/Distance moyenne jusqu'au crochet le plus proche/).waitFor({ timeout: 30_000 });
  if (screenshots) await page.screenshot({ path: join(screenshots, "plan-hooks.png") });
  await hooks.uncheck();
  await page.getByRole("button", { name: "Tout masquer" }).click();
  await page.getByRole("button", { name: "Tout afficher" }).click();

  // Zoom with the wheel does not scroll the page; measure tool.
  await canvas.hover({ position: { x: 700, y: 450 } });
  await page.mouse.wheel(0, -400);
  assert.equal(await page.evaluate(() => window.scrollY), 0);
  await page.mouse.wheel(0, -400);
  if (screenshots) await page.screenshot({ path: join(screenshots, "plan-zoom.png") });
  await page.getByLabel("Taille des repères").fill("2");
  await page.getByRole("button", { name: "Mesurer" }).click();
  await canvas.click({ position: { x: 600, y: 450 } });
  await canvas.click({ position: { x: 800, y: 450 } });
  if (screenshots) await page.screenshot({ path: join(screenshots, "plan-zoom-measure.png") });
  await page.keyboard.press("Escape");
  await page.getByRole("button", { name: "Ajuster" }).click();

  // Mobile layout: the seed controls stay reachable.
  await page.setViewportSize({ width: 390, height: 800 });
  await page.waitForTimeout(200);
  assert.ok(await page.getByRole("button", { name: "Graine suivante" }).isVisible());
  if (screenshots) await page.screenshot({ path: join(screenshots, "plan-mobile.png") });

  await page.getByRole("button", { name: "← Maps" }).click();
  await page.getByRole("dialog").waitFor();
  assert.deepEqual(errors, []);
  console.log(`Plan 2D vérifié sur ${target.id} (${plan.seeds.length} graines).`);
} finally {
  await browser?.close();
  await server.close();
}
