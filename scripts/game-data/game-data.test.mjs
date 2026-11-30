import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { BASE_CONSTANTS, CATEGORIES } from "./constants-catalog.mjs";
import { emblemCatalog, killerCatalog } from "./generated-catalogs.mjs";
import { changeStatus, community, derived, game, resolveCatalog } from "./lib/constants.mjs";
import { selectMappingsKey } from "./lib/mappings.mjs";
import { extractMmrScoreData } from "./lib/mmr-score.mjs";
import { renderAssistantMarkdown, renderValuesModule } from "./lib/outputs.mjs";
import { mappingWarning, renderReview } from "./lib/review.mjs";
import { diffSnapshots } from "./lib/snapshot-diff.mjs";
import { extractCharacters, extractNumericProperties, extractTunableOverrides, extractTunableRows, findAmbiguousTableIds, gameObjectPathToPackage, tableIdFromPackage } from "./lib/tunables.mjs";

const tunableTable = (rows) => [{ Type: "DataTable", Name: "TunableValuesDB", Properties: { RowStruct: { ObjectName: "Class'TunableValue'" } }, Rows: rows }];

test("les lignes de TunableValue sont extraites telles quelles, avec leur description", () => {
  const rows = extractTunableRows(tunableTable({ CamperMaxRunSpeed: { Value: 400, Description: " Camper run speed ", IsExportedToBackend: false }, Broken: { Value: "x" } }), "DeadByDaylight/Content/Data/TunableValuesDB");
  assert.deepEqual(rows, [{ table: "TunableValuesDB", package: "DeadByDaylight/Content/Data/TunableValuesDB", row: "CamperMaxRunSpeed", value: 400, description: "Camper run speed", exportedToBackend: false }]);
  assert.deepEqual(extractTunableRows([{ Type: "DataTable", Properties: { RowStruct: { ObjectName: "Class'ItemData'" } }, Rows: { A: { Value: 1 } } }], "x"), []);
});

test("les identifiants de table sont stables et sans ambiguïté", () => {
  assert.equal(tableIdFromPackage("DeadByDaylight/Content/Data/TunableValuesDB"), "TunableValuesDB");
  assert.equal(tableIdFromPackage("DeadByDaylight/Content/Data/Dlc/Kenya/TunableValuesDB"), "Dlc/Kenya/TunableValuesDB");
  assert.equal(tableIdFromPackage("DeadByDaylight/Plugins/DBDCharacters/K04/Content/Data/Game/NurseTunableDB"), "K04/Data/Game/NurseTunableDB");
  assert.equal(tableIdFromPackage("DeadByDaylight/Plugins/Runtime/Bhvr/DBDGameModes/Calamari/Content/Data/Game/TunableOverrides"), "GameMode/Calamari/Data/Game/TunableOverrides");
  assert.equal(tableIdFromPackage("DeadByDaylight/Content/Blueprints/Tunables/DA_DesignTunables"), "Content/Blueprints/Tunables/DA_DesignTunables");
  assert.equal(gameObjectPathToPackage("/Game/Data/Dlc/Kenya/TunableValuesDB.0"), "DeadByDaylight/Content/Data/Dlc/Kenya/TunableValuesDB");
  assert.deepEqual(findAmbiguousTableIds([{ table: "A", package: "p1" }, { table: "A", package: "p2" }, { table: "B", package: "p3" }]), [{ table: "A", packages: ["p1", "p2"] }]);
});

test("les surcharges de mode de jeu sont conservées à part", () => {
  const overrides = extractTunableOverrides([{ Type: "DBDTunableOverrides", Properties: { _overrides: [{ _dataTableRowHandle: { DataTable: { ObjectPath: "/Game/Data/TunableValuesDB.0" }, RowName: "PalletPullUp_SecondsToCharge" }, _overrideValue: 3 }] } }], "DeadByDaylight/Plugins/Runtime/Bhvr/DBDGameModes/Calamari/Content/Data/Game/TunableOverrides");
  assert.deepEqual(overrides.map(({ targetTable, row, value }) => ({ targetTable, row, value })), [{ targetTable: "TunableValuesDB", row: "PalletPullUp_SecondsToCharge", value: 3 }]);
});

