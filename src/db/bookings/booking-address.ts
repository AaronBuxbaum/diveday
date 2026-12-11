import { getTableColumns, getViewSelectedFields, is, sql } from "drizzle-orm";
import { PgTable } from "drizzle-orm/pg-core";
import { bookings, type people, type peopleWithRemoved } from "@/db/schema";

/**
 * **Where a seat's mail goes**: the shared inbox it was booked from when its
 * diver holds no address of their own (`bookings.delivery_email`), else the diver's own email. For
 * a select over `bookings` joined
 * to `people`; a person-scoped send has no seat and reads `people.email`.
 */
export const bookingAddress = (person: typeof people | typeof peopleWithRemoved) =>
  sql<string | null>`coalesce(${bookings.deliveryEmail}, ${person.email})`.mapWith(person.email);

const liveRecipient = (person: typeof people) => ({
  ...getViewSelectedFields(person),
  email: bookingAddress(person),
});

const anyRecipient = (person: typeof peopleWithRemoved) => ({
  ...getTableColumns(person),
  email: bookingAddress(person),
});

/** The seat's person row with {@link bookingAddress} in its `email`. */
export function bookingRecipient(person: typeof people): ReturnType<typeof liveRecipient>;
export function bookingRecipient(person: typeof peopleWithRemoved): ReturnType<typeof anyRecipient>;
export function bookingRecipient(person: typeof people | typeof peopleWithRemoved) {
  return is(person, PgTable) ? anyRecipient(person) : liveRecipient(person as typeof people);
}
