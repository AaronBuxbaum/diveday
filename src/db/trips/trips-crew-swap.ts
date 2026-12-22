import { and, eq, isNotNull } from "drizzle-orm";
import { lockBoardingCertificationEvidence } from "@/db/boarding/boarding-certification-snapshot";
import { publishManifestEvent } from "@/db/boarding/manifest-events";
import type { AppDb } from "@/db/client";
import { flushUrgentCrewNotices } from "@/db/crew-and-boats/crew-notices";
import { lockCrewSchedule } from "@/db/crew-and-boats/crew-schedule-lock";
import { personRoles, tripAssignments } from "@/db/schema";
import {
  applyTripCrewChange,
  type CrewChangeOptions,
  type TripCrewChange,
  type TripCrewOutcome,
} from "./trips-crew";

class CrewSwapRefused extends Error {
  constructor(readonly outcome: Extract<TripCrewOutcome, { ok: false }>) {
    super("crew swap refused");
  }
}

export async function swapTripCrew(
  db: AppDb,
  shopId: string,
  input: { tripId: string; onPersonId: string; offPersonId: string },
  options: CrewChangeOptions = {},
): Promise<TripCrewOutcome> {
  const { tripId, onPersonId, offPersonId } = input;
  if (onPersonId === offPersonId) return { ok: false, refusal: "refused" };
  try {
    await db.transaction(async (tx) => {
      await lockBoardingCertificationEvidence(tx, shopId, "boarding");
      await lockCrewSchedule(tx, shopId, "crew");
      const change = async (one: TripCrewChange) => {
        const outcome = await applyTripCrewChange(tx, shopId, tripId, one, options);
        if (!outcome.ok) throw new CrewSwapRefused(outcome);
      };
      const roles = await tx
        .select({ role: personRoles.role })
        .from(personRoles)
        .where(eq(personRoles.personId, onPersonId));
      const [stillAskingForCover] = await tx
        .select({ tripRole: tripAssignments.tripRole })
        .from(tripAssignments)
        .where(
          and(
            eq(tripAssignments.shopId, shopId),
            eq(tripAssignments.tripId, tripId),
            eq(tripAssignments.personId, offPersonId),
            isNotNull(tripAssignments.coverAskedAt),
          ),
        )
        .limit(1);
      const job = stillAskingForCover?.tripRole;
      await change({
        operation: "assign",
        personId: onPersonId,
        ...(job && roles.some(({ role }) => role === job) ? { tripRole: job } : {}),
      });
      if (stillAskingForCover) await change({ operation: "unassign", personId: offPersonId });
    });
  } catch (error) {
    if (error instanceof CrewSwapRefused) return error.outcome;
    throw error;
  }
  await publishManifestEvent(db, shopId, tripId);
  await flushUrgentCrewNotices(db, { shopId, tripIds: [tripId], now: options.now });
  return { ok: true };
}