test("les propriétés de Blueprint sont aplaties par type de modificateur et par condition", () => {
  const exportsJson = [
    { Type: "BlueprintGeneratedClass", Name: "BP_Medkit_001_C" },
    { Type: "ItemModifier", Name: "ItemModifier2", Properties: { ModifierData: { Conditions: [{ ObjectName: "BlueprintGeneratedClass'PlayerIsHealingOtherWithMedkit_C'" }], Modifiers: [{ Type: { TagName: "GameplayModifierType.ActionSpeed" }, ModifierValue: 0.35 }, { Type: { TagName: "None" }, ModifierValue: 0 }] } } },
    { Type: "Default", Name: "Default__GeneratorDamage_C", Properties: { ExitInteractionTime: 0.6, Owner: { ObjectPath: "/Game/X.1" } } },
  ];
  const rows = Object.fromEntries(extractNumericProperties(exportsJson, "DeadByDaylight/Content/Blueprints/Item").map((row) => [row.row, row.value]));
  assert.equal(rows["ItemModifier2.ModifierData.Modifiers[ActionSpeed].ModifierValue"], 0.35);
  assert.equal(rows["ItemModifier2.ModifierData.Modifiers[1].ModifierValue"], 0);
  assert.equal(rows["When[PlayerIsHealingOtherWithMedkit][ActionSpeed].ModifierValue"], 0.35);
  assert.equal(rows["GeneratorDamage.ExitInteractionTime"], 0.6);
  assert.equal(Object.keys(rows).some((key) => key.includes("Owner")), false, "les références ne sont pas des valeurs");
});

test("les personnages sont associés à leur code interne", () => {
  assert.deepEqual(extractCharacters([{ Rows: { 1: { DebugName: "[K04] The Nurse", CharacterCodename: "Nurse", Role: "EPlayerRole::VE_Slasher" } } }]), [{ code: "K04", name: "The Nurse", codename: "Nurse", role: "EPlayerRole::VE_Slasher" }]);
});

test("le barème MMRScore est décodé à partir des références internes du package", () => {
  const category = [
    { Type: "BlueprintGeneratedClass", Name: "BP_C" },
    { Type: "BP_C", Name: "Default__BP_C", Properties: { _categoryName: "Unbroken", _winThresholdData: { ObjectPath: "/Game/Data/MMRScore/DA_MMRScoreWinThresholdHighWinsScore.0" }, _scoreActions: [{ ObjectPath: "/Game/Data/MMRScore/BP.2" }] } },
    { Type: "MMRScoreAction", Name: "MMRScoreAction_0", Properties: { _actionName: "SurvivorEscape", _actionValueTracker: { ObjectPath: "/Game/Data/MMRScore/BP.3" }, _pointsPerValue: { ObjectPath: "/Game/Data/MMRScore/BP.4" } } },
    { Type: "MMRScoreActionValueTracker_EventTriggerAtLeastOnce", Name: "T", Properties: { _eventTags: ["GameEvent.CamperEscape.ThroughExitGate"] } },
    { Type: "TunableFloatValueStrategy", Name: "S", Properties: { _value: { _dataTableRowHandle: { RowName: "Unbroken_SurvivorEscape_PointsPerValue" } } } },
  ];
  const data = extractMmrScoreData(new Map([
    ["DeadByDaylight/Content/Data/MMRScore/BP_MMRScoreCategory_Survivor_Unbroken", category],
    ["DeadByDaylight/Content/Data/MMRScore/MMRScoreTunableDB", tunableTable({ Unbroken_SurvivorEscape_PointsPerValue: { Value: 125 } })],
    ["DeadByDaylight/Content/Data/MMRScore/DA_MMRScoreWinThresholdHighWinsScore", [{ Type: "MMRScoreWinThresholdData", Name: "DA_MMRScoreWinThresholdHighWinsScore", Properties: { _winThresholds: [{ MinPoints: 100, MaxPoints: 100, WinValue: 4 }] } }]],
  ]));
  assert.equal(data.categories.length, 1);
  assert.equal(data.categories[0].side, "survivor");
  assert.deepEqual(data.categories[0].actions[0].pointsPerValue, { tunableRow: "Unbroken_SurvivorEscape_PointsPerValue", value: 125 });
  assert.deepEqual(data.categories[0].actions[0].trackerParameters._eventTags, ["GameEvent.CamperEscape.ThroughExitGate"]);
  assert.deepEqual(data.winThresholds.DA_MMRScoreWinThresholdHighWinsScore, [{ minPoints: 100, maxPoints: 100, winValue: 4 }]);
});

