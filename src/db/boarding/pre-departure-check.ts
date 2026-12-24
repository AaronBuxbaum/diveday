import { and, asc, eq, exists, gt, isNull, lte, or, sql } from "drizzle-orm";
import { canPerson, requireActiveStaffId } from "@/db/accounts/authz";
import type { AppDb, DbExecutor } from "@/db/client";
import { boundLockWaits } from "@/db/platform/lock-bounds";
import { violatesUniqueIndex } from "@/db/platform/query-helpers";
import {
  includingRemoved,
  peopleWithRemoved,
  preDepartureCheckEvents,
  preDepartureChecklistItems,
  tripsWithDeleted,
} from "@/db/schema";
import { verifyOfflineErasureEpoch } from "@/lib/boarding/offline-erasure-epoch";
import { offlineEventInstant, offlineEventOutOfBounds } from "@/lib/boarding/offline-events";
import {
  PRE_DEPARTURE_CHECK_RETRACTION_SUPERSEDED,
  type PreDepartureCheckStatus,
} from "@/lib/boarding/pre-departure-check";
import { log } from "@/lib/platform/log";
import { nowDate } from "@/lib/time/clock";
import { lockBoardingCertificationEvidence } from "./boarding-certification-snapshot";
import { publishManifestEvent } from "./manifest-events";
import {
  answeringReplayAsDuplicate,
  type CLIENT_EVENT_CONFLICT,
  replayVerdict,
  type StoredOfflineEvent,
} from "./offline-replay";

/** Who may edit the checklist: its page's gate (`requireShopSurface`'s `allow`). */

export type ChecklistItem = {
  id: string;
  label: string;
  sortOrder: number;
};

/** Every live item, in the shop's own reading order. */
export async function listChecklistItems(db: DbExecutor, shopId: string): Promise<ChecklistItem[]> {
  return db
    .select({
      id: preDepartureChecklistItems.id,
      label: preDepartureChecklistItems.label,
      sortOrder: preDepartureChecklistItems.sortOrder,
    })
    .from(preDepartureChecklistItems)
    .where(
      and(
        eq(preDepartureChecklistItems.shopId, shopId),
        isNull(preDepartureChecklistItems.deletedAt),
      ),
    )
    .orderBy(
      asc(preDepartureChecklistItems.sortOrder),
      asc(preDepartureChecklistItems.createdAt),
      asc(preDepartureChecklistItems.label),
      asc(preDepartureChecklistItems.id),
    );
}

/**
 * Every item this trip should print on its departure log: every *live* item
 * (what the manifest offers today), plus any item this trip has an event
 * against even if the shop has since deleted it — found by a
 * dive-domain-expert review before merge. `listChecklistItems` alone made a
 * past incident document lose a line, and the check it recorded, the moment
 * a shop fixed a typo in that line's wording (delete-then-recreate is the
 * only edit path). The document's own footer promises "absence is stated,
 * never blank"; silently dropping a real `checked` event is the opposite of
 * that promise, on the one document built to hand to an insurer or an
 * investigator. `getIncidentExport` uses this, never `listChecklistItems`.
 */
export async function listChecklistItemsForTrip(
  db: DbExecutor,
  shopId: string,
  tripId: string,
): Promise<ChecklistItem[]> {
  return db
    .select({
      id: preDepartureChecklistItems.id,
      label: preDepartureChecklistItems.label,
      sortOrder: preDepartureChecklistItems.sortOrder,
    })
    .from(preDepartureChecklistItems)
    .where(
      and(
        eq(preDepartureChecklistItems.shopId, shopId),
        or(
          isNull(preDepartureChecklistItems.deletedAt),
          exists(
            db
              .select({ one: sql`1` })
              .from(preDepartureCheckEvents)
              .where(
                and(
                  eq(preDepartureCheckEvents.shopId, shopId),
                  eq(preDepartureCheckEvents.tripId, tripId),
                  eq(preDepartureCheckEvents.checklistItemId, preDepartureChecklistItems.id),
                ),
              ),
          ),
        ),
      ),
    )
    .orderBy(
      asc(preDepartureChecklistItems.sortOrder),
      asc(preDepartureChecklistItems.createdAt),
      asc(preDepartureChecklistItems.label),
      asc(preDepartureChecklistItems.id),
    );
}

