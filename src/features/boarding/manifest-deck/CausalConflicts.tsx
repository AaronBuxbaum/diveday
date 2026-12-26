"use client";

import { RollCallEvidencePanel } from "@/components/RollCallEvidencePanel";
import { buttonClass } from "@/components/ui/button";
import { TapButton } from "@/components/ui/TapButton";
import { ROLL_CALL_EVENT_STATUSES } from "@/lib/boarding/roll-call";
import { offlineCausalContext } from "@/lib/boarding/roll-call-offline-causality";
import type { OfflineTripControls } from "./controls";
import { useDeckMutation } from "./DeckFlow";
import type { OfflineTripView } from "./trip-view";

export function hasRollCallConflict(view: OfflineTripView): boolean {
  const conflicted = (subject: { bookingId: string } | { crewPersonId: string }) =>
    offlineCausalContext(view.envelope.snapshot, view.envelope.events, subject, view.checkpoint)
      .conflict;
  return (
    view.manifest.divers.some(({ bookingId }) => conflicted({ bookingId })) ||
    view.manifest.crew.some(({ id }) => conflicted({ crewPersonId: id }))
  );
}

export function RollCallConflicts({
  view,
  controls,
}: {
  view: OfflineTripView;
  controls: OfflineTripControls;
}) {
  const { t, locale } = controls;
  const deck = useDeckMutation();
  const departure = view.checkpoint === "departure";
  const subjects = [
    ...view.manifest.divers.map((row) => ({
      name: row.fullName,
      id: row.bookingId,
      subject: { bookingId: row.bookingId },
    })),
    ...view.manifest.crew.map((row) => ({
      name: row.fullName,
      id: row.id,
      subject: { crewPersonId: row.id },
    })),
  ];
  return subjects.map((row) => {
    const context = offlineCausalContext(
      view.envelope.snapshot,
      view.envelope.events,
      row.subject,
      view.checkpoint,
    );
    return (
      <RollCallEvidencePanel
        key={row.id}
        checkpoint={view.checkpoint}
        context={context}
        locale={locale}
        timeZone={view.envelope.snapshot.shop.timezone}
        personName={row.name}
        t={t}
      >
        {ROLL_CALL_EVENT_STATUSES.map((status) => (
          <TapButton
            key={status}
            className={buttonClass({ variant: "secondary" })}
            disabled={view.expired || controls.busyBooking === row.id}
            onClick={async () => {
              deck?.setBusy(true);
              try {
                const result = await controls.record(row.subject, {
                  status,
                  reconcilesEvidence: true,
                });
                if (typeof result === "object" && result.ok) deck?.saved(row.id, status, result);
              } finally {
                deck?.setBusy(false);
              }
            }}
          >
            {t(
              status === "boarded"
                ? "manifest.conflicts.confirmAboard"
                : status === "cleared"
                  ? "manifest.conflicts.takeBack"
                  : departure
                    ? "manifest.conflicts.confirmAshore"
                    : "manifest.conflicts.confirmMissing",
            )}
          </TapButton>
        ))}
      </RollCallEvidencePanel>
    );
  });
}
