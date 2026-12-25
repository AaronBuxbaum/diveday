import { afterEach, expect, it, vi } from "vitest";

afterEach(() => vi.resetModules());

const load = () => import("./manifest-read-counter");

it("counts the reads of a manifest under test, and of no other", async () => {
  const counter = await load();
  counter.recordManifestRead("trip-a");
  expect(counter.getManifestReadCount("trip-a")).toBeUndefined();

  counter.resetManifestReadCount("trip-a");
  counter.recordManifestRead("trip-a");
  counter.recordManifestRead("trip-a");
  counter.recordManifestRead("trip-b");
  expect(counter.getManifestReadCount("trip-a")).toBe(2);
  expect(counter.getManifestReadCount("trip-b")).toBeUndefined();

  counter.clearManifestReadCount("trip-a");
  expect(counter.getManifestReadCount("trip-a")).toBeUndefined();
});

it("keeps one count across two bundles of the same worker", async () => {
  const page = await load();
  page.resetManifestReadCount("trip-c");
  vi.resetModules();
  const route = await load();
  route.recordManifestRead("trip-c");
  expect(route).not.toBe(page);
  expect(page.getManifestReadCount("trip-c")).toBe(1);
});
