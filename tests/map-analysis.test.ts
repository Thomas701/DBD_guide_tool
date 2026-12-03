/**
 * Analysis modules with known answers (no game data): perk effects, scenario rules and sharing, lap simulation
 * (Entity window blocking, pallet breaking, Bloodlust), open chase, exact patrol tour, collision profiles.
 */
import assert from "node:assert/strict";
import test from "node:test";
import { gameConstant } from "../src/data/game-constants.js";
import { parseCollisionConfig, resolveCollision, blocksPawn, isWalkableSurface, blocksTrace } from "../src/services/map-analysis/collision-profiles.js";
import { bestTour } from "../src/services/map-analysis/generators.js";
import { bloodlustBonus, openChaseTime, simulateLaps } from "../src/services/map-analysis/loops.js";
import { findPerks, resolveModifiers, type PerkRecord } from "../src/services/map-analysis/perk-modifiers.js";
import { carrierProfile, killerProfile, survivorProfile } from "../src/services/map-analysis/profiles.js";
import { applyScenario, decodeScenario, defaultScenario, effectiveState, encodeScenario, hypotheticalReasons, type NavMeta } from "../src/services/map-analysis/scenario.js";

const INI = `
[/Script/Engine.CollisionProfile]
+DefaultChannelResponses=(Channel=ECC_GameTraceChannel3,DefaultResponse=ECR_Overlap,bTraceType=False,bStaticObject=False,Name="Slasher")
+DefaultChannelResponses=(Channel=ECC_GameTraceChannel18,DefaultResponse=ECR_Ignore,bTraceType=True,bStaticObject=False,Name="Walkable")
+Profiles=(Name="SurvivorPawn",CollisionEnabled=QueryAndPhysics,ObjectTypeName="Pawn",CustomResponses=((Channel="Visibility",Response=ECR_Ignore),(Channel="Slasher")))
+Profiles=(Name="KillerPawn",CollisionEnabled=QueryAndPhysics,ObjectTypeName="Slasher",CustomResponses=((Channel="Slasher")))
+Profiles=(Name="Structure",CollisionEnabled=QueryAndPhysics,ObjectTypeName="WorldStatic",CustomResponses=((Channel="Slasher")),HelpMessage="non walkable")
+Profiles=(Name="Ground",CollisionEnabled=QueryAndPhysics,ObjectTypeName="WorldStatic",CustomResponses=((Channel="Slasher"),(Channel="Walkable")))
+Profiles=(Name="SlasherBlocker",CollisionEnabled=QueryAndPhysics,ObjectTypeName="WorldStatic",CustomResponses=((Channel="Pawn",Response=ECR_Ignore),(Channel="Visibility",Response=ECR_Ignore),(Channel="Slasher")))
+Profiles=(Name="Foliage",CollisionEnabled=QueryAndPhysics,ObjectTypeName="WorldDynamic",CustomResponses=((Channel="Pawn",Response=ECR_Overlap),(Channel="Visibility",Response=ECR_Overlap)))
`;

test("profils de collision : qui bloque qui, sol praticable, visibilité", () => {
  const config = parseCollisionConfig([INI]);
  const get = (profile: string) => resolveCollision(config, { profile })!;
  assert.equal(blocksPawn(config, get("Structure"), "SurvivorPawn"), true);
  assert.equal(blocksPawn(config, get("Structure"), "KillerPawn"), true);
  assert.equal(blocksPawn(config, get("SlasherBlocker"), "SurvivorPawn"), false, "réservé au tueur");
  assert.equal(blocksPawn(config, get("SlasherBlocker"), "KillerPawn"), true);
  assert.equal(blocksPawn(config, get("Foliage"), "SurvivorPawn"), false, "la végétation ne bloque pas");
  assert.equal(isWalkableSurface(config, get("Ground")), true);
  assert.equal(isWalkableSurface(config, get("Structure")), false);
  assert.equal(blocksTrace(get("Structure"), "Visibility"), true);
  assert.equal(blocksTrace(get("Foliage"), "Visibility"), false);
  const custom = resolveCollision(config, { profile: "Custom", enabled: "ECollisionEnabled::NoCollision" })!;
  assert.equal(blocksPawn(config, custom, "SurvivorPawn"), false);
});

