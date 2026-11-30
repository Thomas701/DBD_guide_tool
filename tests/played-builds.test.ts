import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import type { Perk } from "../src/domain/perk.js";
import type { Killer } from "../src/domain/killer.js";
import { findPlayedBuilds, playedBuildKey } from "../src/services/played-builds.js";
import { survivorPopularity } from "../src/services/survivor-popularity.js";
import { selectKillers, DEFAULT_KILLER_OPTIONS } from "../src/services/killer-selector.js";
import { readAppSession } from "../src/services/app-session.js";
import { performanceMatch } from "./fixtures/survivor-mmr.js";

const perks = JSON.parse(readFileSync("src/data/generated/survivor-perks.json", "utf8")).slice(0, 4) as Perk[];
const characters: Killer[] = ["Jake Park", "Meg Thomas"].map((name, i) => ({ id: String(i), name: { fr: name, en: name }, speed: 4, terrorRadius: 0, size: "normal", tier: "D", difficulty: "easy", portrait: null }));
const match = { ...performanceMatch(), perkIconUrls: perks.map(perk => `https://example.test/${perk.icon!.split("/").at(-1)}?v=1`), perkIconLabels: perks.map(perk => perk.name.fr ?? perk.name.en) };

test("played builds resolve icons, ignore perk order and saved or dismissed combinations", () => {
  const reverse = { ...match, id: "reverse", characterName: "Meg Thomas", perkIconUrls: [...match.perkIconUrls].reverse(), perkIconLabels: [] };
  const found = findPlayedBuilds([match, reverse], [], [], "survivor", characters, perks);
  assert.equal(found.length, 1);
  assert.deepEqual(found[0]!.draft.perkIds, perks.map(perk => perk.id));
  assert.equal(findPlayedBuilds([match], [], [found[0]!.key], "survivor", characters, perks).length, 0);
  const saved = { ...found[0]!.draft, id: "saved", side: "survivor" as const, killerId: "1", perkIds: [...perks.map(perk => perk.id)].reverse(), createdAt: "", updatedAt: "" };
  assert.equal(findPlayedBuilds([match], [saved], [], "survivor", characters, perks).length, 0);
  assert.equal(findPlayedBuilds([{ ...match, perkIconUrls: ["unknown", ...match.perkIconUrls.slice(1)], perkIconLabels: [] }], [], [], "survivor", characters, perks).length, 0);
  assert.equal(findPlayedBuilds([{ ...match, perkIconUrls: match.perkIconUrls.slice(1) }], [], [], "survivor", characters, perks).length, 0);
  assert.equal(findPlayedBuilds([match], [], [], "killer", characters, perks).length, 0);
  assert.notEqual(playedBuildKey("killer", "a", ["1", "2", "3", "4"]), playedBuildKey("killer", "b", ["1", "2", "3", "4"]));
});

test("dismissed builds survive session restoration", () => {
  assert.deepEqual(readAppSession(JSON.stringify({ dismissedPlayedBuilds: ["key", 3] }), new Set(), new Set()).dismissedPlayedBuilds, ["key"]);
});

test("global popularity combines aliases, uses all observations and sorts numerically", () => {
  const popularity = survivorPopularity([{ name: "Jake Park", games: 2 }, { name: "0", games: 1 }, { name: "Meg Thomas", games: 6 }, { name: "Unknown", games: 1 }], characters);
  assert.deepEqual(popularity, { "0": 30, "1": 60 });
  assert.deepEqual(selectKillers(characters, { ...DEFAULT_KILLER_OPTIONS, sortBy: "popularity", direction: "desc" }, popularity).map(c => c.id), ["1", "0"]);
  assert.deepEqual(survivorPopularity([], characters), { "0": 0, "1": 0 });
});
