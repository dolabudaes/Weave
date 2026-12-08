import assert from "node:assert/strict";
import test from "node:test";
import { postPreview, representativeInterests } from "../apps/expo/components/social/profileContent.ts";

test("keeps original interest destinations while putting one shared family first", () => {
  const tags = ["Indie concerts", "garden", "vegetable gardening", "home gardening", "home grown produce", "Running"];
  assert.deepEqual(representativeInterests(tags, ["home-grown produce"]), [
    { label: "Gardening", topic: "home-grown produce", shared: true },
    { label: "Indie concerts", topic: "Indie concerts", shared: false },
    { label: "Running", topic: "Running", shared: false },
  ]);
  assert.equal(tags.length, 6);
});

test("keeps short paragraphs and offers expansion for long posts without cutting surrogate pairs", () => {
  assert.deepEqual(postPreview("First line.\nSecond line."), { excerpt: "First line.\nSecond line.", canExpand: false });
  assert.deepEqual(postPreview("One\nTwo\nThree", 100, 2), { excerpt: "One\nTwo…", canExpand: true });
  assert.deepEqual(postPreview("🙂🙂🙂", 2), { excerpt: "🙂🙂…", canExpand: true });
});
