import { and, asc, count, eq, inArray, isNull, max, ne, sql } from "drizzle-orm";
import type { AppDb, DbExecutor } from "@/db/client";
import { setGearItemStatus } from "@/db/gear/gear";
import {
  type CustomerGearItem,
  customerGearItems,
  gearItems,
  people,
  personRoles,
  shops,
  type WorkOrder,
  workOrderEvents,
  workOrderItems,
  workOrderLines,
  workOrders,
} from "@/db/schema/index";
import { STAFF_ROLES } from "@/lib/accounts/authz";
import type { GearItemKind, GearItemStatus } from "@/lib/gear/gear";
import {
  canMoveWorkOrder,
  customerDueFields,
  type WorkOrderStatus,
  type WorkOrderSubject,
} from "@/lib/gear/work-orders";
import { trimmedOrNull } from "@/lib/platform/text";
import { isValidCalendarDate } from "@/lib/time/calendar-date";
import { nowDate } from "@/lib/time/clock";

/**
 * Reads and writes for service work orders (ADR 20261008-gear-work-orders).
 *
 * Three invariants live here rather than in a surface:
 *
 * - **A ticket has exactly one subject** — a customer or a fleet unit — which
 *   the `work_orders_one_subject` check holds at the database and every writer
 *   here refuses before it gets there.
 * - **A status move is a recorded act.** Every write that changes status or
 *   technician appends a `work_order_events` row in the same transaction, so
 *   "who had it, and for how long" is read out of history rather than guessed
 *   from one mutable column.
 * - **No status move writes a clock.** Only the technician's "Work done"
 *   record (`recordWorkOrderWork`) does: each passed check on a shop unit goes
 *   through the register's own `recordGearService`, each on a customer's piece
 *   sets the matching due date from the day it was performed. Pickup writes
 *   nothing, and a job declined, unserviceable or condemned writes no clock.
 * - **A shop unit on the bench is out of the pool.** Opening a ticket on it
 *   sets it to `needs_service` with the reported problem as its note, through
 *   the register's own `setGearItemStatus`; deleting the ticket puts back what
 *   opening it changed.
 *
 * And one rule about people: every person a write names — the customer, the
 * technician — is checked against this shop inside the write, never trusted
 * off a form, and every read that joins a name joins it within the shop.
 */

/** The live-rows filter every read that means "this shop's tickets" carries. */
export const liveWorkOrder = () => isNull(workOrders.deletedAt);

/** The same, for a customer's own pieces. */
export const liveCustomerItem = () => isNull(customerGearItems.deletedAt);

/** And for a line, which a staffer deletes when it was typed in error. */
export const liveLine = () => isNull(workOrderLines.deletedAt);

/** Whose gear a ticket is about, read off the row. */
export function subjectOf(workOrder: Pick<WorkOrder, "gearItemId">): WorkOrderSubject {
  return workOrder.gearItemId ? "unit" : "customer";
}

/**
 * **A person a ticket may be about**: this shop's, not removed, not erased.
 * Writing a piece or a ticket onto a diver the shop erased would put fresh
 * personal records under a name the shop promised was gone.
 */
export async function isLivePersonAt(
  tx: DbExecutor,
  shopId: string,
  personId: string,
): Promise<boolean> {
  const [row] = await tx
    .select({ id: people.id })
    .from(people)
    .where(and(eq(people.id, personId), eq(people.shopId, shopId), isNull(people.anonymizedAt)))
    .limit(1);
  return row !== undefined;
}

/** **A person who may hold a ticket**: a live member of this shop's staff. */
async function isStaffAt(tx: DbExecutor, shopId: string, personId: string): Promise<boolean> {
  const [row] = await tx
    .select({ id: people.id })
    .from(people)
    .innerJoin(personRoles, eq(personRoles.personId, people.id))
    .where(
      and(
        eq(people.id, personId),
        eq(people.shopId, shopId),
        isNull(people.anonymizedAt),
        inArray(personRoles.role, [...STAFF_ROLES]),
      ),
    )
    .limit(1);
  return row !== undefined;
}

/**
 * Keep only the dates a piece of this kind has: a cylinder's two, or the one
 * service date. A date for the other shape is dropped rather than stored, so a
 * tank can never carry a "service due" nobody would act on.
 */
