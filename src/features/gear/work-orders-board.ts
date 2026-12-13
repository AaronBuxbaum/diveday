import { and, asc, count, desc, eq, inArray, ne, type SQL, sql } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import type { AppDb } from "@/db/client";
import { type OffsetPage, offsetPage } from "@/db/platform/paging";
import {
  gearItems,
  includingRemoved,
  peopleWithRemoved,
  workOrderItems,
  workOrderLines,
  workOrders,
} from "@/db/schema/index";
import {
  type WorkOrderOutcome,
  type WorkOrderStatus,
  workOrderIsLate,
  workOrderLineTotalCents,
  workOrderStatusRank,
} from "@/lib/gear/work-orders";
import type { CalendarDate } from "@/lib/time/calendar-date";
import { nowDate } from "@/lib/time/clock";
import { liveLine, liveWorkOrder } from "./work-orders";

/**
 * The bench's board and its picked-up history: the open tickets in counter order and the
 * collected ones latest first, each row with its pieces and its total.
 */

export type WorkOrderBoardRow = {
  id: string;
  /** The shop's ticket number, what the tag and a phone call use. */
  number: number;
  status: WorkOrderStatus;
  /** How the job ended, once the Work done record says so. */
  outcome: WorkOrderOutcome | null;
  /** The diver whose gear it is, when the ticket is a customer's. */
  personId: string | null;
  personName: string | null;
  /** The shop's own unit, when it is a bench ticket. */
  gearItemId: string | null;
  gearItemLabel: string | null;
  reportedProblem: string;
  promisedOn: CalendarDate | null;
  late: boolean;
  technicianName: string | null;
  pieceCount: number;
  totalCents: number;
  receivedAt: Date;
};

export type WorkOrderBoardGroup = { status: WorkOrderStatus; rows: WorkOrderBoardRow[] };

/**
 * The board: every open ticket grouped by status in counter order, then the
 * most recently collected ones.
 *
 * Open groups are **not paged**, because the open set is the shop's actual
 * bench and a shop with more tickets open than fit on a page has a problem a
 * pager would hide. The collected group is capped in the query instead, which
 * is the half that grows without bound; the rest of it is the Collected view
 * ({@link collectedWorkOrdersPage}), and `collectedCount` is that view's chip.
 */
export async function workOrderBoard(
  db: AppDb,
  shopId: string,
  options: { todayLocal: CalendarDate; collectedLimit?: number },
): Promise<{ groups: WorkOrderBoardGroup[]; openCount: number; collectedCount: number }> {
  const collectedLimit = options.collectedLimit ?? 20;
  const [open, collected, collectedCount] = await Promise.all([
    boardRows(db, shopId, ne(workOrders.status, "picked_up")).orderBy(...INTAKE_ORDER),
    boardRows(db, shopId, eq(workOrders.status, "picked_up"))
      .orderBy(...PICKUP_ORDER)
      .limit(collectedLimit),
    countCollected(db, shopId),
  ]);
  const assembled = await assembleBoardRows(db, [...open, ...collected], options.todayLocal);

  const groups: WorkOrderBoardGroup[] = [];
  for (const status of [...new Set(assembled.map((row) => row.status))].sort(
    (left, right) => workOrderStatusRank(left) - workOrderStatusRank(right),
  )) {
    groups.push({ status, rows: assembled.filter((row) => row.status === status) });
  }
  return { groups, openCount: open.length, collectedCount };
}

/**
 * Every collected ticket, latest pickup first, one page at a time: the bench's history,
 * for the customer who asks what was done to their regulator in March.
 */
export async function collectedWorkOrdersPage(
  db: AppDb,
  shopId: string,
  options: { todayLocal: CalendarDate; page?: number; pageSize?: number },
): Promise<OffsetPage<WorkOrderBoardRow>> {
  const page = await offsetPage({
    page: options.page,
    pageSize: options.pageSize ?? 50,
    countRows: () => countCollected(db, shopId),
    fetchRows: (offset, limit) =>
      boardRows(db, shopId, eq(workOrders.status, "picked_up"))
        .orderBy(...PICKUP_ORDER)
        .offset(offset)
        .limit(limit),
  });
  return { ...page, rows: await assembleBoardRows(db, page.rows, options.todayLocal) };
}

