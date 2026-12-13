import { and, eq, isNull } from "drizzle-orm";
import type { AppDb, DbExecutor } from "@/db/client";
import { recordGearService, setGearItemStatus } from "@/db/gear/gear";
import {
  customerGearItems,
  gearItems,
  type WorkOrder,
  workOrderCare,
  workOrderEvents,
  workOrderItems,
  workOrders,
} from "@/db/schema/index";
import type { GearItemKind, GearServiceKind } from "@/lib/gear/gear";
import {
  customerDueField,
  type WorkOrderOutcome,
  workOrderCareKinds,
  workOrderOutcomeNeedsNote,
  workOrderReturnsUnitToService,
} from "@/lib/gear/work-orders";
import { trimmedOrNull } from "@/lib/platform/text";
import { type CalendarDate, isValidCalendarDate } from "@/lib/time/calendar-date";
import { nowDate } from "@/lib/time/clock";
import { isLivePersonAt, liveWorkOrder } from "./work-orders";

/** One check a technician records: which care, on which piece, and how it came out. */
export type WorkOrderCareInput = {
  /** The customer's piece it was done on; omitted on a shop unit's ticket. */
  customerGearItemId?: string | null;
  kind: GearServiceKind;
  passed: boolean;
  /** The day the work was performed, in the shop's calendar. */
  performedOn: string;
  /** The next due date the technician confirmed; only on a passed check. */
  nextDueOn?: string;
  /** A shop unit's dive interval, beside a date; only on a passed check. */
  nextDueDives?: number;
};

export type RecordWorkOrderWorkOutcome =
  | { ok: true; workOrder: WorkOrder }
  | {
      ok: false;
      reason:
        | "not_found"
        | "closed"
        | "already_recorded"
        | "no_care"
        | "care_on_not_done"
        | "note_required"
        | "invalid_care"
        | "invalid_date"
        | "future_date"
        | "due_not_after_performed"
        | "invalid_dives";
    };

/** The checks a `recordWorkOrderWork` call can refuse before it opens a transaction. */
function checkedCare(
  care: readonly WorkOrderCareInput[],
  todayLocal: CalendarDate,
): Exclude<RecordWorkOrderWorkOutcome, { ok: true }>["reason"] | null {
  const seen = new Set<string>();
  for (const row of care) {
    const key = `${row.customerGearItemId ?? "unit"}:${row.kind}`;
    if (seen.has(key)) return "invalid_care";
    seen.add(key);
    const performedOn = row.performedOn.trim();
    const nextDueOn = trimmedOrNull(row.nextDueOn);
    if (!isValidCalendarDate(performedOn)) return "invalid_date";
    if (nextDueOn && !isValidCalendarDate(nextDueOn)) return "invalid_date";
    // Work recorded as done on a day still to come is a typo, and one that
    // would start a clock from a date the gear has not reached.
    if (performedOn > todayLocal) return "future_date";
    if (!row.passed && (nextDueOn || row.nextDueDives !== undefined)) return "invalid_care";
    if (nextDueOn && nextDueOn <= performedOn) return "due_not_after_performed";
    if (row.nextDueDives !== undefined) {
      if (!Number.isInteger(row.nextDueDives) || row.nextDueDives <= 0) return "invalid_dives";
      if (!nextDueOn) return "invalid_dives";
    }
    if (row.kind === "note" && (nextDueOn || row.nextDueDives !== undefined)) {
      return "invalid_care";
    }
  }
  return null;
}