function piecesDates(
  kind: GearItemKind,
  input: { serviceDueOn?: string; inspectionDueOn?: string; hydroDueOn?: string },
):
  | { serviceDueOn: string | null; inspectionDueOn: string | null; hydroDueOn: string | null }
  | "invalid_date" {
  const kept = customerDueFields(kind);
  const dates = {
    serviceDueOn: kept.includes("serviceDueOn") ? trimmedOrNull(input.serviceDueOn) : null,
    inspectionDueOn: kept.includes("inspectionDueOn") ? trimmedOrNull(input.inspectionDueOn) : null,
    hydroDueOn: kept.includes("hydroDueOn") ? trimmedOrNull(input.hydroDueOn) : null,
  };
  for (const value of Object.values(dates)) {
    if (value && !isValidCalendarDate(value)) return "invalid_date";
  }
  return dates;
}

// ---------------------------------------------------------------------------
// A customer's own gear
// ---------------------------------------------------------------------------

export type CustomerGearItemInput = {
  shopId: string;
  personId: string;
  kind: GearItemKind;
  brandModel?: string;
  serialNumber?: string;
  note?: string;
  serviceDueOn?: string;
  /** A cylinder's next visual inspection; ignored on any other kind. */
  inspectionDueOn?: string;
  /** A cylinder's next hydro test; ignored on any other kind. */
  hydroDueOn?: string;
};

export type SaveCustomerGearItemOutcome =
  | { ok: true; item: CustomerGearItem }
  | { ok: false; reason: "not_found" | "invalid_date" };

/**
 * Record one piece of a diver's own kit on their record. The diver is checked
 * against this shop inside the write: a person id is never trusted off a form.
 */
export async function addCustomerGearItem(
  db: AppDb,
  input: CustomerGearItemInput,
): Promise<SaveCustomerGearItemOutcome> {
  const dates = piecesDates(input.kind, input);
  if (dates === "invalid_date") return { ok: false, reason: "invalid_date" };
  return db.transaction(async (tx) => {
    if (!(await isLivePersonAt(tx, input.shopId, input.personId))) {
      return { ok: false, reason: "not_found" } as const;
    }
    const [item] = await tx
      .insert(customerGearItems)
      .values({
        shopId: input.shopId,
        personId: input.personId,
        kind: input.kind,
        brandModel: trimmedOrNull(input.brandModel),
        serialNumber: trimmedOrNull(input.serialNumber),
        note: trimmedOrNull(input.note),
        ...dates,
      })
      .returning();
    return item ? ({ ok: true, item } as const) : ({ ok: false, reason: "not_found" } as const);
  });
}

export type DeleteCustomerGearItemOutcome =
  | { ok: true; deleted: CustomerGearItem }
  | { ok: false; reason: "not_found" | "on_open_work_order" };

/**
 * Take a piece off a diver's record — soft, like every other delete (ADR
 * 20260820-every-delete-is-soft).
 *
 * **Refuses a piece that is on an open ticket**, the call `deleteGearItem`
 * makes for a reserved unit and for the same reason: the shop physically has
 * it, and hiding the row would leave a technician holding a regulator the
 * record no longer admits to.
 */
export async function deleteCustomerGearItem(
  db: AppDb,
  input: { shopId: string; customerGearItemId: string; deletedByPersonId?: string },
): Promise<DeleteCustomerGearItemOutcome> {
  return db.transaction(async (tx) => {
    const [item] = await tx
      .select()
      .from(customerGearItems)
      .where(
        and(
          eq(customerGearItems.id, input.customerGearItemId),
          eq(customerGearItems.shopId, input.shopId),
          liveCustomerItem(),
        ),
      )
      .limit(1)
      .for("update");
    if (!item) return { ok: false, reason: "not_found" } as const;

    const [held] = await tx
      .select({ value: count() })
      .from(workOrderItems)
      .innerJoin(workOrders, eq(workOrders.id, workOrderItems.workOrderId))
      .where(
        and(
          eq(workOrderItems.customerGearItemId, item.id),
          eq(workOrders.shopId, input.shopId),
          liveWorkOrder(),
          sql`${workOrders.status} <> 'picked_up'`,
        ),
      );
    if ((held?.value ?? 0) > 0) return { ok: false, reason: "on_open_work_order" } as const;

    const [deleted] = await tx
      .update(customerGearItems)
      .set({
        deletedAt: nowDate(),
        deletedByPersonId: input.deletedByPersonId ?? null,
        updatedAt: nowDate(),
      })
      .where(eq(customerGearItems.id, item.id))
      .returning();
    return deleted
      ? ({ ok: true, deleted } as const)
      : ({ ok: false, reason: "not_found" } as const);
  });
}