/**
 * The shop's checklist lines as they stood at `asOf`: made by then and not yet
 * deleted (the boat snapshot's answer). A line added after the
 * departure count was not on the list then, and one deleted before it was
 * not either; delete-then-recreate is the only edit path and live labels are
 * unique, so no two lines here share a label.
 */
export async function listChecklistItemsAsOf(
  db: DbExecutor,
  shopId: string,
  asOf: Date,
): Promise<ChecklistItem[]> {
  return db
    .select({
      id: preDepartureChecklistItems.id,
      label: preDepartureChecklistItems.label,
      sortOrder: preDepartureChecklistItems.sortOrder,
    })
    .from(preDepartureChecklistItems)
    .where(
      and(
        eq(preDepartureChecklistItems.shopId, shopId),
        lte(preDepartureChecklistItems.createdAt, asOf),
        or(
          isNull(preDepartureChecklistItems.deletedAt),
          gt(preDepartureChecklistItems.deletedAt, asOf),
        ),
      ),
    )
    .orderBy(
      asc(preDepartureChecklistItems.sortOrder),
      asc(preDepartureChecklistItems.createdAt),
      asc(preDepartureChecklistItems.label),
      asc(preDepartureChecklistItems.id),
    );
}

export type CreateChecklistItemOutcome =
  | { ok: true; id: string }
  | { ok: false; reason: "not_authorized" | "duplicate_label" };

/**
 * Add one line to the shop's own list. `sortOrder` is set to one past the
 * current tail, so a new item reads last until the shop reorders it.
 */
export async function createChecklistItem(
  db: AppDb,
  input: { shopId: string; personId: string; label: string },
): Promise<CreateChecklistItemOutcome> {
  const label = input.label.trim();
  if (!(await canPerson(db, input.shopId, input.personId, "manageSafetyChecklist"))) {
    return { ok: false, reason: "not_authorized" };
  }
  try {
    return await db.transaction(async (tx) => {
      const [tail] = await tx
        .select({ sortOrder: preDepartureChecklistItems.sortOrder })
        .from(preDepartureChecklistItems)
        .where(
          and(
            eq(preDepartureChecklistItems.shopId, input.shopId),
            isNull(preDepartureChecklistItems.deletedAt),
          ),
        )
        .orderBy(sql`${preDepartureChecklistItems.sortOrder} desc`)
        .limit(1);
      const [row] = await tx
        .insert(preDepartureChecklistItems)
        .values({ shopId: input.shopId, label, sortOrder: (tail?.sortOrder ?? -1) + 1 })
        .returning({ id: preDepartureChecklistItems.id });
      if (!row) throw new Error("createChecklistItem: insert returned no row");
      return { ok: true, id: row.id };
    });
  } catch (error) {
    // The unique index is partial (live rows only), and Postgres's
    // ON CONFLICT arbiter only matches a partial index when the insert's own
    // WHERE clause repeats the index's predicate verbatim — so this catches
    // the 23505 instead, the same pattern `gear_reservations`' exclusion
    // constraint follows for the same reason (`violatesUniqueIndex`).
    if (violatesUniqueIndex(error, "pre_departure_checklist_items_shop_label_unique")) {
      return { ok: false, reason: "duplicate_label" };
    }
    throw error;
  }
}

/** The shop's own reordering, written whole — a short list, dragged in place. */
export async function reorderChecklistItems(
  db: AppDb,
  input: { shopId: string; personId: string; orderedIds: string[] },
): Promise<{ ok: true } | { ok: false; reason: "not_authorized" }> {
  if (!(await canPerson(db, input.shopId, input.personId, "manageSafetyChecklist"))) {
    return { ok: false, reason: "not_authorized" };
  }
  await db.transaction(async (tx) => {
    for (const [index, id] of input.orderedIds.entries()) {
      await tx
        .update(preDepartureChecklistItems)
        .set({ sortOrder: index, updatedAt: nowDate() })
        .where(
          and(
            eq(preDepartureChecklistItems.id, id),
            eq(preDepartureChecklistItems.shopId, input.shopId),
          ),
        );
    }
  });
  return { ok: true };
}

export async function deleteChecklistItem(
  db: AppDb,
  input: { shopId: string; personId: string; itemId: string },
): Promise<{ ok: true } | { ok: false; reason: "not_authorized" }> {
  if (!(await canPerson(db, input.shopId, input.personId, "manageSafetyChecklist"))) {
    return { ok: false, reason: "not_authorized" };
  }
  await db
    .update(preDepartureChecklistItems)
    .set({ deletedAt: nowDate(), deletedByPersonId: input.personId, updatedAt: nowDate() })
    .where(
      and(
        eq(preDepartureChecklistItems.id, input.itemId),
        eq(preDepartureChecklistItems.shopId, input.shopId),
      ),
    );
  return { ok: true };
}