const INTAKE_ORDER = [
  desc(workOrders.receivedAt),
  asc(workOrders.reportedProblem),
  asc(workOrders.id),
] as const;
const PICKUP_ORDER = [sql`${workOrders.pickedUpAt} desc nulls last`, asc(workOrders.id)] as const;

async function countCollected(db: AppDb, shopId: string): Promise<number> {
  const [row] = await db
    .select({ value: count() })
    .from(workOrders)
    .where(and(eq(workOrders.shopId, shopId), liveWorkOrder(), eq(workOrders.status, "picked_up")));
  return Number(row?.value ?? 0);
}

/** A board row's own columns, for one shop's live tickets narrowed by `where`. */
function boardRows(db: AppDb, shopId: string, where: SQL) {
  const technician = alias(includingRemoved(peopleWithRemoved), "work_order_technician");
  return (
    db
      .select({
        id: workOrders.id,
        number: workOrders.number,
        status: workOrders.status,
        outcome: workOrders.outcome,
        personId: workOrders.personId,
        personName: peopleWithRemoved.fullName,
        gearItemId: workOrders.gearItemId,
        gearItemLabel: gearItems.label,
        reportedProblem: workOrders.reportedProblem,
        promisedOn: workOrders.promisedOn,
        technicianName: technician.fullName,
        receivedAt: workOrders.receivedAt,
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
      .where(and(eq(workOrders.shopId, shopId), liveWorkOrder(), where))
      .$dynamic()
  );
}

type BoardRowColumns = Awaited<ReturnType<typeof boardRows>>[number];

async function assembleBoardRows(
  db: AppDb,
  rows: readonly BoardRowColumns[],
  todayLocal: CalendarDate,
): Promise<WorkOrderBoardRow[]> {
  const ids = rows.map((row) => row.id);
  const [totals, pieces] = await Promise.all([lineTotals(db, ids), pieceCounts(db, ids)]);
  return rows.map((row) => ({
    ...row,
    late: workOrderIsLate({ status: row.status, promisedOn: row.promisedOn, todayLocal }),
    pieceCount: pieces.get(row.id) ?? 0,
    totalCents: totals.get(row.id) ?? 0,
  }));
}

async function lineTotals(db: AppDb, workOrderIds: string[]): Promise<Map<string, number>> {
  if (workOrderIds.length === 0) return new Map();
  const rows = await db
    .select({
      workOrderId: workOrderLines.workOrderId,
      quantityHundredths: workOrderLines.quantityHundredths,
      unitAmountCents: workOrderLines.unitAmountCents,
    })
    .from(workOrderLines)
    .where(and(inArray(workOrderLines.workOrderId, workOrderIds), liveLine()));
  const totals = new Map<string, number>();
  for (const row of rows) {
    totals.set(row.workOrderId, (totals.get(row.workOrderId) ?? 0) + workOrderLineTotalCents(row));
  }
  return totals;
}

async function pieceCounts(db: AppDb, workOrderIds: string[]): Promise<Map<string, number>> {
  if (workOrderIds.length === 0) return new Map();
  const rows = await db
    .select({ workOrderId: workOrderItems.workOrderId, value: count() })
    .from(workOrderItems)
    .where(inArray(workOrderItems.workOrderId, workOrderIds))
    .groupBy(workOrderItems.workOrderId);
  return new Map(rows.map((row) => [row.workOrderId, Number(row.value)]));
}

/** The deleted tickets, newest first — the way back from a mistaken delete. */
export async function listDeletedWorkOrders(
  db: AppDb,
  shopId: string,
  options: { limit?: number } = {},
): Promise<{ id: string; reportedProblem: string; personName: string | null; deletedAt: Date }[]> {
  const rows = await db
    .select({
      id: workOrders.id,
      reportedProblem: workOrders.reportedProblem,
      personName: peopleWithRemoved.fullName,
      gearItemLabel: gearItems.label,
      deletedAt: workOrders.deletedAt,
    })
    .from(workOrders)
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
    .where(and(eq(workOrders.shopId, shopId), sql`${workOrders.deletedAt} is not null`))
    .orderBy(desc(workOrders.deletedAt), asc(workOrders.number))
    .limit(options.limit ?? 25);
  return rows.map((row) => ({
    id: row.id,
    reportedProblem: row.reportedProblem,
    personName: row.personName ?? row.gearItemLabel,
    deletedAt: row.deletedAt ?? nowDate(),
  }));
}
