import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { chromium } from "playwright";
import { createServer } from "vite";
import { performanceMatch } from "../dist/tests/fixtures/survivor-mmr.js";

process.env.VITE_HOSTED_APP = "false";
process.env.VITE_SUPABASE_URL = "";
process.env.VITE_SUPABASE_PUBLISHABLE_KEY = "";
const survivorPerks = JSON.parse(await readFile("src/data/generated/survivor-perks.json", "utf8")).slice(0, 4);
const killerPerks = JSON.parse(await readFile("src/data/generated/perks.json", "utf8")).slice(0, 4);
const killer = JSON.parse(await readFile("src/data/generated/killers.json", "utf8"))[0];
const buildMatch = (perks, role, characterName) => ({ ...performanceMatch(role), role, characterName, perkIconUrls: perks.map(p => `https://example.test/perks/${p.icon.split("/").at(-1)}`), perkIconLabels: perks.map(p => p.name.fr ?? p.name.en) });
const matches = [buildMatch(survivorPerks, "survivor", "Jake Park"), buildMatch(killerPerks, "killer", killer.name.fr ?? killer.name.en)];
const snapshot = { updatedAt: "2026-11-30T00:00:00.000Z", statistics: null, matchHistory: matches, importedCount: 2, fetchedCount: 2 };
const server = await createServer({ logLevel: "error", server: { host: "127.0.0.1", port: 0 } });
let browser;
try {
  await server.listen();
  browser = await chromium.launch({ headless: true });
  const page = await browser.newPage({ viewport: { width: 1500, height: 1000 } });
  const errors = [];
  page.on("pageerror", error => errors.push(error.message));
  page.on("pageerror", error => console.error(error.message));
  page.on("requestfailed", request => console.error(request.url(), request.failure()?.errorText));
  await page.route("**/api/statistics/**", route => route.fulfill({ json: route.request().url().endsWith("/status") ? { busy: false, phase: "idle", logs: [] } : snapshot }));
  await page.route("**/__improvements", route => route.fulfill({ contentType: "text/html", body: `<div id="root"></div><script type="module">
    import React from '/node_modules/.vite/deps/react.js';
    import ReactDOM from '/node_modules/.vite/deps/react-dom_client.js';
    import App from '/src/App.tsx';
    import {LeaderboardView} from '/src/features/statistics/LeaderboardView.tsx';
    import {PlayerStatisticsDialog} from '/src/features/statistics/PlayerStatisticsDialog.tsx';
    import {KillerSelector} from '/src/features/killer-selector/KillerSelector.tsx';
    import {survivors} from '/src/app/catalog.ts';
    import {setCloudClient} from '/src/services/cloud-client.ts';
    import '/src/styles.css'; import '/src/mobile.css'; import '/src/features/account/account.css';
    const root=ReactDOM.createRoot(document.getElementById('root')), e=React.createElement;
    const player={user_id:'test',nickname:'Test player',rank:1,mmr:800,rated_matches:15,wins:1,losses:0,mmr_streak:9,win_streak:1};
    const snapshot=${JSON.stringify(snapshot)};
    const rpc=async(name)=>({error:null,data:name==='player_leaderboard'?{total:1,players:[player],killers:['The Trapper']}:name==='player_statistics_page'?{...snapshot,nickname:player.nickname,nextCursor:null}:name==='survivor_popularity'?[{name:'Jake Park',games:3},{name:'Meg Thomas',games:1}]:[]});
    window.qaRender=(screen)=>{
      if(screen==='app'){setCloudClient(null); root.render(e(App));return;}
      setCloudClient({rpc});
      if(screen==='leaderboard') root.render(e(LeaderboardView,{onInspect:()=>window.qaRender('profile')}));
      if(screen==='profile') root.render(e(PlayerStatisticsDialog,{player,onClose:()=>window.qaRender('leaderboard')}));
      if(screen==='selector') { const options={query:'',sortBy:'popularity',direction:'desc',locale:'fr'};root.render(e(KillerSelector,{killers:survivors,side:'survivor',selectedKillerId:null,options,listView:false,filtersVisible:true,onOptionsChange:()=>{},onListViewChange:()=>{},onFiltersVisibleChange:()=>{},onShowInfo:()=>{},onSelect:()=>{}})); }
    };window.qaRender('app');
  </script>` }));
  await page.goto(`http://127.0.0.1:${server.httpServer.address().port}/__improvements`);
  await page.getByRole("heading", { name: "Builds joués", exact: true }).waitFor().catch(async error => { console.error((await page.locator("body").innerText()).slice(0, 2500)); throw error; });
  assert.equal(await page.locator(".played-build-perks img").count(), 4);
  for (const width of [1500, 390]) {
    await page.setViewportSize({ width, height: 1000 });
    await page.screenshot({ path: `.tmp-build-improvements-build-${width}.png` });
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1), "Build page overflows horizontally");
  }
  await page.setViewportSize({ width: 1500, height: 1000 });
  await page.getByRole("button", { name: "Ajouter ce build", exact: true }).click();
  await page.getByRole("heading", { name: "Build Summary", exact: true }).waitFor();
  assert.equal(await page.evaluate(() => JSON.parse(localStorage.getItem("dbd-build-tool.builds")).length), 1);
  await page.getByRole("button", { name: "Passer au mode Survivant", exact: true }).click();
  await page.getByRole("button", { name: "Build", exact: true }).click();
  await page.getByRole("heading", { name: "Builds joués", exact: true }).waitFor();
  await page.getByRole("button", { name: /^Ne plus proposer/ }).click();
  await page.getByRole("heading", { name: "Build Summary", exact: true }).waitFor();
  await page.reload();
  await page.getByRole("heading", { name: "Build Summary", exact: true }).waitFor();
  assert.equal(await page.locator(".played-builds").count(), 0);
  assert.ok(await page.getByText("Ouvrez ChatGPT, Claude ou Gemini", { exact: false }).count());
  await page.evaluate(() => window.qaRender("selector"));
  await page.getByText("75 %", { exact: true }).waitFor();
  assert.match(await page.locator(".killer-card").first().innerText(), /Jake Park/);
  assert.match(await page.locator(".killer-card").first().innerText(), /2,26 m\/s/);
  await page.evaluate(() => window.qaRender("leaderboard"));
  await page.locator(".community-page tbody tr").waitFor();
  assert.deepEqual((await page.locator("thead th").allInnerTexts()).slice(0, 5).map(text => text.replace(/\s+/g, " ").trim()), ["Position", "Rang", "Pseudo", "Build le plus joué", "MMR ?"]);
  assert.equal(await page.locator(".leaderboard-rank .mmr-rank-copy").count(), 0);
  assert.equal(await page.locator("details.mmr-rank-legend").count(), 0);
  await page.getByRole("button", { name: "Comment fonctionne le MMR ?", exact: true }).click();
  const mmrHelp = page.getByRole("dialog", { name: "Comment fonctionne le MMR ?", exact: true });
  await mmrHelp.waitFor();
  assert.ok((await mmrHelp.boundingBox()).width >= 800, "The MMR help window must be wide on desktop");
  assert.ok(await mmrHelp.evaluate(node => node.scrollWidth <= node.clientWidth + 1 && getComputedStyle(node).whiteSpace === "normal"), "The MMR help text must wrap");
  await mmrHelp.getByRole("heading", { name: "Quelles actions prioriser pour obtenir un bon MMR", exact: true }).waitFor();
  await mmrHelp.getByRole("button", { name: "Tueur", exact: true }).click();
  await mmrHelp.getByText("Éliminer le plus de survivants possible", { exact: true }).waitFor();
  await page.keyboard.press("Escape");
  await mmrHelp.waitFor({ state: "hidden" });
  await page.locator(".player-statistics-eye").click();
  const profile = page.locator(".public-player-dialog[open]");
  await profile.waitFor();
  await profile.getByRole("tab", { name: /^Historique/ }).click();
  for (const width of [1500, 390]) {
    await page.setViewportSize({ width, height: 1000 });
    await page.getByRole("button", { name: "Détail MMR", exact: true }).first().click();
    const detail = page.getByRole("dialog", { name: "Détail du calcul MMR", exact: true });
    await detail.waitFor();
    assert.ok(await detail.evaluate(node => node.scrollWidth <= node.clientWidth + 1));
    await page.screenshot({ path: `.tmp-build-improvements-mmr-${width}.png` });
    await detail.getByRole("button", { name: "Fermer le calcul MMR", exact: true }).click();
    await detail.waitFor({ state: "hidden" });
    assert.ok(await profile.isVisible(), "Closing MMR must preserve the player profile");
    await page.getByRole("button", { name: "Détail MMR", exact: true }).first().click();
    await page.keyboard.press("Escape");
    assert.ok(await profile.isVisible(), "Escape must preserve the player profile");
  }
  assert.deepEqual(errors, []);
  console.log("Build add/dismiss/persistence, survivor popularity/speeds, leaderboard, MMR help and nested dialogs verified on desktop/mobile.");
} finally { await browser?.close(); await server.close(); }
