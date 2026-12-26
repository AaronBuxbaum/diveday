import { and, eq, isNull, sql } from "drizzle-orm";
import { boardingCertificationSnapshot } from "@/db/boarding/boarding-certification-snapshot";
import {
  causalMeetingDay,
  prepareCausalRollCall,
  refreshCausalRollCall,
} from "@/db/boarding/roll-call-causal-store";
import { newestMarkFirst } from "@/db/boarding/roll-call-order";
import { markKindIs } from "@/db/boarding/roll-call-subject";
import type { DbExecutor } from "@/db/client";
import { bookings, rollCallEventsBothSubjects, tripsWithDeleted } from "@/db/schema";
import { canonicalRollCallEvidenceId } from "@/lib/boarding/roll-call-causality";
import { seedRollCallEvidenceBatch, subjectOf } from "./roll-call-evidence-batch";

/** A fixture names its subject kind or means a diver's seat; the row always stores it. */
export type SeedRollCallEvidenceInput = Omit<
  typeof rollCallEventsBothSubjects.$inferInsert,
  | "statementStatus"
  | "causalFrontier"
  | "evidenceConflict"
  | "evidenceOrderingUnknown"
  | "subjectKind"
> & { subjectKind?: (typeof rollCallEventsBothSubjects.$inferInsert)["subjectKind"] };

/**
 * Author seeded/fixture evidence through the real causal projector. This is
 * fixture authorship, never the staff recorder: real taps use recordRollCall
 * and recordCrewRollCall with their captured basis and authorization gates.
 * `observesPrevious` explicitly describes the fixture author's intended act;
 * neither a capture clock nor receipt time supplies observation or meeting day.
 */
export async function seedRollCallEvidence(
  db: DbExecutor,
  input: SeedRollCallEvidenceInput | readonly SeedRollCallEvidenceInput[],
  options: { observesPrevious: boolean } = { observesPrevious: false },
): Promise<(typeof rollCallEventsBothSubjects.$inferSelect)[]> {
  if ("length" in input)
    return seedRollCallEvidenceBatch(db, input, options, (tx, value) =>
      seedRollCallEvidence(tx, value, options),
    );
  return db.transaction(async (tx) => {
    const written: (typeof rollCallEventsBothSubjects.$inferSelect)[] = [];
    for (const value of [input]) {
      const kind = value.subjectKind ?? "seat";
      const checkpoint = value.checkpoint ?? "departure";
      const eventId = value.id ?? crypto.randomUUID();
      const day = await causalMeetingDay(tx, value, value.meetingDay ?? undefined);
      // The same lock order as real writers; bad fixture FKs still fail in SQL.
      await tx
        .select({ id: tripsWithDeleted.id })
        .from(tripsWithDeleted)
        .where(
          and(
            isNull(tripsWithDeleted.deletedAt),
            eq(tripsWithDeleted.shopId, value.shopId),
            eq(tripsWithDeleted.id, value.tripId),
          ),
        )
        .for("no key update");
      const subject = subjectOf(value);
      if (!subject) {
        // Preserve deliberate database-constraint fixtures. This row cannot
        // commit; supplying projection fields must not repair its bad subject.
        written.push(
          ...(await tx
            .insert(rollCallEventsBothSubjects)
            .values({
              ...value,
              subjectKind: kind,
              id: eventId,
              statementStatus: value.status,
              causalFrontier: [
                canonicalRollCallEvidenceId({ id: eventId, clientEventId: value.clientEventId }),
              ],
            })
            .returning()),
        );
        continue;
      }
      let observed = value.observedEvidenceIds ?? undefined;
      let retractsEventId = value.retractsEventId ?? undefined;
      if (observed === undefined && options.observesPrevious) {
        const [previous] = await tx
          .select({
            frontier: rollCallEventsBothSubjects.causalFrontier,
            id: rollCallEventsBothSubjects.id,
            clientEventId: rollCallEventsBothSubjects.clientEventId,
          })
          .from(rollCallEventsBothSubjects)
          .where(
            and(
              eq(rollCallEventsBothSubjects.shopId, value.shopId),
              eq(rollCallEventsBothSubjects.tripId, value.tripId),
              eq(rollCallEventsBothSubjects.checkpoint, checkpoint),
              eq(rollCallEventsBothSubjects.meetingDay, day),
              markKindIs(rollCallEventsBothSubjects, kind),
              "bookingId" in subject
                ? eq(rollCallEventsBothSubjects.bookingId, subject.bookingId)
                : eq(rollCallEventsBothSubjects.crewPersonId, subject.personId),
            ),
          )
          .orderBy(...newestMarkFirst(rollCallEventsBothSubjects))
          .limit(1);
        observed = previous?.frontier ?? [];
        if (
          value.status === "cleared" &&
          !retractsEventId &&
          previous?.frontier.length === 1 &&
          previous.frontier.includes(canonicalRollCallEvidenceId(previous))
        )
          retractsEventId = previous.id;
      }
      const projection = await prepareCausalRollCall(tx, subject, {
        status: value.status,
        eventId,
        clientEventId: value.clientEventId ?? undefined,
        observedEvidenceIds: observed,
        reconcilesEvidence: value.reconcilesEvidence,
        meetingDay: day,
        retractsEventId,
      });
      const [event] = await tx
        .insert(rollCallEventsBothSubjects)
        .values({
          ...value,
          subjectKind: kind,
          ...projection,
          statementStatus: value.status,
          captureContext: {
            occurredAt: value.occurredAt.toISOString(),
            meetingDay: value.meetingDay ?? undefined,
            retractsEventId,
          },
          retractsEventId: retractsEventId ?? null,
          observedEvidenceIds: observed ?? null,
        })
        .returning();
      if (!event) throw new Error("seedRollCallEvidence: insert returned no row");
      await refreshCausalRollCall(tx, subject);
      written.push(event);
    }
    return written;
  });
}

export async function seedBoardingEvidence(db: DbExecutor, shopId: string): Promise<void> {
  const boardedSeat = and(
    eq(rollCallEventsBothSubjects.shopId, shopId),
    markKindIs(rollCallEventsBothSubjects, "seat"),
    eq(rollCallEventsBothSubjects.statementStatus, "boarded"),
  );
  await db
    .update(rollCallEventsBothSubjects)
    .set({ readinessStatus: "ready" })
    .where(and(boardedSeat, isNull(rollCallEventsBothSubjects.readinessStatus)));
  await db
    .update(rollCallEventsBothSubjects)
    .set({
      certificationSnapshot: sql`(
        select coalesce(jsonb_agg(card order by position), '[]'::jsonb)
        from jsonb_array_elements(${boardingCertificationSnapshot(shopId, bookings.personId)})
          with ordinality as held(card, position)
        where card ->> 'reviewedAt' is null
          or (card ->> 'reviewedAt')::timestamptz <= ${rollCallEventsBothSubjects.occurredAt}
      )`,
      certificationSnapshotStartedAt: sql`${rollCallEventsBothSubjects.occurredAt}`,
      certificationSnapshotCapturedAt: sql`${rollCallEventsBothSubjects.occurredAt}`,
    })
    .from(bookings)
    .where(
      and(
        boardedSeat,
        eq(rollCallEventsBothSubjects.checkpoint, "departure"),
        eq(rollCallEventsBothSubjects.source, "live"),
        isNull(rollCallEventsBothSubjects.certificationSnapshot),
        eq(bookings.shopId, shopId),
        eq(bookings.id, rollCallEventsBothSubjects.bookingId),
        isNull(bookings.identityUnconfirmedAt),
      ),
    );
}
