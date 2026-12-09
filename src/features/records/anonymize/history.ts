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

/** The erasure's "imported history" sweep. */
export async function scrubImportedHistory(
  tx: AppTransaction,
  ctx: ScrubSectionContext,
): Promise<ProcessorErasureTargetInput[]> {
  const { shopId, personId, retire } = ctx;
  // The count of visits is the shop's own history; every label on them came out
  // of the diver's rows in the prior system. `dedupe_key` is NOT NULL and
  // unique per (shop, person), and can embed the source's own reference.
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

  // The payment trail beside those visits, and the larger of the two. Every
  // label on it is the prior system's words about this diver's money, the
  // references are that system's own handles on them, and
  // `receipt_document_url` points at a re-stored receipt document that will
  // usually render the buyer's name. `imported_payment_history` is also carried
  // out of the shop by `src/db/export/index.ts` in both bundles, so an unerased row
  // here leaves the building with the next export — the same failure the
  // last-minute deal log had.
  //
  // `amount_cents` and `currency` stay. They are the only two columns on this
  // table the shop reads as its own money rather than as a sentence about a
  // person: the unverified-import slice of the financial aggregates is built
  // from them, and a total is not a fact about who paid it. The verbatim
  // `amount_label` beside them goes, for the reason it goes on `prior_visits`.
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

  // The imported rental history, the same shape one table over: `note`,
  // `status_label` and `source_reference` are the prior system's free text
  // about this diver's rentals, and `dedupe_key` can embed its reference. The
  // assignment window and the unit stay — which unit was out and when is the
  // register's own record, and it names nobody once the words are gone.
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

/** The erasure's "gear register" sweep. */
export async function scrubGearRegister(
  tx: AppTransaction,
  ctx: ScrubSectionContext,
): Promise<ProcessorErasureTargetInput[]> {
  const { shopId, personId, bookingIds, owned } = ctx;
  // Staff prose typed about how a unit came home ("torn strap, needs look"),
  // which is free text about a rental this diver had out. The reservation, its
  // window and its outcome stay: what a unit did and when it came back is the
  // register's own service record, and the sentence is the only part of it
  // written about a person. The asymmetry is what made this a gap rather than a
  // judgement call — the erasure already blanks `roll_call_events.note` and
  // `booking_payments.note` for exactly this reason.
  //
  // Both holder shapes, because `gear_reservations_one_holder` allows only one
  // at a time: a bookingless counter rental carries `person_id`, and a rental
  // against a seat carries `booking_id`.
  // Redacted rather than cleared where the note is the evidence behind a
  // `service_concern`: the writer requires words for that outcome, no database
  // check enforces the pairing, and a unit left flagged for service with a
  // silently empty note reads as "nobody said" — which is the reading the
  // column's own docblock warns against. `[redacted]` tells a technician to
  // ask. A plain return keeps a null.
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

/** The erasure's "the bench" sweep. */
export async function scrubBench(
  tx: AppTransaction,
  ctx: ScrubSectionContext,
): Promise<ProcessorErasureTargetInput[]> {
  const { shopId, personId } = ctx;
  // Service work orders (ADR 20261008-gear-work-orders). The same call the
  // gear register's return notes above make: what the shop did to a piece of
  // equipment, when, and what it cost is the shop's own service record and
  // stays; the **words written in this person's presence** go.
  //
  // `reported_problem` is the customer's own account of the fault and is
  // `not null`, so it is redacted rather than cleared — a ticket with an empty
  // problem would read as a ticket nobody wrote anything on, which is the
  // reading `[redacted]` exists to prevent. Bench notes, what the customer
  // was told and the outcome note are free prose a technician may well have
  // put a name in, and all three clear.
  //
  // A line's **description** is redacted too: it
  // is typed at the counter in this person's presence ("rebuilt Maya's own
  // second stage"), and a part number is no defence for the line that is not
  // one. Its kind, quantity and amount stay — what the shop charged is its own
  // record — so the ticket's total still reads.
  //
  // The piece on file keeps its kind and model — that is what the service
  // history is *of* — and loses the staffer's note about it and the serial
  // number, which identifies this person's own property the way a plate
  // identifies a car.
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

/**
 * What Claude calls said for this shop (`claude_call_content`): 30 days of
 * debugging text that quotes divers (an inbox message, a duplicate check's
 * names and dates of birth, a gear note, a review) without a key to any of
 * them. No reliable match finds one diver's words in it, so every row for the
 * shop goes: losing a month of debugging text costs nothing a diver is owed.
 */
export async function scrubClaudeCallContent(
  tx: AppTransaction,
  ctx: ScrubSectionContext,
): Promise<ProcessorErasureTargetInput[]> {
  await forgetClaudeCallContent(tx, { shopId: ctx.shopId, now: ctx.now });
  return [];
}
