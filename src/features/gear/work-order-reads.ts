import { and, asc, count, desc, eq, inArray, isNull } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import type { AppDb } from "@/db/client";
import { personSearchMatch } from "@/db/people/person-search";
import {
  type CustomerGearItem,
  customerGearItems,
  gearItems,
  includingRemoved,
  people,
  peopleWithRemoved,
  personRoles,
  type WorkOrder,
  type WorkOrderCare,
  type WorkOrderEvent,
  type WorkOrderLine,
  workOrderCare,
  workOrderEvents,
  workOrderItems,
  workOrderLines,
  workOrders,
} from "@/db/schema/index";
import type { GearItemKind, GearItemStatus } from "@/lib/gear/gear";
import {
  type WorkOrderStatus,
  type WorkOrderSubject,
  workOrderIsLate,
  workOrderTotalCents,
} from "@/lib/gear/work-orders";
import type { CalendarDate } from "@/lib/time/calendar-date";
import { liveCustomerItem, liveLine, liveWorkOrder, subjectOf } from "./work-orders";

export type WorkOrderCustomer = {
  id: string;
  fullName: string;
  email: string | null;
  pieceCount: number;
};

/**
 * The new-ticket form's "whose gear is it?" search — the shop's own divers, by
 * the one predicate every staff person box uses (`personSearchMatch`), with
 * how many pieces each already has on file so the counter can tell two people
 * of the same name apart by what they own.
 */
export async function searchWorkOrderCustomers(
  db: AppDb,
  shopId: string,
  query: string,
  options: { limit?: number } = {},
): Promise<WorkOrderCustomer[]> {
  const trimmed = query.trim();
  if (!trimmed) return [];
  const rows = await db
    .selectDistinct({ id: people.id, fullName: people.fullName, email: people.email })
    .from(people)
    .innerJoin(personRoles, eq(personRoles.personId, people.id))
    .where(
      and(
        eq(people.shopId, shopId),
        eq(personRoles.role, "diver"),
        personSearchMatch(people, { shopId, query: trimmed }),
      ),
    )
    .orderBy(asc(people.fullName), asc(people.id))
    .limit(options.limit ?? 6);
  if (rows.length === 0) return [];
  const counts = await db
    .select({ personId: customerGearItems.personId, value: count() })
    .from(customerGearItems)
    .where(
      and(
        eq(customerGearItems.shopId, shopId),
        inArray(
          customerGearItems.personId,
          rows.map((row) => row.id),
        ),
        liveCustomerItem(),
      ),
    )
    .groupBy(customerGearItems.personId);
  const byPerson = new Map(counts.map((row) => [row.personId, Number(row.value)]));
  return rows.map((row) => ({ ...row, pieceCount: byPerson.get(row.id) ?? 0 }));
}

/** The shop's own units a bench ticket may be opened on, tag order. */
export async function listBenchUnits(
  db: AppDb,
  shopId: string,
): Promise<{ id: string; label: string; kind: GearItemKind }[]> {
  return db
    .select({ id: gearItems.id, label: gearItems.label, kind: gearItems.kind })
    .from(gearItems)
    .where(and(eq(gearItems.shopId, shopId), isNull(gearItems.deletedAt)))
    .orderBy(asc(gearItems.label));
}

export type WorkOrderDetail = {
  workOrder: WorkOrder;
  subject: WorkOrderSubject;
  personName: string | null;
  gearItemLabel: string | null;
  gearItemKind: GearItemKind | null;
  /** A shop unit's register status now, and the note a packer reads. */
  gearItemStatus: GearItemStatus | null;
  gearItemServiceNote: string | null;
  technicianName: string | null;
  pieces: CustomerGearItem[];
  /** The Work done record's checks, once recorded. */
  care: WorkOrderCare[];
  lines: WorkOrderLine[];
  totalCents: number;
  events: (WorkOrderEvent & { actorName: string | null; technicianName: string | null })[];
  late: boolean;
};

/**
 * One ticket, whole: its subject, the pieces on it, its lines and total, and
 * its history.
 *
 * Deliberately **not** filtered to live rows, like a unit's own record (ADR
 * 20260823, the amendment to 20260815-minimal-gear-register): a deleted ticket
 * stays readable, read-only, with the way back on it, because the shop may
 * still be asked what happened to that regulator.
 */