/** One diver's own pieces, oldest first — the order they were recorded in. */
export async function listCustomerGearItems(
  db: AppDb,
  shopId: string,
  personId: string,
): Promise<CustomerGearItem[]> {
  return db
    .select()
    .from(customerGearItems)
    .where(
      and(
        eq(customerGearItems.shopId, shopId),
        eq(customerGearItems.personId, personId),
        liveCustomerItem(),
      ),
    )
    .orderBy(
      asc(customerGearItems.createdAt),
      asc(customerGearItems.kind),
      asc(customerGearItems.brandModel),
      asc(customerGearItems.id),
    );
}

// ---------------------------------------------------------------------------
// Tickets
// ---------------------------------------------------------------------------

export type CreateWorkOrderInput = {
  shopId: string;
  /** A customer's ticket: the diver, and the pieces of theirs it covers. */
  personId?: string;
  customerGearItemIds?: readonly string[];
  /** Or a bench ticket on one of the shop's own units. */
  gearItemId?: string;
  reportedProblem: string;
  promisedOn?: string;
  technicianPersonId?: string;
  actorPersonId?: string;
};

export type CreateWorkOrderOutcome =
  | { ok: true; workOrder: WorkOrder }
  | {
      ok: false;
      reason:
        | "no_subject"
        | "two_subjects"
        | "empty_problem"
        | "invalid_date"
        | "not_found"
        | "unknown_technician"
        | "no_items";
    };

/**
 * Open a ticket. One subject, at least one piece when that subject is a
 * customer, and a `created` history row — all in one transaction, so a ticket
 * never exists without the drop-off it records.
 *
 * The customer must be a live person of this shop and the technician a live
 * member of its staff, both checked here. A shop unit is taken off the wall in
 * the same write: `needs_service`, with the reported problem as its note, and
 * what it was before kept on the ticket so a delete can put it back.
 *
 * The ticket number is the shop's next, under a lock on the shop's row so two
 * counters opening tickets at once cannot both take the same number.
 */