export type PreDepartureCheckState = {
  checklistItemId: string;
  state: "checked";
  occurredAt: Date;
  recordedByName: string;
  note: string | null;
};

/**
 * The newest event per item on this trip — server truth for the manifest and
 * the departure log alike, exactly the role `listLatestRollCallsByCheckpoint`
 * plays for roll call. A `cleared` newest event collapses to no entry, the
 * same reduction `latestPreDepartureCheck` performs for a single item's
 * history. With `asOf`, only taps made at or before that instant count: the
 * answer as it stood then (the boat snapshot's).
 */
export async function latestPreDepartureChecksForTrip(
  db: DbExecutor,
  shopId: string,
  tripId: string,
  asOf?: Date,
): Promise<Map<string, PreDepartureCheckState>> {
  const rows = await db
    .select({ event: preDepartureCheckEvents, recorder: peopleWithRemoved })
    .from(preDepartureCheckEvents)
    .innerJoin(
      includingRemoved(peopleWithRemoved),
      eq(peopleWithRemoved.id, preDepartureCheckEvents.recordedByPersonId),
    )
    .where(
      and(
        eq(preDepartureCheckEvents.shopId, shopId),
        eq(preDepartureCheckEvents.tripId, tripId),
        asOf ? lte(preDepartureCheckEvents.occurredAt, asOf) : undefined,
      ),
    )
    .orderBy(
      asc(preDepartureCheckEvents.occurredAt),
      asc(preDepartureCheckEvents.createdAt),
      asc(preDepartureCheckEvents.seq),
    );
  const latest = new Map<string, PreDepartureCheckState>();
  for (const { event, recorder } of rows) {
    if (event.status === "cleared") {
      latest.delete(event.checklistItemId);
      continue;
    }
    latest.set(event.checklistItemId, {
      checklistItemId: event.checklistItemId,
      state: "checked",
      occurredAt: event.occurredAt,
      recordedByName: recorder.fullName,
      note: event.note,
    });
  }
  return latest;
}

/**
 * What a check event is about: the line and what was done to it. A retry may repeat an id
 * for the same tap; an undo reusing a check's id is a different tap and must not read as a duplicate.
 */
function checkSubject(tripId: string, checklistItemId: string, status: PreDepartureCheckStatus) {
  return `${tripId}/${checklistItemId}/${status}`;
}

/** The check event this shop already holds under a device's `clientEventId`, with its line. */
async function storedCheckEvent(
  tx: DbExecutor,
  shopId: string,
  clientEventId: string,
): Promise<StoredOfflineEvent | undefined> {
  const [existing] = await tx
    .select({
      id: preDepartureCheckEvents.id,
      tripId: preDepartureCheckEvents.tripId,
      checklistItemId: preDepartureCheckEvents.checklistItemId,
      status: preDepartureCheckEvents.status,
    })
    .from(preDepartureCheckEvents)
    .where(
      and(
        eq(preDepartureCheckEvents.shopId, shopId),
        eq(preDepartureCheckEvents.clientEventId, clientEventId),
      ),
    )
    .limit(1);
  return (
    existing && {
      id: existing.id,
      subject: checkSubject(existing.tripId, existing.checklistItemId, existing.status),
    }
  );
}

export type RecordPreDepartureCheckOutcome =
  | {
      ok: true;
      eventId: string;
      duplicate?: boolean;
      noteDisposition?: "discarded_unverified_snapshot";
    }
  | {
      ok: false;
      noteDisposition?: "discarded_unverified_snapshot";
      reason:
        | "trip_unavailable"
        | "item_unavailable"
        | "staff_not_found"
        | "newer_event_exists"
        | "review_required"
        | typeof PRE_DEPARTURE_CHECK_RETRACTION_SUPERSEDED
        | typeof CLIENT_EVENT_CONFLICT
        | "snapshot_invalid";
    };

type PreDepartureCheckInput = {
  shopId: string;
  tripId: string;
  checklistItemId: string;
  recordedByPersonId: string;
  status: PreDepartureCheckStatus;
  source?: "live" | "offline";
  clientEventId?: string;
  retractsClientEventId?: string;
  offlineSnapshotSavedAt?: Date;
  offlineSnapshotId?: string;
  offlineErasureEpochToken?: string;
  note?: string;
  occurredAt?: Date;
};

