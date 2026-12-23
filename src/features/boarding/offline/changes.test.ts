// @vitest-environment jsdom
import { afterEach, expect, it, vi } from "vitest";
import { announceManifestChange, subscribeOfflineManifestChanges } from "./changes";

const CHANNEL = "diveday-offline-manifest-changes-v1";

afterEach(() => {
  vi.unstubAllGlobals();
});

it("tells this page which trip changed and why, until it stops listening", () => {
  vi.stubGlobal("BroadcastChannel", undefined);
  const heard = vi.fn();
  const stop = subscribeOfflineManifestChanges(heard);

  announceManifestChange("trip-1", "sync");
  expect(heard.mock.calls).toEqual([["trip-1", { origin: "same-document", reason: "sync" }]]);

  stop();
  announceManifestChange("trip-1", "sync");
  expect(heard).toHaveBeenCalledOnce();
});

it("ignores a page event that names no trip", () => {
  vi.stubGlobal("BroadcastChannel", undefined);
  const heard = vi.fn();
  const stop = subscribeOfflineManifestChanges(heard);

  window.dispatchEvent(new CustomEvent("diveday-offline-manifest-change", { detail: {} }));
  window.dispatchEvent(new Event("diveday-offline-manifest-change"));

  expect(heard).not.toHaveBeenCalled();
  stop();
});

it("hears another page's change, reads an unfamiliar reason as unknown, and skips one with no trip", async () => {
  const heard = vi.fn();
  const stop = subscribeOfflineManifestChanges(heard);
  const otherPage = new BroadcastChannel(CHANNEL);

  otherPage.postMessage({ reason: "sync" });
  otherPage.postMessage({ tripId: "trip-1", sourceId: "another page", reason: "repainted" });
  await vi.waitFor(() => expect(heard).toHaveBeenCalled());

  expect(heard.mock.calls).toEqual([
    ["trip-1", { origin: "other-context-broadcast", reason: "unknown" }],
  ]);
  otherPage.close();
  stop();
});

it("knows its own broadcast from another page's", async () => {
  const heard = vi.fn();
  const stop = subscribeOfflineManifestChanges(heard);

  announceManifestChange("trip-1", "record");
  await vi.waitFor(() => expect(heard).toHaveBeenCalledTimes(2));

  expect(heard.mock.calls.map(([, source]) => source.origin)).toEqual([
    "same-document",
    "same-context-broadcast",
  ]);
  stop();
});