test("la résolution convertit les unités, calcule les dérivées et signale les liaisons cassées", () => {
  const snapshot = { tunables: [{ table: "T", row: "Speed", value: 460, package: "p", description: "" }, { table: "T", row: "Ratio", value: -0.15, package: "p", description: "" }] };
  const { constants, errors } = resolveCatalog(snapshot, [
    { id: "a", category: "c", subcategory: "s", label: "A", unit: "m/s", source: game("T::Speed", { transform: "cmToM", rawUnit: "cm/s" }) },
    { id: "b", category: "c", subcategory: "s", label: "B", unit: "%", source: game("T::Ratio", { transform: "ratioToPercent" }) },
    { id: "d", category: "c", subcategory: "s", label: "D", unit: "s", source: derived("a × 2", ["a"], (v) => v.a * 2) },
    { id: "e", category: "c", subcategory: "s", label: "E", unit: "s", source: community(1, "wiki") },
    { id: "f", category: "c", subcategory: "s", label: "F", unit: "s", source: game("T::Missing") },
  ]);
  assert.deepEqual(constants.map((entry) => entry.value), [4.6, -15, 9.2, 1, null]);
  assert.equal(constants[0].origin.rawValue, 460);
  assert.deepEqual(constants.map((entry) => entry.reliability), [1, 1, 4, 5, 1]);
  assert.deepEqual(errors, ["f: tunable not found T::Missing"]);
});

test("une valeur arrondie de l'ancien menu n'est pas comptée comme correction", () => {
  assert.equal(changeStatus({ previous: 52.94, value: 52.9412 }), "unchanged");
  assert.equal(changeStatus({ previous: 3.8, value: 3.85 }), "corrected");
  assert.equal(changeStatus({ previous: null, value: 1 }), "added");
});

test("les mappings live sont préférés et un mapping PTB est signalé", () => {
  const index = { "10.2.2": {}, "10.3.0_ptb": {}, latest: {} };
  assert.deepEqual(selectMappingsKey(index, "10.3.0", "Waffle_REL"), { key: "10.3.0_ptb", exact: false });
  assert.deepEqual(selectMappingsKey({ ...index, "10.3.0": {} }, "10.3.0", "Waffle_REL"), { key: "10.3.0", exact: true });
  assert.deepEqual(selectMappingsKey(index, "10.3.0", "Waffle_PTB"), { key: "10.3.0_ptb", exact: true });
  assert.match(mappingWarning({ mappings: "DBD-10.3.0_PTB.usmap", version: "10.3.0", build: "DBD_Waffle_REL_EGS" }), /PTB/);
  assert.equal(mappingWarning({ mappings: "DBD-10.3.0.usmap", version: "10.3.0", build: "DBD_Waffle_REL_EGS" }), "");
});

test("la revue liste les valeurs à valider avant publication", () => {
  const entry = (value) => ({ id: "x", label: "X", value, unit: "s", category: "c", status: "verified", change: "unchanged", origin: { kind: "game", key: "T::X" } });
  const document = { game: { version: "10.4.0" }, constants: [entry(2)] };
  assert.equal(renderReview(document, { game: { version: "10.3.0" }, constants: [entry(1)] }).pending.length, 1);
  assert.equal(renderReview(document, { game: { version: "10.3.0" }, constants: [entry(2)] }).pending.length, 0);
});