test("compétences : multiplicateurs vérifiés, conditions respectées, Effusion lue dans la mécanique", () => {
  const perks: PerkRecord[] = [
    { id: "agitation", side: "killer", name: { fr: "agitation" }, effects: [{ stat: "killer.carry_speed", operation: "multiply", value: 1.18, condition: { type: "carrying_survivor" } }] },
    { id: "iron-grasp", side: "killer", name: { fr: "poigne de fer" }, effects: [{ stat: "hook.wiggle_time", operation: "multiply", value: 1.12, condition: { type: "carrying_survivor" } }] },
    { id: "brutal-strength", side: "killer", name: { fr: "force brute" }, effects: [{ stat: "killer.pallet_break_time", operation: "multiply", value: 1.2 }] },
    { id: "survivor-boil-over", side: "survivor", name: { fr: "Effusion" }, effects: [{ stat: "survivor.mechanic", operation: "apply_status", label: "Chute du porteur : +33 % de votre progression actuelle", detail: "Chute d’au moins 1,25 m ; auras masquées.", condition: { type: "perk_triggered" } }] },
  ];
  const chase = resolveModifiers(perks);
  assert.equal(chase.carrySpeed, 1, "Agitation ne s'applique qu'en portant");
  assert.equal(chase.palletBreakSpeed, 1.2);
  const carrying = resolveModifiers(perks, ["carrying_survivor"]);
  assert.ok(Math.abs(carrying.carrySpeed - 1.18) < 1e-9);
  assert.ok(Math.abs(carrying.wiggleTime - 1.12) < 1e-9);
  assert.deepEqual(carrying.dropProgressBonus, { percent: 33, minHeight: 125 });
  const killer = killerProfile({ code: "k01", label: "test", speed: 4.6 }, { modifiers: chase });
  assert.ok(Math.abs(killer.interactions.palletBreak! - gameConstant("pallet.break_time") / 1.2) < 1e-9, "durée divisée par la vitesse d'action");
  const carrier = carrierProfile({ code: "k01", label: "test", speed: 4.6 }, { modifiers: carrying });
  assert.ok(Math.abs(carrier.speed - gameConstant("killer.carry_speed") * 100 * 1.18) < 1e-6);
  assert.equal(carrier.interactions.windowVault, null, "pas de fenêtre en portant");
  const found = findPerks(["Agitation", "inconnue"], perks);
  assert.deepEqual(found.perks.map((perk) => perk.id), ["agitation"]);
  assert.deepEqual(found.unknown, ["inconnue"]);
});

const META: NavMeta = {
  schemaVersion: 1, mapId: "test", seed: 1,
  grid: { originX: 0, originY: 0, width: 10, height: 10, cellSize: 20 },
  roles: { survivor: { pawnProfile: "SurvivorPawn", radius: 45, height: 160, stepHeight: 45 }, killer: { pawnProfile: "KillerPawn", radius: 50, height: 206, stepHeight: 45 } },
  rules: [],
  dynamicObjects: [
    { id: "p1", objectId: "p1", category: "pallet", path: "", states: { down: { survivor: [5, 6], killer: [5, 6, 7] }, up: { survivor: [1], killer: [1] } } },
    { id: "g1", objectId: "g1", category: "exitGate", path: "", states: { closed: { survivor: [40], killer: [40] } } },
  ],
  links: [
    { id: "p1:survivor", objectId: "p1", category: "pallet", layer: "survivor", from: 4, to: 8, centre: [0, 0, 0], axis: [1, 0], width: 60 },
    { id: "w1:survivor", objectId: "w1", category: "vault", layer: "survivor", from: 10, to: 20, centre: [0, 0, 0], axis: [1, 0], width: 30 },
    { id: "w1:killer", objectId: "w1", category: "vault", layer: "killer", from: 11, to: 21, centre: [0, 0, 0], axis: [1, 0], width: 30 },
  ],
  anchors: { objects: {}, potential: [] },
  stats: { survivor: { nodes: 0, walkableNodes: 0, walkableArea: 0, mainComponentArea: 0, isolatedArea: 0, components: 0, drops: 0, triangles: 0 }, killer: { nodes: 0, walkableNodes: 0, walkableArea: 0, mainComponentArea: 0, isolatedArea: 0, components: 0, drops: 0, triangles: 0 } },
  warnings: [], counts: {},
};

test("scénario : palette tombée = obstacle + saut, porte fermée bloquée, fenêtre bloquée sans lien, modes d'analyse", () => {
  const survivor = survivorProfile();
  const scenario = defaultScenario("test", 1);
  const base = applyScenario(META, "survivor", 50, scenario, survivor);
  assert.equal(base.blocked[40], 1, "porte fermée");
  assert.equal(base.blocked[5], 0, "palette debout : pas d'obstacle");
  assert.equal(base.links.filter((link) => link.kind === "window").length, 2, "fenêtre dans les deux sens");
  const dropped = applyScenario(META, "survivor", 50, { ...scenario, objects: { p1: "dropped", w1: "blocked", g1: "open" } }, survivor);
  assert.equal(dropped.blocked[5], 1);
  assert.equal(dropped.blocked[40], 0, "porte ouverte");
  assert.deepEqual(dropped.links.map((link) => link.kind).sort(), ["pallet-vault", "pallet-vault"]);
  assert.equal(dropped.links[0]!.cost, gameConstant("pallet.fast_vault"));
  const killer = killerProfile({ code: "k01", label: "test", speed: 4.6 });
  const killerLinks = applyScenario(META, "killer", 50, { ...scenario, objects: { p1: "dropped" } }, killer);
  assert.equal(killerLinks.blocked[7], 1);
  assert.equal(effectiveState({ ...scenario, mode: "prudent", objects: { p1: "unknown" } }, { id: "p1", category: "pallet" }), "absent");
  assert.equal(effectiveState({ ...scenario, mode: "favorable", objects: { p1: "unknown" } }, { id: "p1", category: "pallet" }), "available");
});

