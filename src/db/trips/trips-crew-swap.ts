import { and, eq, isNotNull } from "drizzle-orm";
import { lockBoardingCertificationEvidence } from "@/db/boarding/boarding-certification-snapshot";
import { publishManifestEvent } from "@/db/boarding/manifest-events";
import type { AppDb, AppTransaction } from "@/db/client";
import { flushUrgentCrewNotices } from "@/db/crew-and-boats/crew-notices";
import { lockCrewSchedule } from "@/db/crew-and-boats/crew-schedule-lock";
import { personRoles, tripAssignments } from "@/db/schema";
import { canTakePlaceOf } from "@/lib/crew-and-boats/crew-roles";
import {
  applyTripCrewChange,
  type CrewChangeOptions,
  type TripCrewChange,
  type TripCrewOutcome,
} from "./trips-crew";

class CrewSwapRefused extends Error {
  readonly outcome: Extract<TripCrewOutcome, { ok: false }>;
  constructor(outcome: Extract<TripCrewOutcome, { ok: false }>) {
    super("crew swap refused");
    this.outcome = outcome;
  }
}

export type CrewSwapOutcome =
  | { ok: true; tookPlace: boolean }
  | Extract<TripCrewOutcome, { ok: false }>;

export async function applyCrewSwap(
  within: AppTransaction,
  shopId: string,
  input: { tripId: string; onPersonId: string; offPersonId: string },
  options: CrewChangeOptions = {},
): Promise<CrewSwapOutcome> {
  const { tripId, onPersonId, offPersonId } = input;
  if (onPersonId === offPersonId) return { ok: false, refusal: "refused" };
  try {
    return await within.transaction(async (tx) => {
      await lockBoardingCertificationEvidence(tx, shopId, "boarding");
      await lockCrewSchedule(tx, shopId, "crew");
      const change = async (one: TripCrewChange) => {
        const outcome = await applyTripCrewChange(tx, shopId, tripId, one, options);
        if (!outcome.ok) throw new CrewSwapRefused(outcome);
      };
      const rolesOf = async (personId: string) =>
        (
          await tx
            .select({ role: personRoles.role })
            .from(personRoles)
            .where(eq(personRoles.personId, personId))
        ).map(({ role }) => role);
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
      const shopRoles = await rolesOf(offPersonId);
      const takesPlace =
        stillAskingForCover !== undefined &&
        canTakePlaceOf(
          { tripRole: stillAskingForCover.tripRole, shopRoles },
          await rolesOf(onPersonId),
        );
      const job = takesPlace ? stillAskingForCover.tripRole : null;
      await change({
        operation: "assign",
        personId: onPersonId,
        ...(job ? { tripRole: job } : {}),
      });
      if (takesPlace) await change({ operation: "unassign", personId: offPersonId });
      return { ok: true, tookPlace: takesPlace };
    });
  } catch (error) {
    if (error instanceof CrewSwapRefused) return error.outcome;
    throw error;
  }
}

export async function swapTripCrew(
  db: AppDb,
  shopId: string,
  input: { tripId: string; onPersonId: string; offPersonId: string },
  options: CrewChangeOptions = {},
): Promise<CrewSwapOutcome> {
  const swap = await db.transaction((tx) => applyCrewSwap(tx, shopId, input, options));
  if (!swap.ok) return swap;
  await publishManifestEvent(db, shopId, input.tripId);
  await flushUrgentCrewNotices(db, { shopId, tripIds: [input.tripId], now: options.now });
  return swap;
}
