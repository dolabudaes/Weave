import assert from "node:assert/strict";
import { test } from "node:test";
import { formatResearchPost, omitGeneratedBio } from "../apps/expo/components/social/researchCopy.ts";

test("research redactions stay redacted and unrelated bracketed text is preserved", () => {
  const original = "Met [PERSON] near [LOCATION].\n\n[ORGANIZATION] posted [URL]. [NASA]";
  assert.equal(formatResearchPost(original), "Met […] near […].\n\n[…] posted […]. [NASA]");
  assert.ok(original.includes("[ORGANIZATION]"));
});

test("only the demo-generated bio format is hidden", () => {
  assert.equal(omitGeneratedBio("Interests: garden, vegetable gardening.", true), "");
  assert.equal(omitGeneratedBio("Interests: photography.", false), "Interests: photography.");
  assert.equal(omitGeneratedBio("Coffee before the gallery.", true), "Coffee before the gallery.");
});
