import assert from "node:assert/strict";
import { chromium, devices } from "playwright";
import { createServer } from "vite";

// On the published site, phones are offered to install it as an app (home screen), computers are not; the choice
// "later" or "never" is remembered, and an installed app is never asked again.
process.env.VITE_HOSTED_APP = "true";
process.env.VITE_SUPABASE_URL = "https://dbd-test.supabase.co";
process.env.VITE_SUPABASE_PUBLISHABLE_KEY = "sb_publishable_test_browser_key";
const shots = process.argv[2];
const server = await createServer({ server: { host: "127.0.0.1", port: 0, strictPort: false }, logLevel: "error" });
let browser;
try {
  await server.listen();
  const origin = `http://127.0.0.1:${server.httpServer.address().port}`;
  browser = await chromium.launch({ headless: true });
  const firefoxAndroid = { ...devices["Pixel 7"], userAgent: "Mozilla/5.0 (Android 14; Mobile; rv:140.0) Gecko/140.0 Firefox/140.0" };

  async function open(options, setup) {
    const context = await browser.newContext(options);
    if (setup) await context.addInitScript(setup);
    const page = await context.newPage();
    page.setDefaultTimeout(10_000);
    const errors = [];
    page.on("pageerror", error => errors.push(error.message));
    await page.route("https://dbd-test.supabase.co/**", route => route.fulfill({ status: 200, headers: { "Content-Type": "application/json", "Access-Control-Allow-Origin": "*", "Access-Control-Allow-Headers": "*" }, body: "{}" }));
    await page.goto(origin);
    await page.getByRole("heading", { name: /Connexion|Connectez/ }).first().waitFor().catch(() => undefined);
    return { context, page, errors };
  }
  const dialog = page => page.getByRole("dialog", { name: "Installer l’application" });
  async function capture(page, name) {
    if (!shots) return;
    await dialog(page).evaluate(element => Promise.all(element.getAnimations().map(animation => animation.finished)));
    await page.screenshot({ path: `${shots}/${name}.png` });
  }
  /** Longer than the delay before the window: its absence then means it will not come. */
  const settle = page => page.waitForTimeout(2_000);
  const saved = page => page.evaluate(() => JSON.parse(localStorage.getItem("dbd-build-tool:install-prompt") ?? "null"));
  /** What Chrome sends when the page can be installed; prompt() opens its dialog, here answered at once. */
  const announceInstallable = (page, outcome) => page.evaluate(answer => {
    const event = new Event("beforeinstallprompt", { cancelable: true });
    event.prompt = async () => { window.__installPrompted = true; };
    event.userChoice = Promise.resolve({ outcome: answer, platform: "web" });
    window.dispatchEvent(event);
  }, outcome);

  // A computer: nothing, even when the browser announces that the site can be installed (the top bar has its button).
  {
    const { context, page, errors } = await open({ viewport: { width: 1440, height: 900 } });
    await announceInstallable(page, "accepted");
    await settle(page);
    assert.equal(await dialog(page).count(), 0, "no window on a computer");
    assert.deepEqual(errors, []);
    await context.close();
  }

  // iPhone: Safari cannot install a page itself, the window explains the Share menu; "J’ai compris" waits a week.
  {
    const { context, page, errors } = await open(devices["iPhone 13"]);
    await dialog(page).waitFor();
    await page.getByText("Sur l’écran d’accueil").waitFor();
    assert.equal(await page.getByRole("button", { name: "Installer", exact: true }).count(), 0, "no install button Safari could not honour");
    await capture(page, "install-iphone");
    const box = await dialog(page).boundingBox();
    const viewport = page.viewportSize();
    assert.ok(box.x >= 0 && box.x + box.width <= viewport.width && box.y + box.height <= viewport.height, "window inside the screen");
    await page.getByRole("button", { name: "J’ai compris" }).click();
    await dialog(page).waitFor({ state: "detached" });
    const later = await saved(page);
    assert.ok(later.until > Date.now() + 6 * 24 * 3600_000, "asked again a week later");
    await page.reload();
    await settle(page);
    assert.equal(await dialog(page).count(), 0, "not asked again on the next visit");
    // A week later it is offered again.
    await page.evaluate(() => localStorage.setItem("dbd-build-tool:install-prompt", JSON.stringify({ until: Date.now() - 1 })));
    await page.reload();
    await dialog(page).waitFor();
    // Escape is "later" too.
    await page.keyboard.press("Escape");
    await dialog(page).waitFor({ state: "detached" });
    assert.ok((await saved(page)).until > Date.now());
    assert.deepEqual(errors, []);
    await context.close();
  }

  // Already opened from the home screen: nothing to offer.
  {
    const { context, page } = await open(devices["iPhone 13"], () => Object.defineProperty(Navigator.prototype, "standalone", { get: () => true }));
    await settle(page);
    assert.equal(await dialog(page).count(), 0, "no window inside the installed app");
    await context.close();
  }

  // Android with Chrome: the window waits until Chrome says the site can be installed, then installs it in one tap.
  {
    const { context, page, errors } = await open(devices["Pixel 7"]);
    await settle(page);
    assert.equal(await dialog(page).count(), 0, "nothing while Chrome has not said the site is installable (or it already is)");
    await announceInstallable(page, "accepted");
    await dialog(page).waitFor();
    await capture(page, "install-android");
    await page.getByRole("button", { name: "Installer", exact: true }).click();
    await dialog(page).waitFor({ state: "detached" });
    assert.equal(await page.evaluate(() => window.__installPrompted), true, "Chrome's own installation dialog opened");
    assert.deepEqual(await saved(page), { installed: true });
    await page.reload();
    await announceInstallable(page, "accepted");
    await settle(page);
    assert.equal(await dialog(page).count(), 0, "installed: never asked again");
    assert.deepEqual(errors, []);
    await context.close();
  }

  // Refusing Chrome's dialog waits a week; "Ne plus me le proposer" is final.
  {
    const { context, page, errors } = await open(devices["Pixel 7"]);
    await announceInstallable(page, "dismissed");
    await page.getByRole("button", { name: "Installer", exact: true }).click();
    await dialog(page).waitFor({ state: "detached" });
    assert.ok((await saved(page)).until > Date.now(), "refused in Chrome: asked again later");
    await page.evaluate(() => localStorage.removeItem("dbd-build-tool:install-prompt"));
    await page.reload();
    await announceInstallable(page, "accepted");
    await page.getByRole("button", { name: "Ne plus me le proposer" }).click();
    await dialog(page).waitFor({ state: "detached" });
    assert.deepEqual(await saved(page), { never: true });
    await page.reload();
    await announceInstallable(page, "accepted");
    await settle(page);
    assert.equal(await dialog(page).count(), 0, "never again");
    assert.deepEqual(errors, []);
    await context.close();
  }

  // Android browsers without the installation API (Firefox): the window explains their menu.
  {
    const { context, page, errors } = await open(firefoxAndroid, () => { delete window.onbeforeinstallprompt; delete Window.prototype.onbeforeinstallprompt; });
    await dialog(page).waitFor();
    await page.getByText("Ajouter à l’écran d’accueil").waitFor();
    await capture(page, "install-android-menu");
    assert.deepEqual(errors, []);
    await context.close();
  }

  // The smallest phones: the whole window, buttons included, fits without horizontal scrolling.
  {
    const { context, page } = await open({ ...devices["iPhone SE"], viewport: { width: 320, height: 568 } });
    await dialog(page).waitFor();
    const overflow = await dialog(page).evaluate(element => element.scrollWidth - element.clientWidth);
    assert.equal(overflow, 0, "no horizontal scrolling");
    await page.getByRole("button", { name: "Ne plus me le proposer" }).scrollIntoViewIfNeeded();
    await capture(page, "install-320");
    await context.close();
  }
  console.log("Install prompt verified: phones only, iOS instructions, Android one-tap install, choices remembered.");
} finally {
  await browser?.close();
  await server.close();
}
