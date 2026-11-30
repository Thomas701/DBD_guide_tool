import assert from "node:assert/strict";
import test from "node:test";
import { filterConstants, formatConstantValue, gameConstant, groupConstants, type GameConstant } from "../src/data/game-constants.js";
import { GLOBAL_MECHANICS } from "../src/data/global-mechanics.js";

function constant(overrides: Partial<GameConstant>): GameConstant {
  return {
    id: "x", category: "generateurs", subcategory: "Réparation", label: "Charges nécessaires", value: 90, unit: "charges",
    description: null, conditions: null, exceptions: null, reliability: 1, status: "verified", note: null, crossCheck: null,
    confirmedBy: null, previous: 90, keywords: [], origin: { kind: "game", key: "TunableValuesDB::Repair_SecondsToCharge" }, change: "unchanged",
    ...overrides,
  };
}

test("la recherche ignore accents et casse, et accepte les décimales françaises", () => {
  const constants = [
    constant({ id: "a", label: "Génératrice", value: 4.6, unit: "m/s" }),
    constant({ id: "b", label: "Infirmière", keywords: ["The Nurse"], value: 3.85, unit: "m/s", category: "tueurs" }),
  ];
  assert.deepEqual(filterConstants(constants, { query: "GENERATRICE", category: "all", onlyFlagged: false }).map((item) => item.id), ["a"]);
  assert.deepEqual(filterConstants(constants, { query: "3,85", category: "all", onlyFlagged: false }).map((item) => item.id), ["b"]);
  assert.deepEqual(filterConstants(constants, { query: "nurse", category: "all", onlyFlagged: false }).map((item) => item.id), ["b"]);
  assert.deepEqual(filterConstants(constants, { query: "", category: "tueurs", onlyFlagged: false }).map((item) => item.id), ["b"]);
});

test("le filtre « incertaines » garde les conflits et les sources non vérifiées", () => {
  const constants = [constant({ id: "ok" }), constant({ id: "conflict", status: "conflict" }), constant({ id: "wiki", reliability: 5 })];
  assert.deepEqual(filterConstants(constants, { query: "", category: "all", onlyFlagged: true }).map((item) => item.id), ["conflict", "wiki"]);
});

test("le regroupement suit l'ordre des catégories puis des sous-catégories", () => {
  const groups = groupConstants([constant({ id: "1", subcategory: "B" }), constant({ id: "2", subcategory: "A" }), constant({ id: "3", subcategory: "B" })], [{ id: "generateurs", label: "Générateurs", description: "" }, { id: "vide", label: "Vide", description: "" }]);
  assert.equal(groups.length, 1);
  assert.deepEqual(groups[0]!.groups.map((group) => [group.subcategory, group.constants.map((item) => item.id)]), [["B", ["1", "3"]], ["A", ["2"]]]);
});

test("une valeur indisponible est affichée comme telle", () => {
  assert.equal(formatConstantValue({ value: null, unit: "s" }), "Non disponible");
  assert.equal(formatConstantValue({ value: 52.9412, unit: "s" }), "52,941");
});

test("les mécaniques du calculateur proviennent du registre de constantes", () => {
  assert.equal(GLOBAL_MECHANICS.survivor.runSpeed, gameConstant("survivor.run_speed"));
  assert.equal(GLOBAL_MECHANICS.generator.charges, 90);
  assert.ok(Math.abs(GLOBAL_MECHANICS.generator.repairTimes.two - 52.94) < 0.01);
  assert.equal(GLOBAL_MECHANICS.generator.additionalSurvivorEfficiencyPenalty, 15);
  assert.equal(GLOBAL_MECHANICS.generator.damageTime, 1.8);
  assert.equal(GLOBAL_MECHANICS.statuses.unhookEnduranceDuration, 10);
  assert.equal(GLOBAL_MECHANICS.medkits.allyHealingSpeedBonuses.ranger, 50);
  assert.ok(Math.abs(GLOBAL_MECHANICS.healing.medkitSelfCareTime - 24) < 0.01);
  assert.equal(GLOBAL_MECHANICS.killer.bloodlust[2]!.bonus, 0.6);
});