test("scénario : partage par lien (aller-retour), configurations hypothétiques signalées", () => {
  const scenario = { ...defaultScenario("Ind_CoalTower", 1, "k04"), name: "Été", objects: { "obj-1": "dropped" as const }, mode: "prudent" as const };
  const decoded = decodeScenario(encodeScenario(scenario))!;
  assert.deepEqual(decoded, scenario);
  assert.equal(decodeScenario("not-a-scenario"), null);
  const objects = [1, 2, 3, 4, 5, 6].map((index) => ({ id: `g${index}`, category: "generator", position: [0, 0, 0] }));
  const reasons = hypotheticalReasons(defaultScenario("x", 1), objects, [], { generators: 7 });
  assert.ok(reasons.some((reason) => reason.includes("6 générateur")));
  assert.equal(hypotheticalReasons(defaultScenario("x", 1), [...objects, { id: "g7", category: "generator", position: [0, 0, 0] }], [], { generators: 7 }).length, 0);
});

test("simulation par tours : l'Entité bloque la fenêtre, la palette cassée ne rapporte plus, la Soif de sang accélère", () => {
  const killerSpeed = 460;
  const hitLead = 600 / killerSpeed;
  // Window: big gain per vault but a short lap → 3 vaults within 30 s → blocked → caught.
  const window = simulateLaps({ kind: "window", state: "open", survivorLap: 3, killerLap: 2.6, killerAround: 2.6, killerThrough: 1.7, survivorVault: 0.5, survivorRun: 0.2, killerRun: 0.2 }, 2, hitLead, killerSpeed);
  assert.ok(Number.isFinite(window.time), "fini grâce au blocage par l'Entité");
  assert.ok(window.events.some((event) => event.includes("bloquée")));
  assert.equal(window.crossings, gameConstant("window.vault_limit"));
  // Long lap: vaults more than 10 s apart never reach 3 within 30 s → the Entity never blocks the window
  // (the chase still ends because the killer gains 0.3 s per lap and Bloodlust speeds it up).
  const longLap = simulateLaps({ kind: "window", state: "open", survivorLap: 16, killerLap: 14.5, killerAround: 14.5, killerThrough: 1.7, survivorVault: 0.5, survivorRun: 0.2, killerRun: 0.2 }, 3, hitLead, killerSpeed);
  assert.ok(!longLap.events.some((event) => event.includes("bloquée")));
  assert.ok(longLap.time > window.time, "le long circuit tient plus longtemps");
  // Pallet: the killer breaks it (faster than going around), then the chase ends in the open.
  const pallet = simulateLaps({ kind: "pallet", state: "available", survivorLap: 3, killerLap: 2.6, killerAround: 4, killerThrough: 2.64, survivorVault: 1.1, survivorRun: 0.3, killerRun: 0.25 }, 2, hitLead, killerSpeed);
  assert.ok(pallet.events.some((event) => event.includes("cassée")));
  assert.ok(Number.isFinite(pallet.time));
  assert.equal(bloodlustBonus(0), 0);
  assert.equal(bloodlustBonus(gameConstant("killer.bloodlust.tier1")), gameConstant("killer.bloodlust.bonus_1") * 100);
  // Open chase: lead 8 m, killer 4.6 vs survivor 4.0 m/s, lunge 6 m → (8 − 6) / 0.6 ≈ 3.33 s.
  const open = openChaseTime(800 / killerSpeed, hitLead, 400, killerSpeed);
  assert.ok(Math.abs(open - 200 / 60) < 0.01, `${open}`);
});

test("patrouille : circuit exact (Held-Karp) sur un carré, plus court que l'ordre naïf", () => {
  // Square A(0,0) B(10,0) C(10,10) D(0,10), listed as A, C, B, D: the optimal tour goes round the square (40).
  const points = [[0, 0], [10, 10], [10, 0], [0, 10]] as const;
  const times = points.map((a) => points.map((b) => Math.hypot(a[0] - b[0], a[1] - b[1])));
  const order = bestTour(times, null);
  const cost = order.reduce((sum, from, index) => sum + times[from]![order[(index + 1) % order.length]!]!, 0);
  assert.ok(Math.abs(cost - 40) < 1e-9, `${cost}`);
  assert.equal(new Set(order).size, 4);
});
