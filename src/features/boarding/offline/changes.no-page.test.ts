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

it.each(["dispatchEvent", "addEventListener", "removeEventListener"])(
  "touches no window that lacks %s",
  (missing) => {
    const page: Record<string, unknown> = {
      dispatchEvent: vi.fn(),
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      [missing]: undefined,
    };
    vi.stubGlobal("window", page);

    subscribeOfflineManifestChanges(vi.fn())();
    announceManifestChange("trip-1", "record");

    for (const call of Object.values(page)) if (call) expect(call).not.toHaveBeenCalled();
    vi.unstubAllGlobals();
  },
);