/**
 * **The "Work done" record** — the only path from a ticket to a clock.
 *
 * The technician says how the job ended and, when it was done, each check they
 * performed: which care, on which piece, passed or failed, the day they did
 * it, and the next due date they confirm. Then, in one transaction:
 *
 * - **A shop unit**: each *passed* check is written through the register's own
 *   `recordGearService` — its validation, its dive interval, its history — and
 *   the unit goes back on the wall (`returnToService`) only when every check
 *   passed and one of them is the care that answers a concern on that kind of
 *   unit. A failed check writes no clock: a failed hydro must never read as a
 *   fresh one. A job condemned or unserviceable leaves the unit off the wall
 *   with the technician's reason as its service note; a declined job leaves it
 *   exactly as it was.
 * - **A customer's piece**: each passed check sets the matching date (service,
 *   or a cylinder's inspection or hydro) to what the technician confirmed,
 *   replacing whatever was there — the recorded work is newer than any date
 *   staff typed before it.
 *
 * Recorded once. A collected ticket refuses, as does one already recorded.
 */
export async function recordWorkOrderWork(
  db: AppDb,
  input: {
    shopId: string;
    workOrderId: string;
    outcome: WorkOrderOutcome;
    outcomeNote?: string;
    care: readonly WorkOrderCareInput[];
    todayLocal: CalendarDate;
    actorPersonId?: string;
  },
): Promise<RecordWorkOrderWorkOutcome> {
  const outcomeNote = trimmedOrNull(input.outcomeNote);
  if (input.outcome === "done" && input.care.length === 0) return { ok: false, reason: "no_care" };
  if (input.outcome !== "done" && input.care.length > 0) {
    return { ok: false, reason: "care_on_not_done" };
  }
  if (workOrderOutcomeNeedsNote(input.outcome) && !outcomeNote) {
    return { ok: false, reason: "note_required" };
  }
  const refused = checkedCare(input.care, input.todayLocal);
  if (refused) return { ok: false, reason: refused };

  return db.transaction(async (tx) => {
    const [current] = await tx
      .select()
      .from(workOrders)
      .where(
        and(
          eq(workOrders.id, input.workOrderId),
          eq(workOrders.shopId, input.shopId),
          liveWorkOrder(),
        ),
      )
      .limit(1)
      .for("update");
    if (!current) return { ok: false, reason: "not_found" } as const;
    if (current.status === "picked_up") return { ok: false, reason: "closed" } as const;
    if (current.outcome !== null) return { ok: false, reason: "already_recorded" } as const;

    // Every check must be about this ticket's own subject, and a care its
    // kind of gear actually has.
    let unitKind: GearItemKind | null = null;
    if (current.gearItemId) {
      const [unit] = await tx
        .select({ kind: gearItems.kind })
        .from(gearItems)
        .where(
          and(
            eq(gearItems.id, current.gearItemId),
            eq(gearItems.shopId, input.shopId),
            isNull(gearItems.deletedAt),
          ),
        )
        .limit(1)
        .for("update");
      if (!unit) return { ok: false, reason: "not_found" } as const;
      unitKind = unit.kind;
      for (const row of input.care) {
        if (row.customerGearItemId) return { ok: false, reason: "invalid_care" } as const;
        if (!workOrderCareKinds(unit.kind).includes(row.kind)) {
          return { ok: false, reason: "invalid_care" } as const;
        }
      }
    } else {
      if (!current.personId || !(await isLivePersonAt(tx, input.shopId, current.personId))) {
        return { ok: false, reason: "not_found" } as const;
      }
      const pieces = await tx
        .select({ id: customerGearItems.id, kind: customerGearItems.kind })
        .from(workOrderItems)
        .innerJoin(customerGearItems, eq(customerGearItems.id, workOrderItems.customerGearItemId))
        .where(
          and(eq(workOrderItems.workOrderId, current.id), eq(workOrderItems.shopId, input.shopId)),
        );
      const kindById = new Map(pieces.map((piece) => [piece.id, piece.kind]));
      for (const row of input.care) {
        const kind = row.customerGearItemId ? kindById.get(row.customerGearItemId) : undefined;
        if (!kind || !workOrderCareKinds(kind).includes(row.kind)) {
          return { ok: false, reason: "invalid_care" } as const;
        }
        if (row.nextDueDives !== undefined) return { ok: false, reason: "invalid_care" } as const;
      }
    }

    const now = nowDate();
    if (input.care.length > 0) {
      await tx.insert(workOrderCare).values(
        input.care.map((row) => ({
          shopId: input.shopId,
          workOrderId: current.id,
          customerGearItemId: row.customerGearItemId ?? null,
          kind: row.kind,
          passed: row.passed,
          performedOn: row.performedOn.trim(),
          nextDueOn: row.passed ? trimmedOrNull(row.nextDueOn) : null,
          nextDueDives: row.passed ? (row.nextDueDives ?? null) : null,
          createdAt: now,
        })),
      );
    }

    const [updated] = await tx
      .update(workOrders)
      .set({
        outcome: input.outcome,
        outcomeNote,
        outcomeRecordedAt: now,
        outcomeRecordedByPersonId: input.actorPersonId ?? null,
        updatedAt: now,
      })
      .where(eq(workOrders.id, current.id))
      .returning();
    if (!updated) return { ok: false, reason: "not_found" } as const;

    await tx.insert(workOrderEvents).values({
      shopId: input.shopId,
      workOrderId: current.id,
      kind: "work_recorded",
      actorPersonId: input.actorPersonId ?? null,
      createdAt: now,
    });

    if (current.gearItemId && unitKind) {
      await writeUnitCare(tx, {
        shopId: input.shopId,
        gearItemId: current.gearItemId,
        unitKind,
        outcome: input.outcome,
        outcomeNote,
        care: input.care,
        actorPersonId: input.actorPersonId,
      });
    } else if (input.outcome === "done") {
      for (const row of input.care) {
        const field = customerDueField(row.kind);
        if (!row.passed || !field || !row.customerGearItemId) continue;
        await tx
          .update(customerGearItems)
          .set({ [field]: trimmedOrNull(row.nextDueOn), updatedAt: now })
          .where(
            and(
              eq(customerGearItems.id, row.customerGearItemId),
              eq(customerGearItems.shopId, input.shopId),
            ),
          );
      }
    }

    return { ok: true, workOrder: updated } as const;
  });
}

