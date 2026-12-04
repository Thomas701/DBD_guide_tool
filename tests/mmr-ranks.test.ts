import assert from "node:assert/strict";
import test from "node:test";
import { MMR_RANK_FAMILIES, MMR_RANKS, mmrFamilyRange, mmrFamilyRanks, mmrRankForRating, mmrRankRange } from "../src/services/mmr-ranks.js";

test("les six familles de rangs couvrent tous les MMR sans trou ni chevauchement", () => {
  assert.deepEqual(MMR_RANK_FAMILIES.map(family => family.name), ["Cendre", "Bronze", "Argent", "Or", "Irisé", "Demon"]);
  for (const [rating, expected] of [[0, "Cendre"], [499, "Cendre"], [500, "Bronze"], [699, "Bronze"], [700, "Argent"], [899, "Argent"], [900, "Or"], [1199, "Or"], [1200, "Irisé"], [1599, "Irisé"], [1600, "Demon"], [3000, "Demon"]] as const) {
    assert.equal(mmrRankForRating(rating)?.familyName, expected);
  }
  assert.equal(mmrFamilyRange("iridescent"), "1200–1599");
  assert.equal(mmrFamilyRange("demon"), "1600+");
  assert.equal(mmrRankForRating(NaN), null);
  assert.equal(mmrRankForRating(Infinity), null);
});

test("chaque rang sauf Demon se divise en III, II puis I, du plus bas au plus haut", () => {
  assert.equal(MMR_RANKS.length, 16);
  assert.deepEqual(mmrFamilyRanks("bronze").map(rank => rank.name), ["Bronze III", "Bronze II", "Bronze I"]);
  assert.deepEqual(mmrFamilyRanks("demon").map(rank => [rank.name, rank.division]), [["Demon", null]]);
  for (let index = 1; index < MMR_RANKS.length; index++) assert.ok(MMR_RANKS[index]!.minimum > MMR_RANKS[index - 1]!.minimum);
  for (const [rating, expected] of [[-20, "Cendre III"], [169, "Cendre III"], [170, "Cendre II"], [340, "Cendre I"], [500, "Bronze III"], [569, "Bronze III"], [570, "Bronze II"], [630, "Bronze I"], [699, "Bronze I"],
    [700, "Argent III"], [830, "Argent I"], [999, "Or III"], [1000, "Or II"], [1100, "Or I"], [1329, "Irisé III"], [1330, "Irisé II"], [1470, "Irisé I"], [1599, "Irisé I"], [1600, "Demon"]] as const) {
    assert.equal(mmrRankForRating(rating)?.name, expected, String(rating));
  }
  assert.equal(mmrRankRange(mmrRankForRating(570)!), "570–629");
  assert.equal(mmrRankRange(mmrRankForRating(1500)!), "1470–1599");
  assert.equal(mmrRankRange(mmrRankForRating(1700)!), "1600+");
});
