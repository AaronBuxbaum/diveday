import { randomUUID } from "node:crypto";
import type { DbExecutor } from "@/db/client";
import {
  bookings,
  cards,
  peopleWithRemoved,
  personRoles,
  shops,
  tripAssignments,
  tripsWithDeleted,
  userAccounts,
} from "@/db/schema";
import { nowDate } from "@/lib/time/clock";

export { otherShop } from "./other-shop";

type Over<T extends { $inferInsert: object }> = Partial<T["$inferInsert"]>;
type Role = (typeof personRoles.$inferInsert)["role"];

const HOUR_MS = 3_600_000;

function only<T>(rows: T[]): T {
  const [row] = rows;
  if (!row) throw new Error("insert returned no row");
  return row;
}

export async function insertShop(db: DbExecutor, over: Over<typeof shops> = {}) {
  return only(
    await db
      .insert(shops)
      .values({ name: "Test Reef", slug: `shop-${randomUUID()}`, timezone: "UTC", ...over })
      .returning(),
  );
}

export async function insertRoles(db: DbExecutor, personId: string, ...roles: Role[]) {
  if (roles.length === 0) return;
  await db.insert(personRoles).values(roles.map((role) => ({ personId, role })));
}

/** A person as a product door leaves one: a named origin and, unless told otherwise, a diver. */
export async function insertPerson(
  db: DbExecutor,
  shopId: string,
  { roles = ["diver"], ...over }: Over<typeof peopleWithRemoved> & { roles?: readonly Role[] } = {},
) {
  const person = only(
    await db
      .insert(peopleWithRemoved)
      .values({ fullName: "Test Diver", origin: "counter", ...over, shopId })
      .returning(),
  );
  await insertRoles(db, person.id, ...roles);
  return person;
}

export async function insertUserAccount(
  db: DbExecutor,
  personId: string,
  over: Over<typeof userAccounts> = {},
) {
  return only(
    await db
      .insert(userAccounts)
      .values({ email: `${randomUUID()}@example.com`, hashedPassword: "x", ...over, personId })
      .returning(),
  );
}

/** A staff member who can sign in. `account: null` leaves them on the roster without one. */
export async function insertStaff(
  db: DbExecutor,
  shopId: string,
  roles: readonly Role[],
  {
    account = {},
    ...over
  }: Over<typeof peopleWithRemoved> & { account?: Over<typeof userAccounts> | null } = {},
) {
  const person = await insertPerson(db, shopId, {
    fullName: "Test Staff",
    origin: "invite",
    ...over,
    roles,
  });
  if (account) await insertUserAccount(db, person.id, account);
  return person;
}

export async function insertTrip(
  db: DbExecutor,
  shopId: string,
  over: Over<typeof tripsWithDeleted> = {},
) {
  const startsAt = over.startsAt ?? new Date(nowDate().getTime() + 7 * 24 * HOUR_MS);
  return only(
    await db
      .insert(tripsWithDeleted)
      .values({
        title: "Test trip",
        capacity: 8,
        endsAt: new Date(startsAt.getTime() + 4 * HOUR_MS),
        ...over,
        startsAt,
        shopId,
      })
      .returning(),
  );
}

export async function insertTripAssignment(
  db: DbExecutor,
  seat: { shopId: string; tripId: string; personId: string },
  over: Over<typeof tripAssignments> = {},
) {
  return only(
    await db
      .insert(tripAssignments)
      .values({ ...over, ...seat })
      .returning(),
  );
}

export async function insertBooking(
  db: DbExecutor,
  seat: { shopId: string; tripId: string; personId: string },
  over: Over<typeof bookings> = {},
) {
  const participantType = over.participantType ?? over.bookedAs ?? "diver";
  return only(
    await db
      .insert(bookings)
      .values({ bookedAs: participantType, ...over, participantType, ...seat })
      .returning(),
  );
}

/** An Open Water card still waiting for a look; a `kind` brings the subject its CHECK asks for. */
export async function insertCard(
  db: DbExecutor,
  holder: { shopId: string; personId: string },
  over: Over<typeof cards> = {},
) {
  const kind = over.kind ?? "level";
  const unnumbered = over.selfDeclaredAt || over.issuedByShopAt || over.listedFromCertificationId;
  return only(
    await db
      .insert(cards)
      .values({
        agency: "padi",
        ...(unnumbered ? {} : { identifier: `CARD-${randomUUID()}` }),
        ...(kind === "level" ? { level: "open_water" as const } : {}),
        ...(kind === "specialty" ? { specialty: "deep" as const } : {}),
        ...over,
        kind,
        ...holder,
      })
      .returning(),
  );
}
