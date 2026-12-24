import { and, asc, eq } from "drizzle-orm";
import type { DbExecutor } from "@/db/client";
import {
  includingRemoved,
  peopleWithRemoved,
  rollCallEventsBothSubjects,
  tripScheduleDays,
} from "@/db/schema";
import { compareMarkOrder, type RollCallRecord } from "@/lib/boarding/roll-call";
import {
  canonicalRollCallEvidenceId,
  inStatementOrder,
  type RollCallCausalContext,
  type RollCallEvidence,
} from "@/lib/boarding/roll-call-causality";
import { carriedMissing, manifestRollCallView, standingByDay } from "@/lib/boarding/roll-call-days";
import { nowDate } from "@/lib/time/clock";
import { rollCallDayOf, rollCallDayStarts } from "@/lib/trips/trip-days";
import { type CausalEvent, scopedCausalEvidence } from "./roll-call-causal-evidence";
import { rollCallProjectionForDb } from "./roll-call-recount";

type ManifestMark = { event: CausalEvent; recorder: string };

/** The marks carried to this meeting: a missing person, and an undo no day can be put on. */
function carriedMarkIds(
  latest: ReadonlyMap<string, ManifestMark>,
  meetingDay: number,
  undatedDay: number,
): Set<string> {
  const standing = standingByDay(
    [...latest.values()]
      .sort((a, b) => a.event.seq - b.event.seq)
      .map(({ event }) => ({
        subject: `${event.subjectKind}:${event.bookingId ?? event.crewPersonId}`,
        checkpoint: event.checkpoint,
        status: event.status,
        day: event.meetingDay ?? undatedDay,
        id: event.id,
        retracts: event.retractsEventId,
        evidenceConflict: event.evidenceConflict,
      })),
  );
  const carriedIds = new Set(
    [...carriedMissing(standing, meetingDay).values()].map((mark) => mark.id),
  );
  // Unknown-day withdrawals remain visible until actually observed. They do
  // not establish attendance, but an untargeted undo can revoke certainty.
  for (const { event } of latest.values()) {
    if (
      (event.meetingDay ?? undatedDay) < 0 &&
      event.status === "cleared" &&
      event.causalFrontier.length > 0
    )
      carriedIds.add(event.id);
  }
  return carriedIds;
}

/** The statements behind one subject's count, in the order they were made. */
function statementsBehind(rows: readonly ManifestMark[], ids: string[], undatedDay: number) {
  return rows.toSorted(inStatementOrder).flatMap(({ event, recorder }) =>
    ids.includes(canonicalRollCallEvidenceId(event))
      ? [
          {
            id: canonicalRollCallEvidenceId(event),
            eventId: event.id,
            status: event.statementStatus ?? event.status,
            recordedByName: recorder,
            occurredAt: event.occurredAt.toISOString(),
            note: event.note,
            meetingDay: event.meetingDay ?? undatedDay,
            observedEvidenceIds: event.observedEvidenceIds ?? undefined,
            reconcilesEvidence: event.reconcilesEvidence,
            retracts: event.retractsEventId
              ? canonicalRollCallEvidenceId(
                  rows.find((hit) => hit.event.id === event.retractsEventId)?.event ?? {
                    id: event.retractsEventId,
                  },
                )
              : undefined,
          },
        ]
      : [],
  );
}

/** Every statement the ids rest on, walked back through what each one saw or withdrew. */
function evidenceAncestry(
  rows: readonly ManifestMark[],
  e: CausalEvent,
  ids: string[],
  undatedDay: number,
): RollCallEvidence[] {
  const scoped = rows.filter(
    ({ event }) =>
      event.subjectKind === e.subjectKind &&
      event.bookingId === e.bookingId &&
      event.crewPersonId === e.crewPersonId &&
      event.checkpoint === e.checkpoint,
  );
  const validated = new Map(
    scopedCausalEvidence(
      scoped.map((scopedRow) => scopedRow.event),
      e.checkpoint,
      undatedDay,
    ).map((node) => [node.id, node]),
  );
  const pending = [...ids];
  const visited = new Set<string>();
  const ancestry: RollCallEvidence[] = [];
  while (pending.length > 0) {
    const id = pending.pop();
    if (!id || visited.has(id)) continue;
    visited.add(id);
    const node = validated.get(id);
    if (!node) continue;
    ancestry.push(node);
    pending.push(...(node.observed ?? []), ...(node.retracts ? [node.retracts] : []));
  }
  return ancestry;
}

