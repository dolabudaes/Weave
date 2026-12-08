import assert from "node:assert/strict";
import { test } from "node:test";
import { interestCoverFrame } from "../apps/expo/features/editorial/interestCoverLayout.ts";

test("the interest cover fits a phone's inner width at 16:9", () => {
  assert.deepEqual(interestCoverFrame(352), { width: 352, height: 198 });
});

test("a wide screen does not enlarge the interest cover beyond 240 points", () => {
  const { width, height } = interestCoverFrame(680);
  assert.equal(height, 240);
  assert.equal(width / height, 16 / 9);
});
