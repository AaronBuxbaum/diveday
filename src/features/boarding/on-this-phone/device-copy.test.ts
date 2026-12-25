import { describe, expect, it, vi } from "vitest";
import { staffTranslator } from "@/i18n/staff-messages";
import { nowMs } from "@/lib/time/clock";
import {
  anOfflineChecklistEvent,
  anOfflineDiver,
  anOfflineManifest,
  anOfflineManifestEnvelope,
  anOfflineRollCallEvent,
  type OfflineEnvelopeOverrides,
} from "@/test/offline-manifest";
import { deviceCopyFacts, removedNoteEntries } from "./device-copy";

vi.mock("@/lib/time/clock", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/time/clock")>()),
  nowMs: () => Date.parse("2026-08-01T12:30:00.000Z"),
  nowDate: () => new Date("2026-08-01T12:30:00.000Z"),
}));

const t = staffTranslator("en-US");
const MINUTE = 60_000;
const at = (offset: number) => new Date(nowMs() + offset).toISOString();
const card = "trips.offlineManifestManager";

function copy(age: number, { snapshot, ...rest }: OfflineEnvelopeOverrides = {}) {
  return anOfflineManifestEnvelope({
    snapshot: { savedAt: at(-age), expiresAt: at(24 * 60 * MINUTE), ...snapshot },
    ...rest,
  });
}

describe("deviceCopyFacts", () => {
  it("has nothing to say about a phone with no copy", () => {
    const facts = deviceCopyFacts(null, true, t);
    expect(facts).toMatchObject({
      pending: 0,
      rejected: 0,
      freshness: null,
      freshnessLabel: null,
      pendingWords: null,
      rejectedWords: null,
      holdsMedicalAlerts: false,
    });
    expect(facts.deckNotice("")).toBeNull();
  });

  it.each([
    ["current", MINUTE, t(`${card}.freshnessCurrent`), null],
    ["aging", 60 * MINUTE, t(`${card}.freshnessAging`), t(`${card}.freshnessAging`)],
    ["stale", 5 * 60 * MINUTE, t(`${card}.freshnessStale`), t(`${card}.freshnessStale`)],
  ] as const)("reads a %s copy", (freshness, age, label, notice) => {
    const facts = deviceCopyFacts(copy(age), false, t);
    expect(facts).toMatchObject({ freshness, freshnessLabel: label });
    expect(facts.deckNotice("")).toBe(notice);
  });

  it("calls a copy expired once its time passed, or when its time cannot be read", () => {
    const expired = { freshness: "stale", freshnessLabel: t(`${card}.freshnessExpired`) };
    expect(deviceCopyFacts(copy(MINUTE), true, t)).toMatchObject(expired);
    const unreadable = copy(MINUTE, { snapshot: { expiresAt: "not a time" } });
    expect(deviceCopyFacts(unreadable, false, t)).toMatchObject(expired);
  });

  it("counts one mark waiting and one refused, and lifts both to the Deck", () => {
    const facts = deviceCopyFacts(
      copy(MINUTE, {
        events: [
          anOfflineRollCallEvent({ clientEventId: "waits" }),
          anOfflineRollCallEvent({ clientEventId: "refused", syncStatus: "rejected" }),
        ],
      }),
      false,
      t,
    );
    const pendingWords = t(`${card}.pendingSummary`, { count: 1 });
    const rejectedWords = t(`${card}.reconcileRejected`, { count: 1 });
    expect(facts).toMatchObject({ pending: 1, rejected: 1, pendingWords, rejectedWords });
    expect(facts.deckNotice("Sign in")).toBe(`${rejectedWords} · ${pendingWords} · Sign in`);
  });

  it("keeps the phone's routine words off the Deck", () => {
    const { deckNotice } = deviceCopyFacts(copy(MINUTE), false, t);
    for (const key of ["checkingDevice", "savingMessage", "reconcileCaughtUp"] as const)
      expect(deckNotice(t(`${card}.${key}`))).toBeNull();
    expect(deckNotice("Sign in")).toBe("Sign in");
  });

  it("holds the medical alerts only when someone saved them and none is missing", () => {
    const savedBy = (personId?: string, ...releases: string[]) =>
      deviceCopyFacts(
        copy(MINUTE, {
          medicalAlertsSavedBy: personId
            ? { personId, name: "Dana", savedAt: at(-MINUTE) }
            : undefined,
          snapshot: {
            manifests: [
              anOfflineManifest({
                divers: releases.map((release) => anOfflineDiver({ medicalAlert: { release } })),
              }),
            ],
          },
        }),
        false,
        t,
      ).holdsMedicalAlerts;
    expect(savedBy(undefined)).toBe(false);
    expect(savedBy("staff-1")).toBe(true);
    expect(savedBy("staff-1", "release-1")).toBe(false);
  });
});

describe("removedNoteEntries", () => {
  const removed = "discarded_erasure_cutoff" as const;
  const entry = (subject: string, checkpoint: string, result: string) =>
    t("shared.offlineManifest.reconcile.noteEntry", { subject, checkpoint, result });
  const words = "shared.offlineManifest.reconcile";

  it("lists nothing without a copy or a removed note", () => {
    expect(removedNoteEntries(null, t)).toEqual([]);
    expect(
      removedNoteEntries(anOfflineManifestEnvelope({ events: [anOfflineRollCallEvent()] }), t),
    ).toEqual([]);
  });

  it("names whose note went, where, and whether the mark was kept", () => {
    const saved = anOfflineManifestEnvelope({
      events: [
        anOfflineRollCallEvent({
          clientEventId: "diver",
          bookingId: "booking-abcdefgh",
          syncStatus: "applied",
          reviewRequired: false,
          noteDisposition: removed,
        }),
        anOfflineRollCallEvent({
          clientEventId: "crew",
          bookingId: undefined,
          crewPersonId: "person-stuvwxyz",
          checkpoint: "after_dive_2",
          syncStatus: "rejected",
          noteDisposition: removed,
        }),
        anOfflineRollCallEvent({
          clientEventId: "review",
          bookingId: "booking-abcdefgh",
          syncStatus: "applied",
          reviewRequired: true,
          noteDisposition: removed,
        }),
      ],
      checklistEvents: [
        anOfflineChecklistEvent({
          clientEventId: "checklist",
          checklistItemId: "item-12345678",
          syncStatus: "applied",
          noteDisposition: removed,
        }),
      ],
    });
    const departure = t("shared.rollCallCheckpoint.departure");
    const diver = t(`${words}.noteDiverReference`, { reference: "abcdefgh" });
    const kept = t(`${words}.noteMarkKept`);
    const needsReview = t(`${words}.noteMarkNeedsReview`);
    expect(removedNoteEntries(saved, t)).toEqual([
      { id: "diver", text: entry(diver, departure, kept) },
      {
        id: "crew",
        text: entry(
          t(`${words}.noteCrewReference`, { reference: "stuvwxyz" }),
          t("shared.rollCallCheckpoint.afterDive", { n: "2" }),
          needsReview,
        ),
      },
      { id: "review", text: entry(diver, departure, needsReview) },
      {
        id: "checklist",
        text: entry(
          t(`${words}.noteChecklistReference`, { reference: "12345678" }),
          t(`${words}.checklistLocation`),
          kept,
        ),
      },
    ]);
  });
});
