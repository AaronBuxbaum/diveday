import { describe, expect, it } from "vitest";
import { offlineManifestTranslator } from "@/i18n/offline-manifest-messages";
import {
  anOfflineChecklistEvent,
  anOfflineManifestEnvelope,
  anOfflineRollCallEvent,
} from "@/test/offline-manifest";
import {
  initialListMessage,
  reconciledListMessage,
  reconciledTripMessage,
  selectedTripNoteLossMessage,
  tripNoteLossMessage,
} from "./saved-manifest-messages";
import { envelope } from "./view-fixtures.test-support";

const t = offlineManifestTranslator("en-US");
const lost = { noteDisposition: "discarded_erasure_cutoff" } as const;
const say = (
  key: "allCaughtUp" | "listAllCaughtUp" | "noteRemoved" | "noteMarkKept" | "noteMarkNeedsReview",
) => t(`shared.offlineManifest.reconcile.${key}`);
const waiting = (count: number) => t("shared.offlineManifest.reconcile.pendingWaiting", { count });
const entry = (subject: string, checkpoint: string, result: string) =>
  t("shared.offlineManifest.reconcile.noteEntry", { subject, checkpoint, result });

describe("the notes a sync could not keep", () => {
  it("names each mark by its reference, place and standing", () => {
    const said = tripNoteLossMessage(
      anOfflineManifestEnvelope({
        events: [
          anOfflineRollCallEvent({ bookingId: "booking-12345678", ...lost, syncStatus: "applied" }),
          anOfflineRollCallEvent({
            bookingId: undefined,
            crewPersonId: "person-87654321",
            checkpoint: "after_dive_2",
            syncStatus: "rejected",
            ...lost,
          }),
          anOfflineRollCallEvent({ bookingId: "booking-still-has-note" }),
        ],
        checklistEvents: [
          anOfflineChecklistEvent({
            checklistItemId: "item-11223344",
            syncStatus: "applied",
            ...lost,
          }),
        ],
      }),
      t,
    );
    expect(said.split("\n")).toEqual([
      say("noteRemoved"),
      entry(
        t("shared.offlineManifest.reconcile.noteDiverReference", { reference: "12345678" }),
        t("shared.rollCallCheckpoint.departure"),
        say("noteMarkKept"),
      ),
      entry(
        t("shared.offlineManifest.reconcile.noteCrewReference", { reference: "87654321" }),
        t("shared.rollCallCheckpoint.afterDive", { n: 2 }),
        say("noteMarkNeedsReview"),
      ),
      entry(
        t("shared.offlineManifest.reconcile.noteChecklistReference", { reference: "11223344" }),
        t("shared.offlineManifest.reconcile.checklistLocation"),
        say("noteMarkKept"),
      ),
    ]);
  });

  it("says nothing when every note was kept", () => {
    expect(
      tripNoteLossMessage(anOfflineManifestEnvelope({ events: [anOfflineRollCallEvent()] }), t),
    ).toBe("");
  });

  it("is said only to the shop that owns the copy", () => {
    const copy = envelope("trip-1", "Reef", { events: [anOfflineRollCallEvent(lost)] });
    expect(selectedTripNoteLossMessage(copy, "blue-mantis", t)).toBe(tripNoteLossMessage(copy, t));
    expect(selectedTripNoteLossMessage(copy, null, t)).toBe(tripNoteLossMessage(copy, t));
    expect(selectedTripNoteLossMessage(copy, "reef-raiders", t)).toBe("");
    expect(selectedTripNoteLossMessage(null, "blue-mantis", t)).toBe("");
  });
});

describe("the list's message", () => {
  const mine = envelope("trip-1", "Reef");
  const pending = envelope("trip-2", "Wreck", { events: [anOfflineRollCallEvent()] });
  const rejected = envelope("trip-3", "Wall", {
    events: [anOfflineRollCallEvent({ syncStatus: "rejected" })],
  });
  const foreign = envelope("trip-4", "Cave", {
    shopSlug: "reef-raiders",
    events: [anOfflineRollCallEvent()],
  });

  it("counts the copies this shop may see", () => {
    const count = (n: number) => t("shared.offlineManifest.reconcile.savedCount", { count: n });
    expect(initialListMessage([mine, foreign], t, "blue-mantis")).toBe(count(1));
    expect(initialListMessage([mine, foreign], t)).toBe(count(2));
    expect(initialListMessage([], t)).toBe("");
  });

  it("puts what needs review first, then what waits, then says all is sent", () => {
    expect(reconciledListMessage([mine, pending, rejected], t, "blue-mantis")).toBe(
      t("shared.offlineManifest.reconcile.listPendingRejected", { count: 1 }),
    );
    expect(reconciledListMessage([mine, pending], t, "blue-mantis")).toBe(waiting(1));
    expect(reconciledListMessage([mine], t, "blue-mantis")).toBe(say("listAllCaughtUp"));
  });

  it("does not say all is sent while another shop's marks wait on this phone", () => {
    expect(reconciledListMessage([mine, foreign], t, "blue-mantis")).toBe("");
  });
});

describe("one trip's message", () => {
  const mine = envelope("trip-1", "Reef");

  it("says all is sent only when nothing waits here or elsewhere", () => {
    expect(reconciledTripMessage(mine, t, false)).toBe(say("allCaughtUp"));
    expect(reconciledTripMessage(mine, t, true)).toBe("");
    expect(reconciledTripMessage(mine, t, false, 1)).toBe(waiting(1));
  });

  it("does not say all is sent when a note was lost", () => {
    const copy = envelope("trip-1", "Reef", {
      events: [anOfflineRollCallEvent({ syncStatus: "applied", ...lost })],
    });
    expect(reconciledTripMessage(copy, t, false)).toBe("");
  });

  it("asks for review before counting what waits", () => {
    const copy = envelope("trip-1", "Reef", {
      events: [
        anOfflineRollCallEvent({ syncStatus: "rejected" }),
        anOfflineRollCallEvent({ clientEventId: "event-2" }),
      ],
    });
    expect(reconciledTripMessage(copy, t, false)).toBe(
      t("shared.offlineManifest.reconcile.pendingRejectedSingle", { count: 1 }),
    );
  });
});
