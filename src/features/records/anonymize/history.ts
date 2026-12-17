import { and, eq, inArray, isNotNull, ne, or, sql } from "drizzle-orm";
import type { AppTransaction } from "@/db/client";
import {
  customerGearItems,
  gearReservations,
  importedPaymentHistory,
  priorGearAssignments,
  priorVisits,
  workOrderLines,
  workOrders,
} from "@/db/schema/index";
import { forgetTrainingPlanPeople } from "@/db/training/training-plan-privacy";
import { forgetClaudeCallContent } from "@/features/ai/claude-call-content";
import { REDACTED_TEXT } from "@/features/records/anonymization";
import type { ScrubSectionContext } from "@/features/records/anonymize/context";
import type { ProcessorErasureTargetInput } from "@/features/records/processor-erasure";

export async function scrubImportedHistory(
  tx: AppTransaction,
  ctx: ScrubSectionContext,
): Promise<ProcessorErasureTargetInput[]> {
  const { shopId, personId, retire } = ctx;
  // The visit count is the shop's history; every label came from the prior system. `dedupe_key` may embed its reference.
  await tx
    .update(priorVisits)
    .set({
      title: null,
      statusLabel: null,
      amountLabel: null,
      sourceLabel: null,
      sourceReference: null,
      dedupeKey: sql<string>`'redacted-' || gen_random_uuid()::text`,
    })
    .where(and(eq(priorVisits.shopId, shopId), eq(priorVisits.personId, personId)));

  // The prior system's labels, references and receipt document about this diver's money go (the export
  // carries this table). `amount_cents` and `currency` stay: the shop's own money, naming nobody.
  const importedPayments = await tx
    .select({
      id: importedPaymentHistory.id,
      receiptDocumentUrl: importedPaymentHistory.receiptDocumentUrl,
    })
    .from(importedPaymentHistory)
    .where(
      and(eq(importedPaymentHistory.shopId, shopId), eq(importedPaymentHistory.personId, personId)),
    );
  for (const payment of importedPayments)
    await retire("payment_receipt", payment.receiptDocumentUrl);
  if (importedPayments.length)
    await tx
      .update(importedPaymentHistory)
      .set({
        title: null,
        statusLabel: null,
        amountLabel: null,
        paymentReference: null,
        receiptReference: null,
        receiptDocumentUrl: null,
        sourceLabel: null,
        sourceReference: null,
        stripeReference: null,
        dedupeKey: sql<string>`'redacted-' || gen_random_uuid()::text`,
      })
      .where(
        inArray(
          importedPaymentHistory.id,
          importedPayments.map((payment) => payment.id),
        ),
      );

  // The rental history's free text and references go; the window and unit are the register's record.
  await tx
    .update(priorGearAssignments)
    .set({
      statusLabel: null,
      sourceReference: null,
      note: null,
      dedupeKey: sql<string>`'redacted-' || gen_random_uuid()::text`,
    })
    .where(
      and(eq(priorGearAssignments.shopId, shopId), eq(priorGearAssignments.personId, personId)),
    );
  return [];
}

export async function scrubGearRegister(
  tx: AppTransaction,
  ctx: ScrubSectionContext,
): Promise<ProcessorErasureTargetInput[]> {
  const { shopId, personId, bookingIds, owned } = ctx;
  // Staff prose about a rental goes; the reservation and outcome stay. Both holder shapes
  // (`gear_reservations_one_holder`). Redacted, not cleared, behind a `service_concern`, so a flagged unit
  // never reads as "nobody said".
  const clearedReturnNote = sql`case when ${gearReservations.returnOutcome} = 'service_concern' then ${REDACTED_TEXT} else null end`;
  await tx
    .update(gearReservations)
    .set({ returnNote: clearedReturnNote })
    .where(
      and(
        eq(gearReservations.shopId, shopId),
        eq(gearReservations.personId, personId),
        isNotNull(gearReservations.returnNote),
        ne(gearReservations.returnNote, REDACTED_TEXT),
      ),
    );
  if (owned) {
    await tx
      .update(gearReservations)
      .set({ returnNote: clearedReturnNote })
      .where(
        and(
          eq(gearReservations.shopId, shopId),
          inArray(gearReservations.bookingId, bookingIds),
          isNotNull(gearReservations.returnNote),
          ne(gearReservations.returnNote, REDACTED_TEXT),
        ),
      );
  }
  return [];
}

export async function scrubBench(
  tx: AppTransaction,
  ctx: ScrubSectionContext,
): Promise<ProcessorErasureTargetInput[]> {
  const { shopId, personId } = ctx;
  // Work orders (ADR 20261008-gear-work-orders): what the shop did and charged stays; words written in this
  // person's presence go. `reported_problem` is NOT NULL, so redacted; line descriptions too. The piece keeps
  // kind and model and loses the note and serial number.
  await tx
    .update(customerGearItems)
    .set({ note: null, serialNumber: null })
    .where(
      and(
        eq(customerGearItems.shopId, shopId),
        eq(customerGearItems.personId, personId),
        or(isNotNull(customerGearItems.note), isNotNull(customerGearItems.serialNumber)),
      ),
    );
  await tx
    .update(workOrderLines)
    .set({ description: REDACTED_TEXT })
    .where(
      and(
        eq(workOrderLines.shopId, shopId),
        ne(workOrderLines.description, REDACTED_TEXT),
        inArray(
          workOrderLines.workOrderId,
          tx
            .select({ id: workOrders.id })
            .from(workOrders)
            .where(and(eq(workOrders.shopId, shopId), eq(workOrders.personId, personId))),
        ),
      ),
    );
  await tx
    .update(workOrders)
    .set({
      reportedProblem: REDACTED_TEXT,
      technicianNotes: null,
      workPerformed: null,
      outcomeNote: null,
    })
    .where(
      and(
        eq(workOrders.shopId, shopId),
        eq(workOrders.personId, personId),
        ne(workOrders.reportedProblem, REDACTED_TEXT),
      ),
    );
  return [];
}

/** Planning assignments are personal records, not a permanent group history. */
export async function scrubTrainingPlans(
  tx: AppTransaction,
  ctx: ScrubSectionContext,
): Promise<ProcessorErasureTargetInput[]> {
  const chain = [ctx.personId, ...ctx.mergedShellIds];
  await forgetTrainingPlanPeople(tx, ctx.shopId, chain);
  return [];
}

/** Debugging text that quotes divers with no key to any of them, so every row for the shop goes. */
export async function scrubClaudeCallContent(
  tx: AppTransaction,
  ctx: ScrubSectionContext,
): Promise<ProcessorErasureTargetInput[]> {
  await forgetClaudeCallContent(tx, { shopId: ctx.shopId, now: ctx.now });
  return [];
}
