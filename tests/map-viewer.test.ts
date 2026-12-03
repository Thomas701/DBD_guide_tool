import assert from "node:assert/strict";
import test from "node:test";
import { DEFAULT_MAP_FILTERS, filterMaps, mapDisplayName, realms, searchKey, variantLabel, variantStatRows, type MapEntry, type MapVariantStats } from "../src/services/map-catalog.js";
import {
  approach, assignBinding, bindingConflicts, browserShortcutWarnings, DEFAULT_BINDINGS, DEFAULT_VIEWER_SETTINGS, keyLabel,
  nextAutoQuality, readViewerSettings, stepSpeed, switchLayout,
} from "../src/services/map-viewer-settings.js";

function map(overrides: Partial<MapEntry>): MapEntry {
  return {
    id: "Ind_CoalTower", name: { fr: "Entrepôt de charbon", en: "Coal Tower" }, realm: { fr: "La propriété MacMillan", en: "The MacMillan Estate" },
    sortingIndex: 1, dlc: null, licensed: false, package: "x", thumbnail: null, generationLimits: { hooks: [6, 11], bookShelves: [16, 18] },
    layout: "exterior", multiFloor: false, hasBasement: true, status: "available", variants: [],
    ...overrides,
  };
}

const MAPS = [
  map({}),
  map({ id: "Ind_CoalTower02" }),
  map({ id: "Hti_Manor", name: { fr: "Résidence familiale", en: "Family Residence" }, realm: { fr: "Propriété Yamaoka", en: "Yamaoka Estate" }, layout: "mixed", multiFloor: true }),
  map({ id: "Wal_Level_01", name: { fr: "École primaire Midwich", en: "Midwich Elementary School" }, realm: { fr: "Silent Hill", en: "Silent Hill" }, layout: "interior", multiFloor: true, licensed: true }),
  map({ id: "Swp_Mound", name: { fr: "@#MAP_swamp_III_NAME", en: null }, realm: { fr: "Marais de Backwater", en: null }, layout: null, status: "no-level-package" }),
];

test("recherche sans accents ni casse, en français, en anglais ou par identifiant", () => {
  assert.equal(searchKey("  École Primaire "), "ecole primaire");
  const ids = (query: string) => filterMaps(MAPS, { ...DEFAULT_MAP_FILTERS, query }).map((item) => item.id);
  assert.deepEqual(ids("ecole"), ["Wal_Level_01"]);
  assert.deepEqual(ids("family"), ["Hti_Manor"]);
  assert.deepEqual(ids("coaltower02"), ["Ind_CoalTower02"]);
  assert.deepEqual(ids("macmillan").length, 2);
});

test("filtres royaume, intérieur / extérieur, étages et disponibilité", () => {
  const ids = (filters: Partial<typeof DEFAULT_MAP_FILTERS>) => filterMaps(MAPS, { ...DEFAULT_MAP_FILTERS, ...filters }).map((item) => item.id);
  assert.deepEqual(ids({ realm: "Silent Hill" }), ["Wal_Level_01"]);
  assert.deepEqual(ids({ layout: "interior" }), ["Wal_Level_01"]);
  assert.deepEqual(ids({ floors: "multi" }), ["Hti_Manor", "Wal_Level_01"]);
  assert.deepEqual(ids({ floors: "single" }), ["Ind_CoalTower", "Ind_CoalTower02"]);
  assert.equal(ids({ onlyAvailable: true }).includes("Swp_Mound"), false);
  assert.deepEqual(realms(MAPS), ["La propriété MacMillan", "Marais de Backwater", "Propriété Yamaoka", "Silent Hill"]);
});

test("tri par taille : périmètre moyen des variantes, maps non mesurées à la fin", () => {
  const sized = (id: string, perimeters: number[]) => map({ id, variants: perimeters.map((perimeter, index) => ({ seed: index + 1, stats: { dimensions: { width: null, depth: null, area: null, perimeter } } }) as unknown as MapEntry["variants"][number]) });
  const maps = [sized("A", [400, 600]), sized("B", [300]), sized("C", []), sized("D", [900])];
  const order = (sort: typeof DEFAULT_MAP_FILTERS.sort) => filterMaps(maps, { ...DEFAULT_MAP_FILTERS, sort }).map((item) => item.id);
  assert.deepEqual(order("perimeter-asc"), ["B", "A", "D", "C"]);
  assert.deepEqual(order("perimeter-desc"), ["D", "A", "B", "C"]);
  assert.deepEqual(order("default"), ["A", "B", "C", "D"]);
});

