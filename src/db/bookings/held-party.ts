import { and, eq, inArray, isNotNull, isNull } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import type { DbExecutor } from "@/db/client";
import { bookings } from "@/db/schema";

export const partyLead = alias(bookings, "party_lead");

/** The party a seat leads is withheld while its identity is unconfirmed: the friends may be another diver's. */
export function leadMayActForParty(
  shopId: string,
  leadBookingId: string,
  lead: typeof bookings | typeof partyLead = bookings,
) {
  return and(
    eq(lead.id, leadBookingId),
    eq(lead.shopId, shopId),
    isNull(lead.identityUnconfirmedAt),
  );
}

export async function partFromEarlierParty(
  tx: DbExecutor,
  shopId: string,
  leadBookingIds: readonly string[],
) {
  const reopened = tx
    .select({ id: partyLead.id })
    .from(partyLead)
    .where(
      and(
        eq(partyLead.shopId, shopId),
        inArray(partyLead.id, [...leadBookingIds]),
        isNotNull(partyLead.seatReopenedAt),
      ),
    );
  await tx
    .update(bookings)
    .set({ partyLeadBookingId: null })
    .where(and(eq(bookings.shopId, shopId), inArray(bookings.partyLeadBookingId, reopened)));
}