function crewRollCallRecords(
  rows: readonly ManifestMark[],
  meetingDay: number,
  undatedDay: number,
): Map<string, RollCallRecord> {
  const crewView = manifestRollCallView(
    rows
      .filter(({ event }) => event.subjectKind === "crew")
      .sort((a, b) => compareMarkOrder(a.event, b.event))
      .map(({ event, recorder }) => ({
        event,
        recorder,
        day: event.meetingDay ?? undatedDay,
        subject: event.crewPersonId ?? "",
        checkpoint: event.checkpoint,
        status: event.status,
        evidenceConflict: event.evidenceConflict,
        id: event.id,
        retracts: event.retractsEventId,
      })),
    meetingDay,
  );
  const crewRollCalls = new Map<string, RollCallRecord>();
  for (const { event, recorder, day } of crewView.values()) {
    if (event.status === "cleared") continue;
    crewRollCalls.set(`${event.checkpoint}\u0000${event.crewPersonId}`, {
      state: event.status,
      occurredAt: event.occurredAt,
      recordedByName: recorder,
      note: event.note,
      eventId: event.id,
      ...(day < meetingDay ? { fromEarlierDay: true } : {}),
    });
  }
  return crewRollCalls;
}

/** Server-side manifest reads share one scoped event set; raw rows stay local. */
export async function manifestRollCallReads(db: DbExecutor, shopId: string, tripId: string) {
  const loaded = await db
    .select({ event: rollCallEventsBothSubjects, recorder: peopleWithRemoved.fullName })
    .from(rollCallEventsBothSubjects)
    .innerJoin(
      includingRemoved(peopleWithRemoved),
      eq(peopleWithRemoved.id, rollCallEventsBothSubjects.recordedByPersonId),
    )
    .where(
      and(
        eq(rollCallEventsBothSubjects.shopId, shopId),
        eq(rollCallEventsBothSubjects.tripId, tripId),
      ),
    );
  const windows = await db
    .select({ startsAt: tripScheduleDays.startsAt, endsAt: tripScheduleDays.endsAt })
    .from(tripScheduleDays)
    .where(eq(tripScheduleDays.tripId, tripId))
    .orderBy(asc(tripScheduleDays.startsAt), asc(tripScheduleDays.dayNumber));
  const undatedDay = windows.length > 1 ? -1 : 0;
  const projection = await rollCallProjectionForDb(
    db,
    loaded.map((row) => ({
      ...row,
      day: row.event.meetingDay ?? undatedDay,
    })),
  );
  const { rows, recount } = projection;
  const meetingDay = rollCallDayOf(rollCallDayStarts(windows), nowDate());
  const latest = new Map<string, (typeof rows)[number]>();
  for (const row of rows) {
    const e = row.event;
    const key = `${e.subjectKind}:${e.bookingId ?? e.crewPersonId}/${e.checkpoint}/${e.meetingDay ?? undatedDay}`;
    if ((latest.get(key)?.event.seq ?? -1) < e.seq) latest.set(key, row);
  }
  const carriedIds = carriedMarkIds(latest, meetingDay, undatedDay);
  const contexts = new Map<string, RollCallCausalContext>();
  for (const row of latest.values()) {
    const e = row.event;
    const day = e.meetingDay ?? undatedDay;
    if (day !== meetingDay && !carriedIds.has(e.id)) continue;
    const key = `${e.subjectKind}:${e.bookingId ?? e.crewPersonId}/${e.checkpoint}`;
    const previous = contexts.get(key);
    const ids = [
      ...new Set([
        ...(previous?.observedEvidenceIds ?? []),
        ...(e.causalFrontier ?? [canonicalRollCallEvidenceId(e)]),
      ]),
    ];
    const evidence = statementsBehind(rows, ids, undatedDay);
    contexts.set(key, {
      meetingDay,
      ancestry: evidenceAncestry(rows, e, ids, undatedDay),
      observedEvidenceIds: ids,
      conflict:
        new Set(evidence.filter((item) => item.status !== "cleared").map((item) => item.status))
          .size > 1,
      orderingUnknown: (previous?.orderingUnknown ?? false) || e.evidenceOrderingUnknown,
      unknownMeetingDay: (previous?.unknownMeetingDay ?? false) || day === -1,
      evidence,
    });
  }
  const crewRollCalls = crewRollCallRecords(rows, meetingDay, undatedDay);
  return { causal: { meetingDay, contexts }, crewRollCalls, recount };
}
