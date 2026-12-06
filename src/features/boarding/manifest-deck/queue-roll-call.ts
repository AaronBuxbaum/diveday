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

/**
 * What one tap queues: a status, plus — on a retraction — the statement it takes
 * back.
 *
 * The two travel together because they are one decision. A `cleared` that does
 * not name its target is a blind newest-wins write against a row that may be
 * "did this diver come back from the dive", and the pair being separable is how
 * one of the four controls below would end up sending the retraction without it.
 */
export type OfflineStatement = Pick<
  OfflineRollCallEvent,
  "status" | "retractsClientEventId" | "reconcilesEvidence" | "physicalPresenceOnly"
> & { occurredAt?: string };

type Subject = { bookingId: string } | { crewPersonId: string };

/**
 * What one roll-call tap queues on this phone, read off the saved copy it was
 * made against. The offline Deck and the live Deck's no-signal fallback build
 * it here, so the meeting day and the observed evidence are chosen one way.
 */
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
    // A saved projection's fallback day is not a captured choice; the server
    // knows whether an absent day means one day or an unknown one.
    meetingDay:
      envelope.snapshot.selectedRollCallMeetingDay ??
      envelope.snapshot.rollCallMeetingDay ??
      savedDay,
    snapshotId: envelope.snapshot.snapshotId,
    snapshotSavedAt: envelope.snapshot.savedAt,
    erasureEpochToken: envelope.snapshot.erasureEpochToken,
    observedEvidenceIds: causal.observedEvidenceIds,
    // The sentence rides the same queued event as the mark: no second write to lose offshore.
    note,
  };
}

export type PhoneRollCallOutcome =
  | { ok: true; event: OfflineRollCallEvent }
  | { ok: false; reason: "no_copy" | "not_allowed" | "error" };

/**
 * The live Deck's fallback when a tap cannot reach DiveDay: the same event,
 * queued against the copy this phone saved, through the same store rules (an
 * expired copy records nothing, a diver who was not ready when it was saved is
 * refused). The "On this phone" sync sends it when signal returns.
 */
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
  /** The id the live attempt carried, so a tap whose reply was lost is not a second event. */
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
