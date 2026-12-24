import type { DbExecutor } from "@/db/client";
import { type CreatePersonInput, createPerson, findOrCreatePerson } from "@/db/people/people";
import { storedPhone } from "@/db/people/person-phone";
import type { peopleWithRemoved } from "@/db/schema";
import type { Email } from "@/lib/people/email";
import type { BookingRequest } from "./types";

/** A walk-in's person row, written after the gates; `deliveryEmail` stays on the seat. */
export type PendingWalkIn = {
  fullName: string;
  email: Email | null;
  phone?: string;
  deliveryEmail?: string;
};

/** The new person row for a booking with no email. */
async function noEmailPersonRow(
  tx: DbExecutor,
  req: BookingRequest,
  pendingInsert: { fullName: string; phone?: string },
): Promise<CreatePersonInput> {
  return {
    shopId: req.shopId,
    fullName: pendingInsert.fullName,
    email: null,
    phone: await storedPhone(tx, req.shopId, pendingInsert.phone),
    origin: bookingOrigin(req),
    fields: "personId" in req ? undefined : req.freshPerson,
  };
}

/** A seat the desk typed in is the counter's person; one a diver booked is the public's. */
function bookingOrigin(req: BookingRequest): "counter" | "public_booking" {
  return req.actor === "staff" ? "counter" : "public_booking";
}

/**
 * Write the walk-in's person row, after every gate has passed so a refused
 * walk-in leaves no orphan behind. `addressless` is a fresh row with no email
 * of its own, which the seat then stamps as the one that made it.
 */
export async function writeWalkIn(
  tx: DbExecutor,
  req: BookingRequest,
  pendingInsert: PendingWalkIn,
): Promise<{
  person: typeof peopleWithRemoved.$inferSelect;
  addressless: boolean;
  deliveryEmail: string | null;
}> {
  if (pendingInsert.email) {
    // Under concurrency this can still resolve to an existing row (a racing
    // insert won); `nameMatches` reflects the row that actually landed, so a
    // simultaneous shared-inbox booking gets its own record, the same as a
    // serial one (`resolveBookingPerson`).
    const resolved = await findOrCreatePerson(tx, {
      shopId: req.shopId,
      fullName: pendingInsert.fullName,
      email: pendingInsert.email,
      phone: pendingInsert.phone,
      origin: bookingOrigin(req),
    });
    if (resolved.nameMatches) {
      return { person: resolved.person, addressless: false, deliveryEmail: null };
    }
  }
  // No email means no `people_shop_email_unique` row to race for (that
  // index is partial — null emails never collide, schema.ts) — a plain
  // insert, same shape as findOrCreatePerson's own insert branch.
  const inserted = await createPerson(tx, await noEmailPersonRow(tx, req, pendingInsert));
  return {
    person: inserted,
    addressless: true,
    deliveryEmail: pendingInsert.deliveryEmail ?? pendingInsert.email,
  };
}
