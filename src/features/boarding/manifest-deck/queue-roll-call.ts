import {
  appendOfflineRollCall,
  loadOfflineManifest,
  OfflineManifestError,
} from "@/features/boarding/offline";
import type { RollCallCheckpoint } from "@/lib/boarding/manifests";
import type {
  OfflineManifestEnvelope,
  OfflineRollCallEvent,
} from "@/lib/boarding/offline-manifests";
import { offlineCausalContext } from "@/lib/boarding/roll-call-offline-causality";

/** A status plus, on a retraction, the statement it takes back: one decision, never separable. */
export type OfflineStatement = Pick<
  OfflineRollCallEvent,
  "status" | "retractsClientEventId" | "reconcilesEvidence" | "physicalPresenceOnly"
> & { occurredAt?: string };

type Subject = { bookingId: string } | { crewPersonId: string };

/** One roll-call tap queued against the saved copy; the offline Deck and the live Deck's fallback both build it here. */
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

export type PhoneRollCallOutcome =
  | { ok: true; event: OfflineRollCallEvent }
  | { ok: false; reason: "no_copy" | "not_allowed" | "error" };

/** The live Deck's fallback when a tap cannot reach DiveDay: the same event, queued through the same store rules. */
export async function queueRollCallOnPhone({
  tripId,
  checkpoint,
  subject,
  statement,
  note,
  clientEventId,
}: {
  tripId: string;
  checkpoint: RollCallCheckpoint;
  subject: Subject;
  statement: OfflineStatement;
  note?: string;
  /** So a tap whose reply was lost is not a second event. */
  clientEventId?: string;
}): Promise<PhoneRollCallOutcome> {
  try {
    const envelope = await loadOfflineManifest(tripId);
    if (!envelope) return { ok: false, reason: "no_copy" };
    const next = await appendOfflineRollCall(tripId, {
      ...offlineRollCallInput(envelope, subject, statement, checkpoint, note),
      ...(clientEventId ? { clientEventId } : {}),
    });
    const event = next.events.at(-1);
    return event ? { ok: true, event } : { ok: false, reason: "error" };
  } catch (error) {
    if (error instanceof OfflineManifestError) {
      if (error.code === "unavailable") return { ok: false, reason: "no_copy" };
      if (error.code === "not_allowed") return { ok: false, reason: "not_allowed" };
    }
    return { ok: false, reason: "error" };
  }
}
