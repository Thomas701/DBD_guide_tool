import assert from "node:assert/strict";
import { chromium } from "playwright";
import { createServer } from "vite";
import { performanceMatch } from "../dist/tests/fixtures/survivor-mmr.js";
import { calculateMmrHistory } from "../dist/src/services/statistics-mmr.js";

process.env.VITE_HOSTED_APP = "false";
process.env.VITE_SUPABASE_URL = "";
process.env.VITE_SUPABASE_PUBLISHABLE_KEY = "";
const server = await createServer({ server: { host: "127.0.0.1", port: 0, strictPort: false }, logLevel: "error" });
let browser;
try {
  await server.listen();
  browser = await chromium.launch({ headless: true });
  const page = await browser.newPage({ viewport: { width: 1500, height: 1000 } });
  const errors = [];
  page.on("pageerror", error => errors.push(error.message));
  const matches = [performanceMatch("dead", 4, false), { ...performanceMatch("escaped", 0, true, false), score: 0 }];
  const expected = calculateMmrHistory(matches);
  await page.route("**/api/statistics/**", route => route.fulfill({ json: route.request().url().endsWith("/status")
    ? { busy: false, phase: "idle", logs: [] }
    : { updatedAt: "2026-01-01T00:00:00.000Z", statistics: null, matchHistory: matches, importedCount: 2, fetchedCount: 2 } }));
  await page.goto(`http://127.0.0.1:${server.httpServer.address().port}`);
  await page.getByRole("button", { name: "Statistique", exact: true }).click();
  await page.getByRole("tab", { name: /^Historique/ }).click();
  await page.locator(".statistics-match-card").first().waitFor();
  for (const event of expected) {
    assert.ok((await page.locator(".statistics-match-mmr").allTextContents()).some(text => text.includes(`${event.before} → ${event.after}`)), "MMR displayed differs from service");
  }
  for (const width of [1500, 1000, 390]) {
    await page.setViewportSize({ width, height: 1000 });
    await page.getByRole("button", { name: "Détail MMR", exact: true }).first().click();
    const dialog = page.getByRole("dialog", { name: "Détail du calcul MMR" });
    await dialog.waitFor({ state: "visible" });
    assert.match(await dialog.innerText(), /20\.00|80\.00/);
    assert.ok(await dialog.getByText(/Emblèmes \(65 %\)/).count());
    assert.ok(await dialog.evaluate(node => node.scrollWidth <= node.clientWidth + 1), "Calculation dialog overflows");
    await page.screenshot({ path: `.tmp-survivor-mmr-${width}.png` });
    await page.keyboard.press("Escape");
    await dialog.waitFor({ state: "hidden" });
  }
  await page.getByRole("tab", { name: "MMR", exact: true }).click();
  assert.equal(await page.locator(".statistics-mmr-current > strong").innerText(), String(expected.at(-1).after));
  assert.equal(await page.locator(".statistics-mmr-current .mmr-rank-badge.provisional").count(), 1);
  await page.locator(".survivor-mmr-explanation summary").click();
  assert.match(await page.locator(".survivor-mmr-explanation").innerText(), /65 %/);
  assert.match(await page.locator(".survivor-mmr-explanation").innerText(), /Irisé \+4/);
  assert.match(await page.locator(".survivor-mmr-explanation").innerText(), /1200/);
  await page.getByLabel("Mode de jeu", { exact: true }).selectOption("2v8-survivor");
  assert.equal(await page.locator(".statistics-mmr-current .rank-unrated").count(), 1);
  assert.deepEqual(errors, []);
  console.log("MMR, détail des contributions, graphiques, explication et dialogue mobile : OK.");
} finally { await browser?.close(); await server.close(); }