/** The trip's live row, locked: null when it is deleted or another shop's. */
async function lockTripForCheck(tx: DbExecutor, input: PreDepartureCheckInput) {
  // The trip's lock, so two requests carrying the same offline event take
  // turns: a device that gave up on a slow sync resends it while the first
  // request may still be running. `no key update`, the roll-call writers'
  // lock on the same row, so this queues behind them rather than beside,
  // and with their bounded wait: behind a stuck holder a tap fails fast
  // (55P03) and stays queued on the device rather than hanging the sync.
  await boundLockWaits(tx);
  const [trip] = await tx
    .select({ id: tripsWithDeleted.id })
    .from(tripsWithDeleted)
    .where(
      and(
        eq(tripsWithDeleted.id, input.tripId),
        eq(tripsWithDeleted.shopId, input.shopId),
        isNull(tripsWithDeleted.deletedAt),
      ),
    )
    .limit(1)
    .for("no key update", { of: tripsWithDeleted });
  return trip ?? null;
}

async function checklistItemStands(
  tx: DbExecutor,
  input: PreDepartureCheckInput,
): Promise<boolean> {
  const [item] = await tx
    .select({ id: preDepartureChecklistItems.id })
    .from(preDepartureChecklistItems)
    .where(
      and(
        eq(preDepartureChecklistItems.id, input.checklistItemId),
        eq(preDepartureChecklistItems.shopId, input.shopId),
        isNull(preDepartureChecklistItems.deletedAt),
      ),
    )
    .limit(1);
  return item !== undefined;
}

/** Why an offline tap may not be written now, or null: a bad snapshot, a newer tap, a superseded undo. */
async function offlineCheckRefusal(
  tx: DbExecutor,
  input: PreDepartureCheckInput,
  occurredAt: Date,
) {
  if (
    offlineEventOutOfBounds({
      clientEventId: input.clientEventId,
      offlineSnapshotSavedAt: input.offlineSnapshotSavedAt,
      // The device's own reading, beside its own `savedAt`.
      occurredAt: input.occurredAt ?? occurredAt,
    })
  ) {
    return "snapshot_invalid" as const;
  }
  const [newest] = await tx
    .select({
      occurredAt: preDepartureCheckEvents.occurredAt,
      clientEventId: preDepartureCheckEvents.clientEventId,
    })
    .from(preDepartureCheckEvents)
    .where(
      and(
        eq(preDepartureCheckEvents.shopId, input.shopId),
        eq(preDepartureCheckEvents.tripId, input.tripId),
        eq(preDepartureCheckEvents.checklistItemId, input.checklistItemId),
      ),
    )
    .orderBy(
      sql`${preDepartureCheckEvents.occurredAt} desc`,
      sql`${preDepartureCheckEvents.createdAt} desc`,
      sql`${preDepartureCheckEvents.seq} desc`,
    )
    .limit(1);
  if (newest && newest.occurredAt > occurredAt) {
    return "newer_event_exists" as const;
  }
  if (
    input.status === "cleared" &&
    input.retractsClientEventId &&
    newest?.clientEventId?.toLowerCase() !== input.retractsClientEventId.toLowerCase()
  ) {
    return PRE_DEPARTURE_CHECK_RETRACTION_SUPERSEDED;
  }
  return null;
}

/** A note from a snapshot the server cannot authenticate is dropped; the tap itself still counts. */
function noteUnverified(input: PreDepartureCheckInput): boolean {
  // A checklist note is about a checklist item, never a person's own
  // data, so an erasure since the snapshot does not discard it (ADR
  // 20260802-diver-data-erasure). A
  // note from a snapshot the server cannot authenticate still goes.
  return (
    input.source === "offline" &&
    Boolean(input.note?.trim()) &&
    verifyOfflineErasureEpoch({
      token: input.offlineErasureEpochToken,
      shopId: input.shopId,
      tripId: input.tripId,
      snapshotId: input.offlineSnapshotId,
    }) === null
  );
}

/** The stored answer when this offline event was already recorded. */
async function replayedCheck(tx: DbExecutor, input: PreDepartureCheckInput) {
  if (input.source !== "offline" || !input.clientEventId) return null;
  return replayVerdict(
    await storedCheckEvent(tx, input.shopId, input.clientEventId),
    checkSubject(input.tripId, input.checklistItemId, input.status),
    "pre_departure_check_events",
  );
}