test("noms affichés : clé non traduite remplacée par l'identifiant, versions numérotées", () => {
  assert.equal(mapDisplayName(MAPS[4]!), "Swp_Mound");
  assert.equal(variantLabel(MAPS[0]!, MAPS), "Version 1");
  assert.equal(variantLabel(MAPS[1]!, MAPS), "Version 2");
  assert.equal(variantLabel(MAPS[2]!, MAPS), null);
});

test("tableau de statistiques : valeurs mesurées et absence de valeur inventée", () => {
  const stats: MapVariantStats = {
    counts: { generator: 7, locker: 42 },
    grid: { columns: 6, rows: 8, cellSize: 16, tiles: 43 },
    dimensions: { width: 96, depth: 128, area: 11776, perimeter: 448 },
    generators: { pairs: 21, meanPairwise: 47.7, minPairwise: 25.6, maxPairwise: 82.2, meanNearest: 27.1, meanDistanceToCenter: 32.7 },
    distances: { hatchToNearestGenerator: 13.2, basementToNearestGenerator: null, betweenExitGates: 109.8, pallets: null },
    levels: [],
  };
  const rows = Object.fromEntries(variantStatRows(stats).map((row) => [row.label, row.value]));
  assert.equal(rows["Casiers"], "42");
  assert.equal(rows["Palettes"], "0");
  assert.equal(rows["Périmètre de la map"], "448 m");
  assert.equal(rows["Distance moyenne entre générateurs"], "47,7 m");
  assert.equal(rows["Sous-sol → générateur le plus proche"], "—");
  assert.equal(rows["Distance moyenne entre palettes"], "—");
});

test("paramètres : valeurs par défaut AZERTY et lecture tolérante", () => {
  const defaults = readViewerSettings(null);
  assert.equal(defaults.layout, "azerty");
  assert.deepEqual(defaults.bindings.forward, ["KeyW"], "Z sur un clavier AZERTY");
  assert.deepEqual(defaults.bindings.down, ["ControlLeft"]);
  assert.deepEqual(defaults.bindings.boost, ["ShiftLeft"]);
  assert.deepEqual(defaults.bindings.speedUp, ["WheelUp"]);
  assert.deepEqual(readViewerSettings("{oops"), defaults);
  const stored = readViewerSettings(JSON.stringify({ fov: 500, sensitivity: -3, minSpeed: 10, maxSpeed: 5, speed: 1, quality: "turbo", bindings: { forward: ["KeyI", "NotAKey"], unknown: ["KeyX"] }, colors: { generator: "#ABCDEF", locker: "blue" } }));
  assert.equal(stored.fov, 110);
  assert.equal(stored.sensitivity, 0.1);
  assert.equal(stored.maxSpeed, 10, "la vitesse maximale n'est jamais sous la minimale");
  assert.equal(stored.speed, 10);
  assert.equal(stored.quality, "auto");
  assert.deepEqual(stored.bindings.forward, ["KeyI"]);
  assert.equal(stored.colors.generator, "#abcdef");
  assert.equal(stored.colors.locker, DEFAULT_VIEWER_SETTINGS.colors.locker);
});

test("touches : conflits signalés, affectation, effacement et raccourcis du navigateur", () => {
  const bindings = assignBinding(DEFAULT_BINDINGS.azerty, "toggleView", 0, "KeyW");
  assert.deepEqual(bindingConflicts(bindings).get("KeyW"), ["forward", "toggleView"]);
  assert.equal(bindingConflicts(DEFAULT_BINDINGS.azerty).size, 0);
  assert.equal(bindingConflicts(DEFAULT_BINDINGS.qwerty).size, 0);
  assert.deepEqual(assignBinding(DEFAULT_BINDINGS.azerty, "forward", 1, "ArrowUp").forward, ["KeyW", "ArrowUp"]);
  assert.deepEqual(assignBinding(DEFAULT_BINDINGS.azerty, "forward", 0, null).forward, []);
  assert.deepEqual(browserShortcutWarnings(DEFAULT_BINDINGS.azerty, "azerty"), [], "Ctrl + Z (AZERTY) ne ferme pas l'onglet");
  assert.equal(browserShortcutWarnings({ ...DEFAULT_BINDINGS.qwerty, down: ["ControlLeft"] }, "qwerty").length, 1, "Ctrl + W ferme l'onglet en QWERTY");
});

