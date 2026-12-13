import { and, eq } from "drizzle-orm";
import type { AppDb } from "@/db/client";
import {
  type WorkOrderLine,
  type WorkOrderLineKindValue,
  workOrderLines,
  workOrders,
} from "@/db/schema/index";
import { WORK_ORDER_MAX_UNIT_AMOUNT_CENTS } from "@/lib/gear/work-orders";
import { nowDate } from "@/lib/time/clock";
import { liveLine, liveWorkOrder } from "./work-orders";

export type SaveWorkOrderLineOutcome =
  | { ok: true; line: WorkOrderLine }
  | {
      ok: false;
      reason: "not_found" | "empty_description" | "invalid_quantity" | "invalid_amount";
    };

function checkedLine(input: {
  description: string;
  quantityHundredths: number;
  unitAmountCents: number;
}): { reason: "empty_description" | "invalid_quantity" | "invalid_amount" } | null {
  if (!input.description.trim()) return { reason: "empty_description" };
  if (!Number.isInteger(input.quantityHundredths) || input.quantityHundredths <= 0) {
    return { reason: "invalid_quantity" };
  }
  if (
    !Number.isInteger(input.unitAmountCents) ||
    input.unitAmountCents < 0 ||
    input.unitAmountCents > WORK_ORDER_MAX_UNIT_AMOUNT_CENTS
  ) {
    return { reason: "invalid_amount" };
  }
  return null;
}

/** Add a part or an hour at the bench to a ticket. */
export async function addWorkOrderLine(
  db: AppDb,
  input: {
    shopId: string;
    workOrderId: string;
    kind: WorkOrderLineKindValue;
    description: string;
    quantityHundredths: number;
    unitAmountCents: number;
  },
): Promise<SaveWorkOrderLineOutcome> {
  const refused = checkedLine(input);
  if (refused) return { ok: false, ...refused };
  return db.transaction(async (tx) => {
    const [order] = await tx
      .select({ id: workOrders.id })
      .from(workOrders)
      .where(
        and(
          eq(workOrders.id, input.workOrderId),
          eq(workOrders.shopId, input.shopId),
          liveWorkOrder(),
        ),
      )
      .limit(1);
    if (!order) return { ok: false, reason: "not_found" } as const;
    const [line] = await tx
      .insert(workOrderLines)
      .values({
        shopId: input.shopId,
        workOrderId: order.id,
        kind: input.kind,
        description: input.description.trim(),
        quantityHundredths: input.quantityHundredths,
        unitAmountCents: input.unitAmountCents,
      })
      .returning();
    return line ? ({ ok: true, line } as const) : ({ ok: false, reason: "not_found" } as const);
  });
}

/** Correct a line in place. */
export async function editWorkOrderLine(
  db: AppDb,
  input: {
    shopId: string;
    workOrderLineId: string;
    kind: WorkOrderLineKindValue;
    description: string;
    quantityHundredths: number;
    unitAmountCents: number;
  },
): Promise<SaveWorkOrderLineOutcome> {
  const refused = checkedLine(input);
  if (refused) return { ok: false, ...refused };
  const [line] = await db
    .update(workOrderLines)
    .set({
      kind: input.kind,
      description: input.description.trim(),
      quantityHundredths: input.quantityHundredths,
      unitAmountCents: input.unitAmountCents,
      updatedAt: nowDate(),
    })
    .where(
      and(
        eq(workOrderLines.id, input.workOrderLineId),
        eq(workOrderLines.shopId, input.shopId),
        liveLine(),
      ),
    )
    .returning();
  return line ? { ok: true, line } : { ok: false, reason: "not_found" };
}

/** Delete a line — soft, so a ticket's quote keeps its own history. */
export async function deleteWorkOrderLine(
  db: AppDb,
  input: { shopId: string; workOrderLineId: string },
): Promise<SaveWorkOrderLineOutcome> {
  const [line] = await db
    .update(workOrderLines)
    .set({ deletedAt: nowDate(), updatedAt: nowDate() })
    .where(
      and(
        eq(workOrderLines.id, input.workOrderLineId),
        eq(workOrderLines.shopId, input.shopId),
        liveLine(),
      ),
    )
    .returning();
  return line ? { ok: true, line } : { ok: false, reason: "not_found" };
}

// ---------------------------------------------------------------------------
// Reads
// ---------------------------------------------------------------------------
