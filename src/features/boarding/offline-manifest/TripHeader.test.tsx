// @vitest-environment jsdom
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { offlineTripView } from "@/features/boarding/manifest-deck/trip-view";
import { offlineManifestTranslator } from "@/i18n/offline-manifest-messages";
import type { OfflineManifestEnvelope } from "@/lib/boarding/offline-manifests";
import { anOfflineChecklistEvent } from "@/test/offline-manifest";
import { controls, savedCopy, view } from "./section-fixtures.test-support";
import { OfflineTripHeader } from "./TripHeader";

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe("OfflineTripHeader", () => {
  it("draws the header with the departure's title", () => {
    const { container } = render(<OfflineTripHeader view={view()} controls={controls()} />);
    expect(container.textContent).toContain("Two-Tank Reef");
  });

  it("names the shop time zone on the saved time when the live site did not answer", () => {
    const { container } = render(
      <OfflineTripHeader view={view()} controls={{ ...controls(), servedWithoutAnswer: true }} />,
    );
    expect(container.textContent).toMatch(/Saved.*8:00\s*AM\s*(?:EDT|GMT-4|UTC-4)/);
  });

  it("uses the shop's winter offset for a saved timestamp", () => {
    const copy = savedCopy();
    copy.snapshot.savedAt = "2026-01-01T12:00:00.000Z";
    const winter = offlineTripView(copy, "departure");
    if (!winter) throw new Error("the fixture carries a manifest");
    const { container } = render(<OfflineTripHeader view={winter} controls={controls()} />);
    expect(container.textContent).toMatch(/Saved.*7:00\s*AM\s*(?:EST|GMT-5|UTC-5)/);
  });

  it("qualifies saved readiness and note loss when the saved copy has a blocked diver", () => {
    const copy = savedCopy();
    copy.snapshot.manifests[0].divers[0].readiness = { status: "blocked", blockers: [] };
    copy.events = [
      {
        clientEventId: "erased-note-event",
        snapshotId: copy.snapshot.snapshotId,
        snapshotSavedAt: copy.snapshot.savedAt,
        tripId: copy.snapshot.manifests[0].trip.id,
        bookingId: "booking-12345678",
        checkpoint: "departure",
        status: "boarded",
        note: null,
        occurredAt: copy.snapshot.savedAt,
        syncStatus: "applied",
        noteDisposition: "discarded_erasure_cutoff",
      },
    ];
    const noteLossView = offlineTripView(copy, "departure");
    if (!noteLossView) throw new Error("the fixture carries a manifest");
    expect(noteLossView.manifest.divers[0].readiness.status).toBe("blocked");

    const { container } = render(<OfflineTripHeader view={noteLossView} controls={controls()} />);

    expect(container.textContent).toContain("Fresh copy · some notes taken off");
    expect(container.textContent).toContain(
      "The saved manifest is current. Readiness reflects that moment, and we’ll re-check everything once you’re back in signal. Some offline notes were taken off; see below.",
    );
    expect(container.textContent).not.toContain("Everything’s sent.");
    expect(container.textContent).not.toContain("0 waiting to send · 0 need a look");
  });

  it("distinguishes a stale Spanish copy from an expired one", () => {
    const spanish = { ...controls(), t: offlineManifestTranslator("es-ES") };
    const { container, rerender } = render(
      <OfflineTripHeader
        view={{ ...view(), freshness: "stale", expired: false }}
        controls={spanish}
      />,
    );
    expect(container.textContent).toContain("Copia desactualizada");
    rerender(
      <OfflineTripHeader
        view={{ ...view(), freshness: "stale", expired: true }}
        controls={spanish}
      />,
    );
    expect(container.textContent).toMatch(/caducad/i);
  });
});