async function writePreDepartureCheck(
  tx: DbExecutor,
  input: PreDepartureCheckInput,
): Promise<RecordPreDepartureCheckOutcome> {
  const source = input.source ?? "live";
  // An offline tap is never dated after its own sync (`offlineEventInstant`).
  const now = nowDate();
  const occurredAt =
    source === "offline" ? offlineEventInstant(input.occurredAt, now) : (input.occurredAt ?? now);
  const staffId = await requireActiveStaffId(tx, input.shopId, input.recordedByPersonId);
  if (!staffId) return { ok: false, reason: "staff_not_found" };

  if (input.note?.trim()) {
    // A checklist narrative is retained shop evidence just like a roll-call
    // note, and takes the same shared erasure fence in the same order
    // (fence before trip), so the two writers never disagree on it.
    await lockBoardingCertificationEvidence(tx, input.shopId, "boarding");
  }
  const unverified = noteUnverified(input);
  const acceptedNote: string | null | undefined = unverified ? null : input.note;
  const noteDisposition = unverified ? ("discarded_unverified_snapshot" as const) : undefined;
  const refuse = (reason: Extract<RecordPreDepartureCheckOutcome, { ok: false }>["reason"]) => ({
    ok: false as const,
    reason,
    ...(noteDisposition ? { noteDisposition } : {}),
  });

  const replayed = await replayedCheck(tx, input);
  if (replayed) return noteDisposition ? { ...replayed, noteDisposition } : replayed;

  const trip = await lockTripForCheck(tx, input);
  // Asked again under that lock, where the first request's commit shows.
  // Without it a replayed `cleared` reads its own first copy as the newest
  // row and is refused as superseded.
  const committed = await replayedCheck(tx, input);
  if (committed) return noteDisposition ? { ...committed, noteDisposition } : committed;
  if (!trip) return refuse("trip_unavailable");
  if (!(await checklistItemStands(tx, input))) return refuse("item_unavailable");

  if (source === "offline") {
    const refusal = await offlineCheckRefusal(tx, input, occurredAt);
    if (refusal) return refuse(refusal);
  }

  const [event] = await tx
    .insert(preDepartureCheckEvents)
    .values({
      shopId: input.shopId,
      tripId: input.tripId,
      checklistItemId: input.checklistItemId,
      recordedByPersonId: staffId,
      status: input.status,
      source,
      clientEventId: source === "offline" ? input.clientEventId : null,
      note: acceptedNote?.trim() || null,
      occurredAt,
    })
    .returning({ id: preDepartureCheckEvents.id });
  if (!event) throw new Error("recordPreDepartureCheck: insert returned no row");
  return { ok: true, eventId: event.id, ...(noteDisposition ? { noteDisposition } : {}) };
}

/**
 * Record one tap against one checklist item — append-only, and never a gate on
 * anything else on this page (ADR 20260824-pre-departure-safety-check). The
 * `source === "offline"` branch mirrors `recordRollCall`'s, narrowed to what
 * this simpler subject needs: no checkpoint, no readiness gate, and no
 * "rescue an alarm from a rejection" asymmetry, because nothing recorded here
 * is the record of a diver who did not come back — see `pre-departure-check.ts`
 * for why that whole class of complexity does not apply.
 */
export async function recordPreDepartureCheck(
  db: AppDb,
  input: PreDepartureCheckInput,
): Promise<RecordPreDepartureCheckOutcome> {
  const outcome = await answeringReplayAsDuplicate(
    () => db.transaction((tx) => writePreDepartureCheck(tx, input)),
    {
      indexName: "pre_departure_check_events_shop_client_event_unique",
      clientEventId: input.clientEventId,
      source: input.source,
      subject: checkSubject(input.tripId, input.checklistItemId, input.status),
      stored: (clientEventId) => storedCheckEvent(db, input.shopId, clientEventId),
    },
  );
  if (outcome.ok && !outcome.duplicate) {
    await publishManifestEvent(db, input.shopId, input.tripId);
  }
  if (
    input.source === "offline" &&
    input.status === "cleared" &&
    !outcome.ok &&
    outcome.reason === PRE_DEPARTURE_CHECK_RETRACTION_SUPERSEDED
  ) {
    log("manifest.pre_departure_check_retraction_superseded", "warn", {
      shopId: input.shopId,
      tripId: input.tripId,
    });
  }
  return outcome;
}
