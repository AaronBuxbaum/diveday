// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  controls,
  savedCopy,
} from "@/features/boarding/offline-manifest/section-fixtures.test-support";
import { staffTranslator } from "@/i18n/staff-messages";
import type { RollCallCausalContext } from "@/lib/boarding/roll-call-causality";
import { RollCallConflicts } from "./CausalConflicts";
import { DeckRollCall } from "./DeckRollCall";
import { offlineTripView } from "./trip-view";

afterEach(cleanup);
const t = staffTranslator("en-US");
const context: RollCallCausalContext = {
  meetingDay: 0,
  conflict: true,
  orderingUnknown: false,
  unknownMeetingDay: false,
  observedEvidenceIds: ["event:aboard", "event:ashore"],
  evidence: [
    {
      id: "event:aboard",
      status: "boarded",
      recordedByName: "Dana",
      occurredAt: "2026-08-01T12:00:00.000Z",
      meetingDay: 0,
      observedEvidenceIds: [],
      note: null,
    },
    {
      id: "event:ashore",
      status: "not_boarded",
      recordedByName: "Lee",
      occurredAt: "2026-08-01T12:01:00.000Z",
      meetingDay: 0,
      observedEvidenceIds: [],
      note: null,
    },
  ],
};

function openReport(differentPersonSelected: boolean) {
  if (differentPersonSelected) {
    fireEvent.click(screen.getByRole("button", { name: t("manifest.deck.find") }));
    fireEvent.click(screen.getByRole("button", { name: "Marcus Reed" }));
    fireEvent.click(screen.getByRole("button", { name: "Needs attention" }));
  } else fireEvent.click(screen.getByRole("button", { name: t("manifest.deck.review") }));
}

describe("Deck reconciliation receipts", () => {
  for (const differentPersonSelected of [false, true]) {
    const start = differentPersonSelected ? "a different person selected" : "no selected person";
    it(`shows the resolved person's receipt with ${start}`, async () => {
      const envelope = savedCopy();
      envelope.snapshot.manifests[0].divers[0].rollCallContext = context;
      const view = offlineTripView(envelope, "departure");
      if (!view) throw new Error("fixture has a departure");
      const ctx = controls();
      const record = vi.fn(async () => ({
        ok: true as const,
        observedAt: "2026-08-01T12:05:00.000Z",
        eventId: "saved-priya",
        pending: true,
      }));
      ctx.record = record;
      const { container } = render(
        <DeckRollCall
          view={view}
          controls={ctx}
          details={null}
          attention={<RollCallConflicts view={view} controls={ctx} />}
        />,
      );
      openReport(differentPersonSelected);
      await act(async () =>
        fireEvent.click(
          screen.getByRole("button", { name: t("manifest.conflicts.confirmAboard") }),
        ),
      );
      expect(record).toHaveBeenCalledExactlyOnceWith(
        { bookingId: "b-priya" },
        { status: "boarded", reconcilesEvidence: true },
      );
      expect(container.querySelector('[data-deck-screen="receipt"]')).toBeTruthy();
      expect(screen.getByRole("heading", { name: "Priya Shah" })).toBeVisible();
      expect(screen.getByText(t("manifest.deck.pendingReceipt"))).toBeVisible();
      expect(screen.getByRole("button", { name: t("manifest.deck.next") })).toBeVisible();
    });
  }
});