export async function createWorkOrder(
  db: AppDb,
  input: CreateWorkOrderInput,
): Promise<CreateWorkOrderOutcome> {
  const reportedProblem = input.reportedProblem.trim();
  if (!reportedProblem) return { ok: false, reason: "empty_problem" };
  const promisedOn = trimmedOrNull(input.promisedOn);
  if (promisedOn && !isValidCalendarDate(promisedOn)) return { ok: false, reason: "invalid_date" };
  if (input.personId && input.gearItemId) return { ok: false, reason: "two_subjects" };
  if (!input.personId && !input.gearItemId) return { ok: false, reason: "no_subject" };
  const itemIds = [...new Set(input.customerGearItemIds ?? [])];
  if (input.personId && itemIds.length === 0) return { ok: false, reason: "no_items" };

  return db.transaction(async (tx) => {
    if (
      input.technicianPersonId &&
      !(await isStaffAt(tx, input.shopId, input.technicianPersonId))
    ) {
      return { ok: false, reason: "unknown_technician" } as const;
    }

    let unit: { id: string; status: GearItemStatus; serviceNote: string | null } | undefined;
    if (input.gearItemId) {
      [unit] = await tx
        .select({ id: gearItems.id, status: gearItems.status, serviceNote: gearItems.serviceNote })
        .from(gearItems)
        .where(
          and(
            eq(gearItems.id, input.gearItemId),
            eq(gearItems.shopId, input.shopId),
            isNull(gearItems.deletedAt),
          ),
        )
        .limit(1)
        .for("update");
      if (!unit) return { ok: false, reason: "not_found" } as const;
    }

    if (input.personId) {
      if (!(await isLivePersonAt(tx, input.shopId, input.personId))) {
        return { ok: false, reason: "not_found" } as const;
      }
      const owned = await tx
        .select({ id: customerGearItems.id })
        .from(customerGearItems)
        .where(
          and(
            inArray(customerGearItems.id, itemIds),
            eq(customerGearItems.shopId, input.shopId),
            eq(customerGearItems.personId, input.personId),
            liveCustomerItem(),
          ),
        );
      // Every piece must be this diver's own, live, and at this shop — a stale
      // tab must not be able to put somebody else's regulator on this ticket.
      if (owned.length !== itemIds.length) return { ok: false, reason: "not_found" } as const;
    }

    // The shop's row is the lock: ticket numbers are per shop and never reused.
    // `no key update`, not `update`: it still serializes with itself, and it
    // leaves alone the `KEY SHARE` every insert naming this shop takes on the
    // row (`self-declared-cards.ts` tells the deadlock `update` causes).
    await tx
      .select({ id: shops.id })
      .from(shops)
      .where(eq(shops.id, input.shopId))
      .for("no key update");
    const [highest] = await tx
      .select({ value: max(workOrders.number) })
      .from(workOrders)
      .where(eq(workOrders.shopId, input.shopId));

    const [workOrder] = await tx
      .insert(workOrders)
      .values({
        shopId: input.shopId,
        number: (highest?.value ?? 0) + 1,
        personId: input.personId ?? null,
        gearItemId: input.gearItemId ?? null,
        status: "received",
        reportedProblem,
        promisedOn,
        technicianPersonId: input.technicianPersonId ?? null,
        unitPriorStatus: unit?.status ?? null,
        unitPriorServiceNote: unit?.serviceNote ?? null,
        receivedAt: nowDate(),
      })
      .returning();
    if (!workOrder) return { ok: false, reason: "not_found" } as const;

    if (unit) {
      await pullUnitOffTheWall(tx, input.shopId, unit.id, reportedProblem);
    }

    if (itemIds.length > 0) {
      await tx.insert(workOrderItems).values(
        itemIds.map((customerGearItemId) => ({
          shopId: input.shopId,
          workOrderId: workOrder.id,
          customerGearItemId,
        })),
      );
    }

    await tx.insert(workOrderEvents).values({
      shopId: input.shopId,
      workOrderId: workOrder.id,
      kind: "created",
      toStatus: "received",
      technicianPersonId: input.technicianPersonId ?? null,
      actorPersonId: input.actorPersonId ?? null,
      createdAt: nowDate(),
    });

    return { ok: true, workOrder } as const;
  });
}

export type SetWorkOrderStatusOutcome =
  | { ok: true; workOrder: WorkOrder }
  | { ok: false; reason: "not_found" | "already" | "closed" };

/**
 * Move a ticket and stamp what the move means. **Nothing else.** A move —
 * pickup included — never writes a clock or changes a unit's status: that is
 * the "Work done" record's job (`recordWorkOrderWork`), and only with what the
 * technician confirmed.
 *
 * `ready_at` is kept when a ticket goes back on the bench: the first time the
 * shop said "ready" is a fact about how the job ran, and overwriting it would
 * quietly rewrite the history the events table exists to keep.
 */
export async function setWorkOrderStatus(
  db: AppDb,
  input: {
    shopId: string;
    workOrderId: string;
    status: WorkOrderStatus;
    actorPersonId?: string;
  },
): Promise<SetWorkOrderStatusOutcome> {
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
    if (current.status === input.status) return { ok: false, reason: "already" } as const;
    if (!canMoveWorkOrder(current.status, input.status, subjectOf(current))) {
      return { ok: false, reason: "closed" } as const;
    }

    const now = nowDate();
    const [updated] = await tx
      .update(workOrders)
      .set({
        status: input.status,
        readyAt: input.status === "ready" ? (current.readyAt ?? now) : current.readyAt,
        pickedUpAt: input.status === "picked_up" ? now : current.pickedUpAt,
        updatedAt: now,
      })
      .where(eq(workOrders.id, current.id))
      .returning();
    if (!updated) return { ok: false, reason: "not_found" } as const;

    await tx.insert(workOrderEvents).values({
      shopId: input.shopId,
      workOrderId: current.id,
      kind: "status_changed",
      fromStatus: current.status,
      toStatus: input.status,
      actorPersonId: input.actorPersonId ?? null,
      createdAt: now,
    });

    return { ok: true, workOrder: updated } as const;
  });
}