test("la comparaison de snapshots détecte ajouts, suppressions et modifications", () => {
  const snapshot = (rows) => ({ tunables: rows.map(([row, value]) => ({ table: "T", row, value })) });
  const diff = diffSnapshots(snapshot([["A", 1], ["B", 2]]), snapshot([["A", 1.5], ["C", 3]]));
  assert.deepEqual(diff, { added: [{ key: "T::C", value: 3 }], removed: [{ key: "T::B", value: 2 }], changed: [{ key: "T::A", before: 1, after: 1.5 }] });
});

test("le catalogue réel se résout sans erreur contre le snapshot minimal qu'il référence", async () => {
  const published = JSON.parse(await readFile(new URL("../../src/data/generated/game-constants.json", import.meta.url), "utf8"));
  // Rebuild a snapshot from the published registry (raw values) to check every binding still matches.
  const rows = published.constants.filter((entry) => entry.origin.kind === "game").map((entry) => {
    const [table, row] = entry.origin.key.split("::");
    return { table, row, value: entry.origin.rawValue, package: entry.origin.package, description: "" };
  });
  const snapshot = { tunables: rows, characters: [], mmrScore: { categories: [], winThresholds: {} } };
  const { constants, errors } = resolveCatalog(snapshot, BASE_CONSTANTS);
  assert.deepEqual(errors, []);
  const byId = new Map(published.constants.map((entry) => [entry.id, entry]));
  for (const entry of constants) assert.deepEqual(entry.value, byId.get(entry.id)?.value, entry.id);
  // Generated sections rebuild the same emblem point rows (thresholds come from the structured data).
  const emblemRows = published.constants.filter((entry) => entry.category === "emblemes" && entry.origin.kind === "game").length;
  assert.equal(emblemCatalog(snapshot).length, emblemRows);
  assert.equal(killerCatalog(snapshot).length, 0, "aucun personnage dans un snapshot sans CharacterDescription");
});

test("le registre publié est cohérent et complet", async () => {
  const published = JSON.parse(await readFile(new URL("../../src/data/generated/game-constants.json", import.meta.url), "utf8"));
  const ids = published.constants.map((entry) => entry.id);
  assert.equal(new Set(ids).size, ids.length, "identifiants uniques");
  const categories = new Set(CATEGORIES.map((category) => category.id));
  for (const entry of published.constants) {
    assert.ok(categories.has(entry.category), `${entry.id}: catégorie inconnue`);
    assert.ok(entry.unit, `${entry.id}: unité manquante`);
    assert.ok(entry.reliability >= 1 && entry.reliability <= 7, `${entry.id}: fiabilité`);
    if (entry.origin.kind === "game") assert.equal(typeof entry.origin.rawValue, "number", `${entry.id}: valeur brute`);
    if (entry.status === "conflict") assert.ok(entry.crossCheck, `${entry.id}: un conflit doit être documenté`);
  }
  assert.ok(published.game.version, "version du jeu");
  // The synchronous values module and the assistant text are generated from the same document.
  // Line endings are normalised: a Windows checkout (core.autocrlf) stores the generated files with CRLF.
  const text = async (path) => (await readFile(new URL(path, import.meta.url), "utf8")).replaceAll("\r\n", "\n");
  assert.equal(renderValuesModule(published), await text("../../src/data/generated/game-constant-values.ts"));
  assert.equal(renderAssistantMarkdown(published), await text("../../src/data/generated/game-constants.md"));
});

test("les données personnalisées du site sont conservées et identifiées comme telles", async () => {
  const published = JSON.parse(await readFile(new URL("../../src/data/generated/game-constants.json", import.meta.url), "utf8"));
  const estimates = published.constants.filter((entry) => entry.category === "estimations");
  assert.ok(estimates.length >= 10);
  assert.ok(estimates.every((entry) => entry.origin.kind === "site"));
});