/**
 * A shop unit's half of the Work done record, through the register's own
 * writers. Separate so the rule reads in one place: passed checks become
 * service events, the unit returns only on a clean job that answers its
 * concern, and a condemned or unserviceable job keeps it off the wall with
 * the reason as its note.
 */
async function writeUnitCare(
  tx: DbExecutor,
  input: {
    shopId: string;
    gearItemId: string;
    unitKind: GearItemKind;
    outcome: WorkOrderOutcome;
    outcomeNote: string | null;
    care: readonly WorkOrderCareInput[];
    actorPersonId?: string;
  },
): Promise<void> {
  if (input.outcome === "condemned" || input.outcome === "unserviceable") {
    await setGearItemStatus(tx, {
      shopId: input.shopId,
      gearItemId: input.gearItemId,
      status: "needs_service",
      serviceNote: input.outcomeNote ?? undefined,
    });
    return;
  }
  if (input.outcome !== "done") return;

  const returns = workOrderReturnsUnitToService(input.unitKind, input.care);
  const passed = input.care.filter((row) => row.passed);
  for (const [index, row] of passed.entries()) {
    const outcome = await recordGearService(tx, {
      shopId: input.shopId,
      gearItemId: input.gearItemId,
      kind: row.kind,
      servicedOn: row.performedOn.trim(),
      nextDueOn: row.nextDueOn,
      nextDueDives: row.nextDueDives,
      recordedByPersonId: input.actorPersonId,
      // The last passed check carries the return, so the unit is back on the
      // wall only once every clock it earned is written.
      returnToService: returns && index === passed.length - 1,
    });
    // The rules were checked above against the same row; a refusal here is a
    // bug, and the transaction must not commit half a record.
    if (!outcome.ok) throw new Error(`recordGearService refused a checked row: ${outcome.reason}`);
  }
}
