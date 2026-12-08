import { test } from "node:test";
import assert from "node:assert/strict";
import { localWeekendWindow } from "../apps/expo/features/activities/exploreWindow.ts";

test("the upcoming weekend ends at local midnight on Monday", () => {
  const start = new Date(2026, 11, 10, 12);
  assert.deepEqual(localWeekendWindow(start), {
    from: new Date(2026, 11, 12).toISOString(),
    to: new Date(2026, 11, 14).toISOString(),
  });
});

test("Sunday retains the current weekend across a local clock change", () => {
  process.env.TZ = "America/New_York";
  const { from, to } = localWeekendWindow(new Date(2026, 2, 8, 12));
  assert.equal(from, "2026-03-07T05:00:00.000Z");
  assert.equal(to, "2026-03-09T04:00:00.000Z");
});
