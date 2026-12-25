import { and, eq, inArray } from "drizzle-orm";
import type { DbExecutor } from "@/db/client";
import { crewMarks, seatMarks } from "@/db/schema";
import { rollCallDayIndex } from "@/db/trips/trip-meeting-windows";
import {
  canonicalRollCallEvidenceId,
  foldRollCallEvidence,
} from "@/lib/boarding/roll-call-causality";
import { scopedCausalEvidence } from "./roll-call-causal-evidence";
import { markBookingId, markCrewPersonId } from "./roll-call-subject";

/**
 * **Unwithdrawn original roll-call statements on these departures, both roles,**
 * in the shape `maxRecordedDiveNumber` (src/lib/boarding/manifests.ts) reads: the floor
 * under a departure's planned dives (CR-006), which a single edit
 * (`editTrip`) and a series apply both hold.
 *
 * Both halves, because the floor read the diver table alone until batch 6: a
 * crew member counted after dive 2 — the divemaster who went back down — was
 * history a lowered plan could orphan. A crew subject is keyed apart from any
 * booking (`crew:` before a person id; booking ids are bare uuids), so the
 * causal frontier is read per person, exactly as it is per diver. A neutral
 * unproven undo cannot erase an original positive from the plan floor.
 */
export async function recordedRollCallRows(
  db: DbExecutor,
  shopId: string,
  tripIds: readonly string[],
): Promise<
  {
    tripId: string;
    bookingId: string;
    checkpoint: string;
    status: string;
    occurredAt: Date;
    createdAt: Date;
    seq: number;
    day: number;
  }[]
> {
  if (tripIds.length === 0) return [];
  // Shop first in both: each append-only table's only index leads with it.
  const divers = await db
    .select({
      tripId: seatMarks.tripId,
      bookingId: markBookingId(seatMarks),
      checkpoint: seatMarks.checkpoint,
      status: seatMarks.status,
      id: seatMarks.id,
      clientEventId: seatMarks.clientEventId,
      statementStatus: seatMarks.statementStatus,
      observedEvidenceIds: seatMarks.observedEvidenceIds,
      reconcilesEvidence: seatMarks.reconcilesEvidence,
      retractsEventId: seatMarks.retractsEventId,
      occurredAt: seatMarks.occurredAt,
      createdAt: seatMarks.createdAt,
      seq: seatMarks.seq,
      day: rollCallDayIndex(seatMarks),
    })
    .from(seatMarks)
    .where(and(eq(seatMarks.shopId, shopId), inArray(seatMarks.tripId, [...tripIds])));
  const crew = await db
    .select({
      tripId: crewMarks.tripId,
      personId: markCrewPersonId(crewMarks),
      checkpoint: crewMarks.checkpoint,
      status: crewMarks.status,
      id: crewMarks.id,
      clientEventId: crewMarks.clientEventId,
      statementStatus: crewMarks.statementStatus,
      observedEvidenceIds: crewMarks.observedEvidenceIds,
      reconcilesEvidence: crewMarks.reconcilesEvidence,
      retractsEventId: crewMarks.retractsEventId,
      occurredAt: crewMarks.occurredAt,
      createdAt: crewMarks.createdAt,
      seq: crewMarks.seq,
      day: rollCallDayIndex(crewMarks),
    })
    .from(crewMarks)
    .where(and(eq(crewMarks.shopId, shopId), inArray(crewMarks.tripId, [...tripIds])));
  const rows = [
    ...divers,
    ...crew.map(({ personId, ...row }) => ({ ...row, bookingId: `crew:${personId}` })),
  ];
  const scopes = new Map<
    string,
    { checkpoint: (typeof rows)[number]["checkpoint"]; group: typeof rows }
  >();
  for (const row of rows) {
    const key = `${row.tripId}/${row.bookingId}/${row.checkpoint}`;
    const scope = scopes.get(key) ?? { checkpoint: row.checkpoint, group: [] };
    scope.group.push(row);
    scopes.set(key, scope);
  }
  return [...scopes.values()].flatMap(({ checkpoint, group }) => {
    const evidence = scopedCausalEvidence(
      group.map((row) => ({ ...row, meetingDay: row.day })),
      checkpoint,
    );
    const frontier = new Set(foldRollCallEvidence(evidence, checkpoint).frontier);
    return group
      .filter(
        (row) =>
          frontier.has(canonicalRollCallEvidenceId(row)) && row.statementStatus !== "cleared",
      )
      .map((row) => ({
        tripId: row.tripId,
        bookingId: row.bookingId,
        checkpoint: row.checkpoint,
        status: row.statementStatus,
        occurredAt: row.occurredAt,
        createdAt: row.createdAt,
        seq: row.seq,
        day: row.day,
      }));
  });
}
