import assert from "node:assert/strict";
import { test } from "node:test";
import { requestWithDeadline } from "../apps/expo/services/api/transport.ts";

function waitForAbort(signal) {
  return new Promise((_, reject) => signal.addEventListener("abort", () => reject(new Error("transport aborted")), { once: true }));
}

test("leaving a screen cancels the request without reporting an outage", async () => {
  const caller = new AbortController();
  const request = requestWithDeadline(waitForAbort, caller.signal, 1000);
  caller.abort();
  await assert.rejects(request, { name: "AbortError" });
});

test("a timed-out request is recoverable with a distinct message", async () => {
  await assert.rejects(requestWithDeadline(waitForAbort, undefined, 4), { name: "WeaveNetworkError", kind: "timeout" });
});

test("an already cancelled request won’t start the transport", async () => {
  const caller = new AbortController();
  caller.abort();
  let sent = false;
  await assert.rejects(requestWithDeadline(async () => { sent = true; }, caller.signal), { name: "AbortError" });
  assert.equal(sent, false);
});

test("a successful request returns its data and transport failures are explainable", async () => {
  assert.equal(await requestWithDeadline(async () => 42), 42);
  await assert.rejects(requestWithDeadline(async () => { throw new Error("OS socket error"); }),
    { name: "WeaveNetworkError", kind: "offline" });
});