export async function getWorkOrderDetail(
  db: AppDb,
  shopId: string,
  workOrderId: string,
  options: { todayLocal: CalendarDate },
): Promise<WorkOrderDetail | null> {
  const technician = alias(includingRemoved(peopleWithRemoved), "work_order_technician");
  const [row] = await db
    .select({
      workOrder: workOrders,
      personName: peopleWithRemoved.fullName,
      gearItemLabel: gearItems.label,
      gearItemKind: gearItems.kind,
      gearItemStatus: gearItems.status,
      gearItemServiceNote: gearItems.serviceNote,
      technicianName: technician.fullName,
    })
    .from(workOrders)
    // Every join is within the ticket's own shop, so a foreign id that ever
    // reached a column renders as nobody rather than as somebody else's name.
    .leftJoin(
      includingRemoved(peopleWithRemoved),
      and(
        eq(peopleWithRemoved.id, workOrders.personId),
        eq(peopleWithRemoved.shopId, workOrders.shopId),
      ),
    )
    .leftJoin(
      gearItems,
      and(eq(gearItems.id, workOrders.gearItemId), eq(gearItems.shopId, workOrders.shopId)),
    )
    .leftJoin(
      technician,
      and(
        eq(technician.id, workOrders.technicianPersonId),
        eq(technician.shopId, workOrders.shopId),
      ),
    )
    .where(and(eq(workOrders.id, workOrderId), eq(workOrders.shopId, shopId)))
    .limit(1);
  if (!row) return null;

  const actor = alias(includingRemoved(peopleWithRemoved), "work_order_actor");
  const eventTechnician = alias(includingRemoved(peopleWithRemoved), "work_order_event_technician");
  const [pieces, lines, events, care] = await Promise.all([
    db
      .select({ item: customerGearItems })
      .from(workOrderItems)
      .innerJoin(customerGearItems, eq(customerGearItems.id, workOrderItems.customerGearItemId))
      // Shop-scoped as well as ticket-scoped: the parent was already checked
      // against this shop, and a child read that leans on that check is one
      // refactor away from being the hole.
      .where(and(eq(workOrderItems.workOrderId, workOrderId), eq(workOrderItems.shopId, shopId)))
      .orderBy(
        asc(customerGearItems.createdAt),
        asc(customerGearItems.kind),
        asc(customerGearItems.brandModel),
        asc(customerGearItems.id),
      ),
    db
      .select()
      .from(workOrderLines)
      .where(
        and(
          eq(workOrderLines.workOrderId, workOrderId),
          eq(workOrderLines.shopId, shopId),
          liveLine(),
        ),
      )
      .orderBy(
        asc(workOrderLines.createdAt),
        asc(workOrderLines.description),
        asc(workOrderLines.id),
      ),
    db
      .select({
        event: workOrderEvents,
        actorName: actor.fullName,
        technicianName: eventTechnician.fullName,
      })
      .from(workOrderEvents)
      .leftJoin(
        actor,
        and(eq(actor.id, workOrderEvents.actorPersonId), eq(actor.shopId, workOrderEvents.shopId)),
      )
      .leftJoin(
        eventTechnician,
        and(
          eq(eventTechnician.id, workOrderEvents.technicianPersonId),
          eq(eventTechnician.shopId, workOrderEvents.shopId),
        ),
      )
      .where(and(eq(workOrderEvents.workOrderId, workOrderId), eq(workOrderEvents.shopId, shopId)))
      .orderBy(asc(workOrderEvents.seq)),
    db
      .select()
      .from(workOrderCare)
      .where(and(eq(workOrderCare.workOrderId, workOrderId), eq(workOrderCare.shopId, shopId)))
      .orderBy(
        asc(workOrderCare.createdAt),
        asc(workOrderCare.customerGearItemId),
        asc(workOrderCare.kind),
        asc(workOrderCare.id),
      ),
  ]);

  return {
    workOrder: row.workOrder,
    subject: subjectOf(row.workOrder),
    personName: row.personName,
    gearItemLabel: row.gearItemLabel,
    gearItemKind: row.gearItemKind,
    gearItemStatus: row.gearItemStatus,
    gearItemServiceNote: row.gearItemServiceNote,
    technicianName: row.technicianName,
    pieces: pieces.map((piece) => piece.item),
    care,
    lines,
    totalCents: workOrderTotalCents(lines),
    events: events.map((entry) => ({
      ...entry.event,
      actorName: entry.actorName,
      technicianName: entry.technicianName,
    })),
    late: workOrderIsLate({
      status: row.workOrder.status,
      promisedOn: row.workOrder.promisedOn,
      todayLocal: options.todayLocal,
    }),
  };
}

export type DiverWorkOrderRow = {
  id: string;
  number: number;
  status: WorkOrderStatus;
  reportedProblem: string;
  promisedOn: CalendarDate | null;
  late: boolean;
  receivedAt: Date;
  /** The diver's own pieces on this ticket, so the record files it under them. */
  pieceIds: string[];
};

/** One diver's own tickets, newest first — their section of the diver record. */
export async function listWorkOrdersForPerson(
  db: AppDb,
  shopId: string,
  personId: string,
  options: { todayLocal: CalendarDate; limit?: number },
): Promise<DiverWorkOrderRow[]> {
  const rows = await db
    .select({
      id: workOrders.id,
      number: workOrders.number,
      status: workOrders.status,
      reportedProblem: workOrders.reportedProblem,
      promisedOn: workOrders.promisedOn,
      receivedAt: workOrders.receivedAt,
    })
    .from(workOrders)
    .where(and(eq(workOrders.shopId, shopId), eq(workOrders.personId, personId), liveWorkOrder()))
    .orderBy(desc(workOrders.receivedAt), asc(workOrders.reportedProblem), asc(workOrders.id))
    .limit(options.limit ?? 10);
  const pieces =
    rows.length === 0
      ? []
      : await db
          .select({
            workOrderId: workOrderItems.workOrderId,
            pieceId: workOrderItems.customerGearItemId,
          })
          .from(workOrderItems)
          .where(
            and(
              eq(workOrderItems.shopId, shopId),
              inArray(
                workOrderItems.workOrderId,
                rows.map((row) => row.id),
              ),
            ),
          );
  return rows.map((row) => ({
    ...row,
    pieceIds: pieces.filter((piece) => piece.workOrderId === row.id).map((piece) => piece.pieceId),
    late: workOrderIsLate({
      status: row.status,
      promisedOn: row.promisedOn,
      todayLocal: options.todayLocal,
    }),
  }));
}
