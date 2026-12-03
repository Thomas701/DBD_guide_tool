/**
 * Browser check of the « Map » tab: catalogue, filters, preview, then (when converted maps exist locally in
 * .data/maps/web) the viewer: loading, 3D / 2D, levels, highlights, object card, settings, controls, mobile layout.
 *
 *   npm run test:map-viewer            (uses the GPU when available: --enable-gpu)
 */
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { chromium } from "playwright";
import { createServer } from "vite";

process.env.VITE_HOSTED_APP = "false";
process.env.VITE_SUPABASE_URL = "";
process.env.VITE_SUPABASE_PUBLISHABLE_KEY = "";
const manifest = JSON.parse(await readFile(new URL("../src/data/generated/maps-manifest.json", import.meta.url), "utf8"));
const available = manifest.maps.find((map) => map.status === "available" && existsSync(new URL(`../.data/maps/web/${map.variants[0].path}scene.json`, import.meta.url)));
const server = await createServer({ server: { host: "127.0.0.1", port: 0, strictPort: false }, logLevel: "error" });
let browser;
try {
  await server.listen();
  browser = await chromium.launch({ headless: true, args: ["--enable-gpu"] });
  const page = await browser.newPage({ viewport: { width: 1500, height: 950 } });
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await page.goto(`http://127.0.0.1:${server.httpServer.address().port}`);
  await page.getByRole("button", { name: /Maps$/ }).click();
  await page.locator(".map-card").first().waitFor();
  assert.equal(await page.locator(".map-card").count(), manifest.maps.length, "Toutes les maps du manifeste sont listées");

  // Search and filters.
  await page.getByRole("searchbox").fill("charbon");
  assert.ok(await page.locator(".map-card").count() >= 1);
  assert.ok((await page.locator(".map-card").allInnerTexts()).every((text) => /charbon/i.test(text)));
  await page.getByRole("searchbox").fill("");
  await page.getByLabel("Seulement les maps consultables").check();
  assert.equal(await page.locator(".map-card").count(), manifest.maps.filter((map) => map.plan || map.status === "available").length);
  await page.getByLabel("Seulement les maps consultables").uncheck();

  if (!available) {
    console.log("Aucune map convertie dans .data/maps/web : vérification du visualiseur ignorée.");
  } else {
    await page.locator(".map-card.status-available").first().click();
    const preview = page.getByRole("dialog");
    await preview.waitFor();
    assert.match(await preview.innerText(), /Casiers/);
    assert.match(await preview.innerText(), /Périmètre de la map/);
    await preview.getByRole("button", { name: "Explorer en 3D" }).click();
    await page.locator(".map-legend").waitFor({ timeout: 120_000 });
    await page.locator(".map-loading").waitFor({ state: "detached", timeout: 120_000 });
    const scene = JSON.parse(await readFile(new URL(`../.data/maps/web/${available.variants[0].path}scene.json`, import.meta.url), "utf8"));
    const generators = scene.objects.filter((object) => object.category === "generator").length;
    assert.match(await page.locator(".map-legend").innerText(), new RegExp(`Générateurs\\s+${generators}`), "Compte des générateurs affiché");

    // Wheel = speed with on-screen feedback, without scrolling the page.
    const canvas = page.locator(".map-viewer-canvas");
    await canvas.hover();
    await page.mouse.wheel(0, -100);
    await page.locator(".map-speed-toast").waitFor();
    assert.equal(await page.evaluate(() => window.scrollY), 0);

    // Keyboard movement only when the viewer has focus; the camera moves.
    await page.locator(".map-viewer-toolbar").getByRole("button", { name: "Paramètres", exact: true }).click();
    await page.getByLabel(/Diagnostics/).check();
    await page.getByRole("button", { name: "Fermer" }).last().click();
    await canvas.focus();
    await page.keyboard.down("KeyW");
    await page.waitForTimeout(1200);
    await page.keyboard.up("KeyW");
    const fps = Number((await page.locator(".map-diagnostics dd").first().innerText()).trim());
    assert.ok(fps > 0, "Diagnostics FPS");
    console.log(`FPS mesurés : ${fps}`);

    // Present / potential: counts "present / possible" and the toggle of unused locations.
    if (scene.potential?.length) {
      const possible = scene.potential.filter((point) => point.category === "generator").length;
      assert.match(await page.locator(".map-legend").innerText(), new RegExp(`Générateurs\\s+${generators}\\s*/\\s*${possible}`), "Comptes présents / possibles");
      await page.getByLabel("Emplacements potentiels inutilisés").check();
      await page.getByLabel("Emplacements potentiels inutilisés").uncheck();
    }

    // Enhanced highlight (aura): real shapes instead of dots, saved in the preferences.
    await page.getByLabel("Surbrillance améliorée (formes réelles)").check();
    await page.getByText("Intensité de l'aura").waitFor();
    assert.equal(await page.evaluate(() => JSON.parse(localStorage.getItem("dbd-build-tool.map-viewer") ?? "{}").highlightStyle), "aura");
    await page.getByLabel("Surbrillance améliorée (formes réelles)").uncheck();

    // Isolation and object card.
    await page.locator(".map-legend li", { hasText: "Générateurs" }).getByRole("button").click();
    assert.equal(await page.locator(".map-legend li.is-hidden").count(), await page.locator(".map-legend li").count() - 1);
    await page.getByRole("button", { name: "Tout afficher" }).click();
    await page.getByRole("button", { name: "2D", exact: true }).click();
    await page.locator(".map-scale").waitFor();
    // Clicking on the projected marker of the first generator opens its card.
    const opened = await page.evaluate(() => document.querySelector(".map-info-card") !== null);
    if (!opened) {
      const box = await canvas.boundingBox();
      for (let attempt = 0; attempt < 40 && !(await page.locator(".map-info-card").count()); attempt += 1) {
        await page.mouse.click(box.x + box.width * (0.3 + (attempt % 8) * 0.06), box.y + box.height * (0.3 + Math.floor(attempt / 8) * 0.1));
      }
    }
    if (await page.locator(".map-info-card").count()) assert.match(await page.locator(".map-info-card").innerText(), /Présent dans cette variante|Point de départ possible|Emplacement potentiel/);

    // Start locations listed; legend drawer (tab at the screen edge) and collapsible category list.
    if (scene.potential?.some((point) => point.category === "survivorSpawn")) assert.match(await page.locator(".map-legend").innerText(), /Apparition des survivants/);
    await page.getByRole("button", { name: "Masquer la liste des objets" }).click();
    await page.getByRole("button", { name: "Afficher la liste des objets" }).click();
    await page.locator(".map-legend").getByRole("button", { name: /Catégories/ }).click();
    assert.equal(await page.locator(".map-legend li").count(), 0, "liste repliée");
    await page.locator(".map-legend").getByRole("button", { name: /Catégories/ }).click();

    // Levels.
    const levels = await page.locator("select").filter({ has: page.locator("option", { hasText: "Tous les niveaux" }) }).locator("option").count();
    assert.equal(levels, scene.levels.length + 1);

    // Strategic analysis (when the variant has navigation data): ruler, loops, anti-hook map, scenario editor.
    if (existsSync(new URL(`../.data/maps/web/${available.variants[0].path}nav.bin`, import.meta.url))) {
      await page.locator(".map-viewer-toolbar").getByRole("button", { name: "Analyse", exact: true }).click();
      const analysis = page.getByRole("region", { name: "Analyse stratégique" });
      await analysis.locator(".map-analysis-body").waitFor({ timeout: 120_000 });
      const box = await canvas.boundingBox();
      await page.mouse.click(box.x + box.width * 0.45, box.y + box.height * 0.5);
      await page.mouse.click(box.x + box.width * 0.55, box.y + box.height * 0.48);
      await analysis.locator(".map-measures dl").first().waitFor({ timeout: 30_000 });
      assert.match(await analysis.locator(".map-measures").innerText(), /Survivant[\s\S]*Tueur/);
      await analysis.getByRole("button", { name: "Survivant", exact: true }).click();
      await analysis.getByRole("button", { name: "Loops", exact: true }).click();
      // The first analysis waits for the occluders (vis.bin) and may restart when the perk database arrives.
      await analysis.locator(".map-analysis-table tbody tr").first().waitFor({ timeout: 120_000 });
      await analysis.getByRole("button", { name: "Anti-crochet", exact: true }).click();
      await analysis.locator(".map-scale-legend").waitFor({ timeout: 120_000 });
      await analysis.getByRole("button", { name: "Scénario", exact: true }).click();
      await analysis.getByText("Mode d'analyse").waitFor();
      await analysis.getByRole("button", { name: "Fermer l'analyse" }).click();
      console.log("Analyse stratégique vérifiée.");
    } else {
      console.log("Pas de données de navigation pour cette variante : vérification de l'analyse ignorée.");
    }

    // Walk mode on the navigation grid (game collisions), then back to flight.
    if (existsSync(new URL(`../.data/maps/web/${available.variants[0].path}nav.bin`, import.meta.url))) {
      await page.getByRole("button", { name: "3D", exact: true }).click();
      await page.locator(".map-viewer-toolbar").getByRole("button", { name: "Marche", exact: true }).click();
      await page.locator(".map-walk-status", { hasText: /Survivant qui court/ }).waitFor({ timeout: 120_000 });
      await canvas.focus();
      await page.keyboard.down("KeyW");
      await page.waitForTimeout(800);
      await page.keyboard.up("KeyW");
      await page.locator(".map-viewer-toolbar").getByRole("button", { name: "Vol", exact: true }).click();
      console.log("Mode marche vérifié.");
    }

    // Seed switch: the other seed is prefetched, the switch reuses the engine.
    if (available.variants.length > 1) {
      await page.waitForTimeout(8000);
      const started = Date.now();
      await page.getByLabel("Variante").selectOption(String(available.variants[1].seed));
      await page.locator(".map-texture-progress", { hasText: "Chargement de la graine" }).waitFor({ state: "detached", timeout: 120_000 });
      console.log(`Changement de graine : ${Date.now() - started} ms`);
      await page.getByLabel("Variante").selectOption(String(available.variants[0].seed));
      await page.locator(".map-texture-progress", { hasText: "Chargement de la graine" }).waitFor({ state: "detached", timeout: 120_000 });
    }

    // Settings: conflict detection and persistence.
    await page.locator(".map-viewer-toolbar").getByRole("button", { name: "Paramètres", exact: true }).click();
    const panel = page.getByRole("region", { name: "Paramètres du visualiseur" });
    await panel.locator("tr", { hasText: "Basculer 2D / 3D" }).locator(".map-binding").first().click();
    await page.keyboard.press("KeyW");
    await panel.getByRole("alert").waitFor();
    assert.match(await panel.getByRole("alert").innerText(), /Conflits/);
    const stored = await page.evaluate(() => JSON.parse(localStorage.getItem("dbd-build-tool.map-viewer") ?? "{}"));
    assert.deepEqual(stored.bindings.toggleView, ["KeyW"]);
    await panel.getByRole("button", { name: "Touches par défaut" }).click();
    assert.equal(await panel.getByRole("alert").count(), 0);

    // Mobile layout: the viewer stays usable.
    await page.setViewportSize({ width: 390, height: 844 });
    await page.waitForTimeout(500);
    assert.ok(await canvas.evaluate((node) => node.clientWidth === 390 || node.clientWidth > 300));
    await page.screenshot({ path: ".tmp-map-viewer-mobile.png" });
    await page.setViewportSize({ width: 1500, height: 950 });
    await page.getByRole("button", { name: "← Maps" }).click();
    await page.getByRole("dialog").waitFor();
  }
  assert.deepEqual(errors, [], `Erreurs JavaScript : ${errors.join(" | ")}`);
  console.log("Onglet Maps vérifié.");
} finally {
  await browser?.close();
  await server.close();
}