/**
 * Take a shop unit off the wall for the bench: `needs_service`, with the
 * reported problem as the note a packer reads, through the register's own
 * writer so the register and the ticket cannot disagree about how.
 */
async function pullUnitOffTheWall(
  tx: DbExecutor,
  shopId: string,
  gearItemId: string,
  reportedProblem: string,
): Promise<void> {
  await setGearItemStatus(tx, {
    shopId,
    gearItemId,
    status: "needs_service",
    serviceNote: reportedProblem,
  });
}

export type SaveWorkOrderOutcome =
  | { ok: true; workOrder: WorkOrder }
  | {
      ok: false;
      reason: "not_found" | "invalid_date" | "empty_problem" | "unknown_technician";
    };

/**
 * **Save the ticket's record in one write**: what came in, the day promised,
 * who has it, the bench notes and what the customer is told.
 *
 * One form and one Save on the ticket, so one transaction here — a half-saved
 * ticket (the notes but not the technician) is the state a single write rules
 * out. A hand-over is still its own history row, written only when the
 * technician actually changes, so saving the notes is never mistaken for
 * handing the ticket on.
 *
 * The technician must be a live member of this shop's staff, and a customer's
 * ticket must still be about a live person of this shop: the shop does not
 * keep writing onto a diver it has erased.
 */
export async function recordWorkOrder(
  db: AppDb,
  input: {
    shopId: string;
    workOrderId: string;
    reportedProblem: string;
    promisedOn?: string;
    technicianPersonId: string | null;
    technicianNotes?: string;
    workPerformed?: string;
    actorPersonId?: string;
  },
): Promise<SaveWorkOrderOutcome> {
  const reportedProblem = input.reportedProblem.trim();
  if (!reportedProblem) return { ok: false, reason: "empty_problem" };
  const promisedOn = trimmedOrNull(input.promisedOn);
  if (promisedOn && !isValidCalendarDate(promisedOn)) return { ok: false, reason: "invalid_date" };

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
    if (current.personId && !(await isLivePersonAt(tx, input.shopId, current.personId))) {
      return { ok: false, reason: "not_found" } as const;
    }
    const technicianChanged = current.technicianPersonId !== input.technicianPersonId;
    if (
      technicianChanged &&
      input.technicianPersonId &&
      !(await isStaffAt(tx, input.shopId, input.technicianPersonId))
    ) {
      return { ok: false, reason: "unknown_technician" } as const;
    }

    const now = nowDate();
    const [updated] = await tx
      .update(workOrders)
      .set({
        reportedProblem,
        promisedOn,
        technicianPersonId: input.technicianPersonId,
        technicianNotes: trimmedOrNull(input.technicianNotes),
        workPerformed: trimmedOrNull(input.workPerformed),
        updatedAt: now,
      })
      .where(eq(workOrders.id, current.id))
      .returning();
    if (!updated) return { ok: false, reason: "not_found" } as const;

    if (technicianChanged) {
      await tx.insert(workOrderEvents).values({
        shopId: input.shopId,
        workOrderId: current.id,
        kind: "technician_assigned",
        technicianPersonId: input.technicianPersonId,
        actorPersonId: input.actorPersonId ?? null,
        createdAt: now,
      });
    }
    return { ok: true, workOrder: updated } as const;
  });
}

export type DeleteWorkOrderOutcome =
  | { ok: true; deleted: WorkOrder }
  | { ok: false; reason: "not_found" };

/**
 * Delete a ticket raised in error — soft, with who (ADR
 * 20260820-every-delete-is-soft).
 *
 * **Symmetric for a shop unit.** Opening the ticket took the unit off the wall;
 * deleting it puts back what it was before — but only while nothing else has
 * spoken for the unit since: no work recorded on this ticket and its note
 * still the one this ticket wrote. While another open ticket holds the unit it
 * never goes back in service; it only gets that earlier hold's words back.
 */