test("libellés des touches selon la disposition", () => {
  assert.equal(keyLabel("KeyW", "azerty"), "Z");
  assert.equal(keyLabel("KeyA", "azerty"), "Q");
  assert.equal(keyLabel("KeyW", "qwerty"), "W");
  assert.equal(keyLabel("ControlLeft", "azerty"), "Ctrl gauche");
  assert.equal(keyLabel("WheelUp", "qwerty"), "Molette haut");
  assert.equal(keyLabel("KeyW", "qwerty", new Map([["KeyW", "z"]])), "Z", "la carte du navigateur est prioritaire");
  const custom = switchLayout({ ...DEFAULT_VIEWER_SETTINGS, bindings: { ...DEFAULT_BINDINGS.azerty, up: ["KeyE"] } }, "qwerty");
  assert.deepEqual(custom.bindings.up, ["KeyE"], "une touche personnalisée est conservée");
  assert.deepEqual(custom.bindings.down, ["KeyC"], "une touche par défaut suit la nouvelle disposition");
});

test("vitesse : molette par paliers bornés, lissage indépendant du nombre d'images", () => {
  const limits = { minSpeed: 0.5, maxSpeed: 60 };
  assert.equal(stepSpeed(6, 1, limits), 7.2);
  assert.equal(stepSpeed(59, 1, limits), 60);
  assert.equal(stepSpeed(0.5, -1, limits), 0.5);
  // Same elapsed time, different frame rates → same velocity.
  let at30 = 0;
  let at144 = 0;
  for (let frame = 0; frame < 30; frame += 1) at30 = approach(at30, 10, 12, 1 / 30);
  for (let frame = 0; frame < 144; frame += 1) at144 = approach(at144, 10, 12, 1 / 144);
  assert.ok(Math.abs(at30 - at144) < 1e-9);
});

test("qualité automatique : un palier à la fois selon les FPS mesurés", () => {
  assert.equal(nextAutoQuality("high", 30), "medium");
  assert.equal(nextAutoQuality("low", 20), "low");
  assert.equal(nextAutoQuality("medium", 60), "high");
  assert.equal(nextAutoQuality("ultra", 60), "ultra");
  assert.equal(nextAutoQuality("medium", 52), "medium");
});

test("alertes de fiabilité : générateurs manquants et emplacements partiels", async () => {
  const { variantWarnings } = await import("../src/services/map-catalog.js");
  const base: MapVariantStats = { counts: { generator: 7 }, grid: null, dimensions: null, generators: { meanDistanceToCenter: null }, distances: { hatchToNearestGenerator: null, basementToNearestGenerator: null, betweenExitGates: null, pallets: null }, levels: [], potential: { counts: { generator: 19 }, unused: {}, linkedObjects: 97, totalObjects: 99 } };
  assert.deepEqual(variantWarnings(base), []);
  const missing = variantWarnings({ ...base, counts: { generator: 0 }, potential: { counts: { generator: 49 }, unused: {}, linkedObjects: 54, totalObjects: 88 } });
  assert.equal(missing.length, 2);
  assert.match(missing[0]!, /0 générateur .*7.*49 emplacements/);
  assert.match(missing[1]!, /54 des 88/);
});

test("surbrillance améliorée : points par défaut, aura mémorisée, intensité bornée", () => {
  assert.equal(readViewerSettings(null).highlightStyle, "markers");
  const stored = readViewerSettings(JSON.stringify({ highlightStyle: "aura", auraIntensity: 9 }));
  assert.equal(stored.highlightStyle, "aura");
  assert.equal(stored.auraIntensity, 2);
  assert.equal(readViewerSettings(JSON.stringify({ highlightStyle: "glow" })).highlightStyle, "markers");
});