describe("what the header says about notes and delivery", () => {
  const t = controls().t;

  function withEvents(change: (copy: OfflineManifestEnvelope) => void) {
    const copy = savedCopy();
    change(copy);
    const found = offlineTripView(copy, "departure");
    if (!found) throw new Error("the fixture carries a manifest");
    return found;
  }

  const sent = (copy: OfflineManifestEnvelope, disposition?: "discarded_unverified_snapshot") => ({
    clientEventId: `event-${disposition ?? "plain"}`,
    snapshotId: copy.snapshot.snapshotId,
    snapshotSavedAt: copy.snapshot.savedAt,
    tripId: copy.snapshot.manifests[0].trip.id,
    checkpoint: "departure" as const,
    status: "boarded" as const,
    occurredAt: copy.snapshot.savedAt,
    syncStatus: "applied" as const,
    ...(disposition ? { noteDisposition: disposition } : {}),
  });

  it("names a note taken off a checklist check among ordinary ones", () => {
    const current = withEvents((copy) => {
      copy.events = [{ ...sent(copy), bookingId: "b-priya" }];
      copy.checklistEvents = [
        anOfflineChecklistEvent({
          clientEventId: "event-discarded_unverified_snapshot",
          snapshotId: copy.snapshot.snapshotId,
          snapshotSavedAt: copy.snapshot.savedAt,
          tripId: copy.snapshot.manifests[0].trip.id,
          occurredAt: copy.snapshot.savedAt,
          syncStatus: "applied",
          noteDisposition: "discarded_unverified_snapshot",
          checklistItemId: "item-1",
          status: "checked",
        }),
      ];
    });
    render(<OfflineTripHeader view={{ ...current, freshness: "current" }} controls={controls()} />);
    expect(
      screen.getByText(t("shared.offlineManifest.freshnessPill.currentOnlineWithNoteLoss")),
    ).toBeVisible();
  });

  it("says nothing of notes when every event kept its note, and shows the counts", () => {
    const current = withEvents((copy) => {
      copy.events = [{ ...sent(copy), bookingId: "b-priya" }];
    });
    render(<OfflineTripHeader view={{ ...current, freshness: "current" }} controls={controls()} />);
    expect(screen.getByText(t("shared.offlineManifest.freshnessPill.currentOnline"))).toBeVisible();
    expect(
      screen.getByText(
        t("shared.offlineManifest.single.freshnessBanner", {
          freshnessNote: t("shared.offlineManifest.freshnessCopy.current"),
        }),
      ),
    ).toBeVisible();
    expect(
      screen.getByText(
        t("shared.offlineManifest.single.pendingRejectedCounts", { pending: 0, rejected: 0 }),
      ),
    ).toBeVisible();
  });

  it.each([
    ["one waits to send", { pending: 1, rejected: 0 }],
    ["one needs a look", { pending: 0, rejected: 1 }],
  ])("keeps the counts beside a note loss when %s", (_, counts) => {
    const current = withEvents((copy) => {
      copy.events = [{ ...sent(copy, "discarded_unverified_snapshot"), bookingId: "b-priya" }];
    });
    render(<OfflineTripHeader view={{ ...current, ...counts }} controls={controls()} />);
    expect(
      screen.getByText(t("shared.offlineManifest.single.pendingRejectedCounts", counts)),
    ).toBeVisible();
  });

  it("says DiveDay did not answer in the chip and the banner, over a note loss", () => {
    vi.spyOn(navigator, "onLine", "get").mockReturnValue(true);
    const current = withEvents((copy) => {
      copy.events = [{ ...sent(copy, "discarded_unverified_snapshot"), bookingId: "b-priya" }];
    });
    render(
      <OfflineTripHeader view={current} controls={{ ...controls(), servedWithoutAnswer: true }} />,
    );
    expect(screen.getByText(t("shared.connectivity.unansweredWithCopy"))).toBeVisible();
    expect(screen.getByText(t("shared.offlineManifest.single.unansweredBanner"))).toBeVisible();
    expect(screen.queryByText(/some offline notes were taken off/i)).toBeNull();
  });

  it("names the saved copy on the no-signal chip without claiming DiveDay was asked", () => {
    vi.spyOn(navigator, "onLine", "get").mockReturnValue(false);
    render(<OfflineTripHeader view={view()} controls={controls()} />);
    expect(screen.getByText(t("shared.connectivity.offlineWithCopy"))).toBeVisible();
    expect(screen.queryByText(t("shared.connectivity.unansweredWithCopy"))).toBeNull();
  });
});