export async function deleteWorkOrder(
  db: AppDb,
  input: { shopId: string; workOrderId: string; deletedByPersonId?: string },
): Promise<DeleteWorkOrderOutcome> {
  return db.transaction(async (tx) => {
    const now = nowDate();
    const [deleted] = await tx
      .update(workOrders)
      .set({
        deletedAt: now,
        deletedByPersonId: input.deletedByPersonId ?? null,
        updatedAt: now,
      })
      .where(
        and(
          eq(workOrders.id, input.workOrderId),
          eq(workOrders.shopId, input.shopId),
          liveWorkOrder(),
        ),
      )
      .returning();
    if (!deleted) return { ok: false, reason: "not_found" } as const;
    if (deleted.gearItemId && deleted.outcome === null && deleted.unitPriorStatus) {
      await putUnitBack(tx, deleted, deleted.gearItemId, deleted.unitPriorStatus);
    }
    return { ok: true, deleted } as const;
  });
}

async function putUnitBack(
  tx: DbExecutor,
  ticket: WorkOrder,
  gearItemId: string,
  priorStatus: GearItemStatus,
): Promise<void> {
  const [unit] = await tx
    .select({ status: gearItems.status, serviceNote: gearItems.serviceNote })
    .from(gearItems)
    .where(and(eq(gearItems.id, gearItemId), eq(gearItems.shopId, ticket.shopId)))
    .limit(1)
    .for("update");
  if (unit?.status !== "needs_service" || unit.serviceNote !== ticket.reportedProblem) {
    return;
  }
  const [otherOpen] = await tx
    .select({ value: count() })
    .from(workOrders)
    .where(
      and(
        eq(workOrders.shopId, ticket.shopId),
        eq(workOrders.gearItemId, gearItemId),
        ne(workOrders.id, ticket.id),
        liveWorkOrder(),
        ne(workOrders.status, "picked_up"),
      ),
    );
  // Another open ticket still holds the unit: it stays off the wall, and only
  // a prior hold's own words come back. Nothing puts it in service early.
  if ((otherOpen?.value ?? 0) > 0 && priorStatus !== "needs_service") return;
  await setGearItemStatus(tx, {
    shopId: ticket.shopId,
    gearItemId,
    status: priorStatus,
    serviceNote: ticket.unitPriorServiceNote ?? undefined,
  });
}

/**
 * Put a deleted ticket back on the board — and, for an open shop-unit ticket
 * with no work recorded, take the unit off the wall again, keeping what it is
 * now as what a later delete puts back.
 */
export async function restoreWorkOrder(
  db: AppDb,
  input: { shopId: string; workOrderId: string },
): Promise<DeleteWorkOrderOutcome> {
  return db.transaction(async (tx) => {
    const [ticket] = await tx
      .select()
      .from(workOrders)
      .where(and(eq(workOrders.id, input.workOrderId), eq(workOrders.shopId, input.shopId)))
      .limit(1)
      .for("update");
    if (!ticket) return { ok: false, reason: "not_found" } as const;

    let prior: { status: GearItemStatus; serviceNote: string | null } | undefined;
    const pulls =
      ticket.deletedAt !== null &&
      ticket.gearItemId !== null &&
      ticket.outcome === null &&
      ticket.status !== "picked_up";
    if (pulls && ticket.gearItemId) {
      [prior] = await tx
        .select({ status: gearItems.status, serviceNote: gearItems.serviceNote })
        .from(gearItems)
        .where(
          and(
            eq(gearItems.id, ticket.gearItemId),
            eq(gearItems.shopId, input.shopId),
            isNull(gearItems.deletedAt),
          ),
        )
        .limit(1)
        .for("update");
    }

    const [restored] = await tx
      .update(workOrders)
      .set({
        deletedAt: null,
        deletedByPersonId: null,
        ...(prior
          ? { unitPriorStatus: prior.status, unitPriorServiceNote: prior.serviceNote }
          : {}),
        updatedAt: nowDate(),
      })
      .where(eq(workOrders.id, ticket.id))
      .returning();
    if (!restored) return { ok: false, reason: "not_found" } as const;
    if (prior && ticket.gearItemId) {
      await pullUnitOffTheWall(tx, input.shopId, ticket.gearItemId, ticket.reportedProblem);
    }
    return { ok: true, deleted: restored } as const;
  });
}

// ---------------------------------------------------------------------------
// Lines
// ---------------------------------------------------------------------------
