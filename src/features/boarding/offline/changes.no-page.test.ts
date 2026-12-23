// @vitest-environment node
import { expect, it, vi } from "vitest";
import { announceManifestChange, subscribeOfflineManifestChanges } from "./changes";

it("listens for nothing where there is no page", () => {
  const heard = vi.fn();
  const stop = subscribeOfflineManifestChanges(heard);
  announceManifestChange("trip-1", "record");
  stop();
  expect(heard).not.toHaveBeenCalled();
});
