import {
  appendOfflineRollCall,
  loadOfflineManifest,
  OfflineManifestError,
} from "@/features/boarding/offline";
import type { RollCallCheckpoint } from "@/lib/boarding/manifests";
import {
  type OfflineManifestEnvelope,
  type OfflineRollCallEvent,
  sendableOfflineRollCallEvents,
} from "@/lib/boarding/offline-manifests";
import { offlineCausalContext } from "@/lib/boarding/roll-call-offline-causality";

/** A status plus, on a retraction, the statement it takes back: one decision, never separable. */
export type OfflineStatement = Pick<
  OfflineRollCallEvent,
  "status" | "retractsClientEventId" | "reconcilesEvidence" | "physicalPresenceOnly"
> & {
  occurredAt?: string;
  retractsEventId?: string;
};

type Subject = { bookingId: string } | { crewPersonId: string };

/** One roll-call tap queued against the saved copy. */
export function offlineRollCallInput(
  envelope: OfflineManifestEnvelope,
  subject: Subject,
  statement: OfflineStatement,
  checkpoint: RollCallCheckpoint,
  note: string | undefined,
) {
  const causal = offlineCausalContext(envelope.snapshot, envelope.events, subject, checkpoint);
  const displayed = envelope.snapshot.manifests.find((item) => item.checkpoint === checkpoint);
  const savedDay =
    "bookingId" in subject
      ? displayed?.divers.find((item) => item.bookingId === subject.bookingId)?.rollCallContext
          ?.meetingDay
      : displayed?.crew.find((item) => item.id === subject.crewPersonId)?.rollCallContext
          ?.meetingDay;
  return {
    ...subject,
    ...statement,
    checkpoint,
    // A saved projection's fallback day is not a captured choice.
    meetingDay:
      envelope.snapshot.selectedRollCallMeetingDay ??
      envelope.snapshot.rollCallMeetingDay ??
      savedDay,
    snapshotId: envelope.snapshot.snapshotId,
    snapshotSavedAt: envelope.snapshot.savedAt,
    erasureEpochToken: envelope.snapshot.erasureEpochToken,
    observedEvidenceIds: causal.observedEvidenceIds,
    // The note rides the same queued event as the mark.
    note,
  };
}

export function refusedRollCallTaps(events: readonly OfflineRollCallEvent[]): Set<string> {
  return new Set(
    events
      .filter((event) => event.syncStatus === "rejected" || event.reviewRequired)
      .map((event) => event.clientEventId),
  );
}

export type PhoneRollCallOutcome =
  | { ok: true; event: OfflineRollCallEvent; waiting: number }
  | { ok: false; reason: "no_copy" | "blocked" | "error" };

/** Whether the saved copy itself holds this diver as blocked: the one refusal it may name as theirs. */
function blockedInCopy(
  envelope: OfflineManifestEnvelope,
  subject: Subject,
  checkpoint: RollCallCheckpoint,
): boolean {
  if (!("bookingId" in subject)) return false;
  const diver = envelope.snapshot.manifests
    .find((manifest) => manifest.checkpoint === checkpoint)
    ?.divers.find((entry) => entry.bookingId === subject.bookingId);
  return diver !== undefined && diver.readiness.status !== "ready";
}

/** Every live tap is kept here before it is sent (ADR 20261222-one-local-first-deck). */
export async function queueRollCallOnPhone({
  tripId,
  checkpoint,
  subject,
  statement,
  note,
  clientEventId,
  observedEvidenceIds,
  meetingDay,
}: {
  tripId: string;
  checkpoint: RollCallCheckpoint;
  subject: Subject;
  statement: Omit<OfflineStatement, "retractsEventId">;
  note?: string;
  clientEventId: string;
  observedEvidenceIds: string[];
  /** The day the live page sends DiveDay: one id must name one day, whatever day the copy was saved on. */
  meetingDay?: number;
}): Promise<PhoneRollCallOutcome> {
  let envelope: OfflineManifestEnvelope | null = null;
  try {
    envelope = await loadOfflineManifest(tripId);
    if (!envelope) return { ok: false, reason: "no_copy" };
    const next = await appendOfflineRollCall(tripId, {
      ...offlineRollCallInput(envelope, subject, statement, checkpoint, note),
      clientEventId,
      observedEvidenceIds,
      ...(meetingDay === undefined ? {} : { meetingDay }),
    });
    const event = next.events.at(-1);
    return event
      ? { ok: true, event, waiting: sendableOfflineRollCallEvents(next.events).length }
      : { ok: false, reason: "error" };
  } catch (error) {
    if (error instanceof OfflineManifestError) {
      if (error.code === "unavailable") return { ok: false, reason: "no_copy" };
      // A copy saved before this person was on the trip refuses too, and says nothing about them.
      if (error.code === "not_allowed" && envelope && blockedInCopy(envelope, subject, checkpoint))
        return { ok: false, reason: "blocked" };
    }
    return { ok: false, reason: "error" };
  }
}
