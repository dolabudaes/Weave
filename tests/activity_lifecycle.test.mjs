import assert from "node:assert/strict";
import { test } from "node:test";
import { activityStatus, canFollowUp, followUpDraft, followUpPrompt } from "../apps/expo/features/activities/activityLifecycle.ts";

const now = Date.parse("2026-12-05T12:00:00Z");
const activity = {
  status: "open",
  viewer_status: "joined",
  starts_at: "2026-12-05T10:30:00Z",
  ends_at: "2026-12-05T12:00:00Z",
  title: "Saturday photo walk",
  interest: "Photography",
  location: "Meet at the west garden entrance",
  description: "Bring a camera",
  duration_minutes: 90,
  capacity: 6,
  visibility: "connections",
  approval: "request",
  origin: "noa",
  cover_url: "/activities/1/cover",
  host: { id: 1 },
};

test("an open snapshot expires at its end time", () => {
  assert.equal(activityStatus(activity, now - 1), "open");
  assert.equal(activityStatus(activity, now), "ended");
  assert.equal(activityStatus({ ...activity, status: "cancelled" }, now), "cancelled");
});

test("follow-up is reserved for past real hosts and attendees", () => {
  assert.equal(canFollowUp(activity, now), true);
  assert.equal(canFollowUp({ ...activity, viewer_status: "host" }, now), true);
  assert.equal(canFollowUp({ ...activity, status: "cancelled" }, now), false);
  assert.equal(canFollowUp({ ...activity, is_demo: true }, now), false);
  assert.equal(canFollowUp(activity, now - 1), false);
  for (const viewer_status of ["none", "pending", "declined"]) {
    assert.equal(canFollowUp({ ...activity, viewer_status }, now), false);
  }
});

test("meet again carries forward draft details without the old schedule or cover", () => {
  assert.deepEqual(followUpDraft(activity), {
    title: "Saturday photo walk",
    interest: "Photography",
    location: "Meet at the west garden entrance",
    description: "Bring a camera",
    duration_minutes: 90,
    capacity: 6,
    visibility: "connections",
    approval: "request",
  });
});

test("a Noa draft omits private activity details", () => {
  const outbound = followUpPrompt(activity);
  assert.match(outbound, /Photography/);
  for (const value of [activity.title, activity.location, activity.description]) {
    assert.equal(outbound.includes(value), false);
  }
});
