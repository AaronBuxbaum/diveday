import { and, asc, eq, inArray, isNotNull, isNull, or } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import { holdDeparturesOfSeats } from "@/db/bookings/seat-locks";
import type { AppTransaction, DbExecutor } from "@/db/client";
import { bookings } from "@/db/schema";

export const partyLead = alias(bookings, "party_lead");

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

export async function lockPartySeats(tx: AppTransaction, shopId: string, leadBookingId: string) {
  const seatRows = await holdDeparturesOfSeats(tx, { shopId, bookingIds: [leadBookingId] });
  await seatRows(
    tx
      .select({ id: bookings.id })
      .from(bookings)
      .where(
        and(
          eq(bookings.shopId, shopId),
          or(eq(bookings.id, leadBookingId), eq(bookings.partyLeadBookingId, leadBookingId)),
        ),
      )
      .orderBy(asc(bookings.id)),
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
