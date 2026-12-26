import type { AppDb } from "@/db/client";
import {
  type CounterCollection,
  type NewOrderLineItem,
  recordCounterOrder,
} from "@/db/money/orders";
import { type CounterRentalUnit, getCounterRentalTicket } from "./counter-rental-reads";
import {
  type CreateCounterRentalOutcome,
  createCounterRental,
  linkCounterRentalOrder,
} from "./gear-counter-rentals";

type Rental = Extract<CreateCounterRentalOutcome, { ok: true }>;
type Refusal = Extract<CreateCounterRentalOutcome, { ok: false }>;

export type PaidCounterRentalOutcome =
  | Refusal
  | (Rental & { payment: "recorded" | "refused" | "none" });

/**
 * Lend the units and record the cash or card-machine payment taken for them, as one act: gear on
 * the ticket, money in Reports and the link between them all land, or none does.
 */
export async function createPaidCounterRental(
  db: AppDb,
  rental: Parameters<typeof createCounterRental>[1],
  payment: {
    collection: CounterCollection;
    createdByPersonId: string;
    linesFor: (units: readonly CounterRentalUnit[]) => NewOrderLineItem[];
  },
): Promise<PaidCounterRentalOutcome> {
  return db.transaction(async (tx) => {
    const lent = await createCounterRental(tx, rental);
    if (!lent.ok) return lent;
    const ticket = await getCounterRentalTicket(tx, rental.shopId, lent.ticketId);
    const lineItems = payment.linesFor(ticket?.units ?? []);
    if (lineItems.length === 0) return { ...lent, payment: "none" };
    const recorded = await recordCounterOrder(tx, {
      shopId: rental.shopId,
      personId: rental.personId,
      createdByPersonId: payment.createdByPersonId,
      collection: payment.collection,
      lineItems,
    });
    if (!recorded.ok) return { ...lent, payment: "refused" };
    const linked = await linkCounterRentalOrder(tx, {
      shopId: rental.shopId,
      reservationIds: lent.reservationIds,
      orderId: recorded.order.id,
    });
    if (linked !== lent.reservationIds.length) {
      throw new Error("createPaidCounterRental: the payment did not reach every unit");
    }
    return { ...lent, payment: "recorded" };
  });
}
