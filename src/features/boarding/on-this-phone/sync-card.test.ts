import { describe, expect, it } from "vitest";
import { staffTranslator } from "@/i18n/staff-messages";
import {
  anOfflineChecklistEvent,
  anOfflineManifestEnvelope,
  anOfflineRollCallEvent,
} from "@/test/offline-manifest";
import { failureMessage, offlineCopyMessage, queueCounts } from "./sync-card";

const t = staffTranslator("en-US");

describe("queueCounts", () => {
  it("counts nothing for a phone with no copy", () => {
    expect(queueCounts(null)).toEqual({ pending: 0, rejected: 0, cutoff: 0, unverified: 0 });
  });

  it("counts what waits, what was refused, and each kind of removed note", () => {
    const envelope = anOfflineManifestEnvelope({
      events: [
        anOfflineRollCallEvent({ clientEventId: "waits" }),
        anOfflineRollCallEvent({ clientEventId: "waits-too", bookingId: "booking-2" }),
        anOfflineRollCallEvent({ clientEventId: "refused", syncStatus: "rejected" }),
        anOfflineRollCallEvent({
          clientEventId: "cut",
          syncStatus: "applied",
          noteDisposition: "discarded_erasure_cutoff",
        }),
        anOfflineRollCallEvent({
          clientEventId: "cut-too",
          syncStatus: "applied",
          noteDisposition: "discarded_erasure_cutoff",
        }),
      ],
      checklistEvents: [
        anOfflineChecklistEvent({
          syncStatus: "applied",
          noteDisposition: "discarded_unverified_snapshot",
        }),
      ],
    });
    expect(queueCounts(envelope)).toEqual({ pending: 2, rejected: 1, cutoff: 2, unverified: 1 });
  });
});

describe("failureMessage", () => {
  it.each([
    ["shop_changed", ""],
    ["round_superseded", ""],
    ["sync_paused", t("shared.offlineManifest.reconcile.syncPaused")],
    ["sign_in_required", t("trips.offlineManifestManager.reconcileSignIn")],
    ["sync_unreachable", "otherwise"],
  ])("answers %s", (code, words) => {
    expect(failureMessage({ code }, "otherwise", t)).toBe(words);
  });

  it.each([[undefined], [null], ["sync_paused"], [new Error("no code")]])(
    "falls back for %s",
    (error) => {
      expect(failureMessage(error, "otherwise", t)).toBe("otherwise");
    },
  );
});

it("says whether a copy is here while offline", () => {
  expect(offlineCopyMessage(t, anOfflineManifestEnvelope())).toBe(
    t("trips.offlineManifestManager.offlineWithSavedCopy"),
  );
  expect(offlineCopyMessage(t, null)).toBe(t("trips.offlineManifestManager.offlineNoSavedCopy"));
});
