import { lockBoardingCertificationEvidence } from "@/db/boarding/boarding-certification-snapshot";
import { publishManifestEvent } from "@/db/boarding/manifest-events";
import type { AppDb } from "@/db/client";
import { flushUrgentCrewNotices, recordCrewNotices } from "@/db/crew-and-boats/crew-notices";
import {
  type CrewWriteRefusal,
  decideCrewAssignmentRequest,
} from "@/db/crew-and-boats/crew-requests";
import { lockCrewSchedule } from "@/db/crew-and-boats/crew-schedule-lock";
import { applyCrewSwap, applyTripCrewChange } from "@/db/trips/trips";

type CrewRequestAnswer = "declined" | "assigned" | "swapped" | "not_assigned";

/**
 * The owner's answer and the crew change an approval makes, saved together: an approval left
 * without its assignment could not be given again, because the ask is no longer open.
 */
export async function answerCrewRequest(
  db: AppDb,
  input: Parameters<typeof decideCrewAssignmentRequest>[1] & { coverPersonId: string | null },
): Promise<
  { ok: true; tripId: string; answer: CrewRequestAnswer } | { ok: false; reason: CrewWriteRefusal }
> {
  const { shopId, now, decidedByPersonId: actorPersonId, coverPersonId } = input;
  const outcome = await db.transaction(async (tx) => {
    await lockBoardingCertificationEvidence(tx, shopId, "boarding");
    await lockCrewSchedule(tx, shopId, "crew");
    const decided = await decideCrewAssignmentRequest(tx, input);
    if (!decided.ok) return decided;
    const { tripId, personId } = decided;
    const answered = (answer: CrewRequestAnswer) => ({ ok: true as const, tripId, answer });
    if (input.decision === "declined") return answered("declined");
    const options = { actorPersonId, requireScheduledShift: true, now };
    if (coverPersonId) {
      const pair = { tripId, onPersonId: personId, offPersonId: coverPersonId };
      const swap = await applyCrewSwap(tx, shopId, pair, options);
      if (swap.ok) return answered(swap.tookPlace ? "swapped" : "assigned");
    } else {
      const change = { operation: "assign" as const, personId };
      const assigned = await applyTripCrewChange(tx, shopId, tripId, change, options);
      if (assigned.ok) return answered("assigned");
    }
    // The asker was approved and is still not aboard: they hear that, not the approval
    // (ADR 20261009-crew-hear-about-their-boats).
    const refused = { shopId, tripId, personId, change: "request_refused" as const, actorPersonId };
    await recordCrewNotices(tx, [refused], now);
    return answered("not_assigned");
  });
  if (!outcome.ok) return outcome;
  if (outcome.answer === "assigned" || outcome.answer === "swapped") {
    await publishManifestEvent(db, shopId, outcome.tripId);
  }
  await flushUrgentCrewNotices(db, { shopId, tripIds: [outcome.tripId], now });
  return outcome;
}
