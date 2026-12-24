import { and, eq } from "drizzle-orm";
import type { DbExecutor } from "@/db/client";
import { bookings, tripAssignments } from "@/db/schema/index";
import type { TripManifest } from "@/lib/boarding/manifest-types";
import { signRollCallWitness } from "@/lib/boarding/offline-roll-call-witness";
import type { RollCallCausalContext } from "@/lib/boarding/roll-call-causality";

/** `signRollCallWitness` refuses a longer frontier. */
const LONGEST_FRONTIER = 200;

type Assignment = { assignmentGeneration?: number; originalPersonId?: string };

export async function readRosterAssignments(
  db: DbExecutor,
  shopId: string,
  tripId: string,
): Promise<{ seats: Map<string, Assignment>; crew: Map<string, Assignment> }> {
  const seats = await db
    .select({ id: bookings.id, generation: bookings.offlineAssignmentGeneration })
    .from(bookings)
    .where(and(eq(bookings.shopId, shopId), eq(bookings.tripId, tripId)));
  const crew = await db
    .select({
      personId: tripAssignments.personId,
      incarnation: tripAssignments.offlineIncarnation,
    })
    .from(tripAssignments)
    .where(eq(tripAssignments.tripId, tripId));
  return {
    seats: new Map(seats.map(({ id, generation }) => [id, { assignmentGeneration: generation }])),
    crew: new Map(
      crew.map(({ personId, incarnation }) => [
        personId,
        { assignmentGeneration: 0, originalPersonId: incarnation },
      ]),
    ),
  };
}

/** Proof of what this roster showed for one person, or null where nothing could check it later. */
export function rosterWitness(
  copy: Pick<
    Parameters<typeof signRollCallWitness>[0],
    "shopId" | "tripId" | "snapshotId" | "checkpoint" | "meetingDay" | "meetingGeneration"
  >,
  subject: { subjectKind: "seat" | "crew"; subjectId: string } & Assignment,
  context: RollCallCausalContext | undefined,
): string | null {
  const { assignmentGeneration } = subject;
  if (
    assignmentGeneration === undefined ||
    !context ||
    context.unknownMeetingDay ||
    context.meetingDay !== copy.meetingDay ||
    context.observedEvidenceIds.length > LONGEST_FRONTIER
  )
    return null;
  return signRollCallWitness({
    ...copy,
    ...subject,
    assignmentGeneration,
    frontier: context.observedEvidenceIds,
  });
}

/** Every person's proof at every checkpoint, keyed the way a device looks one up. */
export function rollCallWitnessesOf(
  copy: Omit<Parameters<typeof rosterWitness>[0], "checkpoint">,
  manifests: readonly TripManifest[],
  { seats, crew }: Awaited<ReturnType<typeof readRosterAssignments>>,
): Record<string, string> {
  const witnesses: Record<string, string> = {};
  const keep = (
    checkpoint: TripManifest["checkpoint"],
    subject: Parameters<typeof rosterWitness>[1],
    context: RollCallCausalContext | undefined,
  ) => {
    const witness = rosterWitness({ ...copy, checkpoint }, subject, context);
    if (witness) witnesses[`${subject.subjectKind}:${subject.subjectId}:${checkpoint}`] = witness;
  };
  for (const { checkpoint, crew: members, divers } of manifests) {
    for (const { id, rollCallContext } of members)
      keep(checkpoint, { subjectKind: "crew", subjectId: id, ...crew.get(id) }, rollCallContext);
    for (const { bookingId, personId, identityWithheld, rollCallContext } of divers)
      keep(
        checkpoint,
        {
          subjectKind: "seat",
          subjectId: bookingId,
          ...seats.get(bookingId),
          originalPersonId: identityWithheld ? undefined : personId,
        },
        rollCallContext,
      );
  }
  return witnesses;
}

export function offerLiveRecount(
  copy: Omit<Parameters<typeof rosterWitness>[0], "meetingDay">,
  subject: Parameters<typeof rosterWitness>[1],
  context: RollCallCausalContext | undefined,
) {
  if (!context) return;
  const { meetingDay } = context;
  const witness = rosterWitness({ ...copy, meetingDay }, subject, context);
  if (witness) context.liveRecountProof = { snapshotId: copy.snapshotId, meetingDay, witness };
}

/** Every crew member may be counted again live; a diver only while a recount or a review is owed. */
export function offerLiveRecounts(
  copy: Omit<Parameters<typeof offerLiveRecount>[0], "checkpoint">,
  manifests: readonly TripManifest[],
  { seats, crew }: Awaited<ReturnType<typeof readRosterAssignments>>,
) {
  for (const { checkpoint, divers, crew: members } of manifests) {
    for (const { bookingId, personId, rollCallContext, ...diver } of divers)
      if (personId && (diver.recountRequired || diver.historicalReviewRequired))
        offerLiveRecount(
          { ...copy, checkpoint },
          {
            subjectKind: "seat",
            subjectId: bookingId,
            ...seats.get(bookingId),
            originalPersonId: personId,
          },
          rollCallContext,
        );
    for (const { id, rollCallContext } of members)
      offerLiveRecount(
        { ...copy, checkpoint },
        { subjectKind: "crew", subjectId: id, ...crew.get(id) },
        rollCallContext,
      );
  }
}
