import assert from "node:assert/strict";
import test from "node:test";
import { MMR_RANKS, mmrRankForRating, mmrRankRange } from "../src/services/mmr-ranks.js";

test("les six rangs couvrent tous les MMR sans trou ni chevauchement", () => {
  assert.deepEqual(MMR_RANKS.map(rank => rank.name), ["Cendre", "Bronze", "Argent", "Or", "Irisé", "Demon"]);
  for (const [rating, expected] of [[0, "Cendre"], [499, "Cendre"], [500, "Bronze"], [699, "Bronze"], [700, "Argent"], [899, "Argent"], [900, "Or"], [1199, "Or"], [1200, "Irisé"], [1599, "Irisé"], [1600, "Demon"], [3000, "Demon"]] as const) {
    assert.equal(mmrRankForRating(rating)?.name, expected);
  }
  assert.equal(mmrRankRange(MMR_RANKS[4]), "1200–1599");
  assert.equal(mmrRankRange(MMR_RANKS[5]), "1600+");
  assert.equal(mmrRankForRating(NaN), null);
  assert.equal(mmrRankForRating(Infinity), null);
});
