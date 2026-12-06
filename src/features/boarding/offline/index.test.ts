import { describe, expect, it } from "vitest";
import * as door from ".";
import * as changes from "./changes";
import * as queue from "./queue";
import * as review from "./review";
import * as shell from "./shell";
import * as storage from "./storage";

describe("the offline store's door", () => {
  it("publishes each part's own function, not a copy", () => {
    expect(door.subscribeOfflineManifestChanges).toBe(changes.subscribeOfflineManifestChanges);
    expect(door.loadOfflineManifest).toBe(storage.loadOfflineManifest);
    expect(door.wipeOfflineMedicalAlerts).toBe(storage.wipeOfflineMedicalAlerts);
    expect(door.appendOfflineRollCall).toBe(queue.appendOfflineRollCall);
    expect(door.syncOfflineManifest).toBe(queue.syncOfflineManifest);
    expect(door.selectOfflineRollCallDay).toBe(review.selectOfflineRollCallDay);
    expect(door.getActiveOfflineShellVersion).toBe(shell.getActiveOfflineShellVersion);
  });

  it("keeps the queue's internals behind it", () => {
    expect("persistEnvelope" in door).toBe(false);
    expect("withManifestLock" in door).toBe(false);
  });
});
