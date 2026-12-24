import { randomUUID } from "node:crypto";
import { eq, type SQL } from "drizzle-orm";
import type { DbExecutor } from "@/db/client";
import {
  bookings,
  cards,
  courses,
  diveSites,
  interests,
  peopleWithRemoved,
  personRoles,
  shops,
  tripAssignments,
  tripsWithDeleted,
  userAccounts,
  waiverRecords,
} from "@/db/schema";
import { nowDate } from "@/lib/time/clock";
import { computeWaiverIntegrityHash } from "@/lib/waivers/waiver-integrity";

export { otherShop } from "./other-shop";

type Over<T extends { $inferInsert: object }> = Partial<T["$inferInsert"]>;
/** `wholeCard` names its reviewer as SQL, which an insert takes and `$inferInsert` does not. */
type CardValues = Omit<Over<typeof cards>, "reviewedByPersonId" | "issuedByPersonId"> & {
  reviewedByPersonId?: string | SQL | null;
  issuedByPersonId?: string | SQL | null;
};
type Role = (typeof personRoles.$inferInsert)["role"];
type Seat = { shopId: string; tripId: string; personId: string };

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

/** For a person who may already hold the role: the seeded crew, mostly. */
export async function ensureRoles(db: DbExecutor, personId: string, ...roles: Role[]) {
  await db
    .insert(personRoles)
    .values(roles.map((role) => ({ personId, role })))
    .onConflictDoNothing();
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

/** For a person who may already be able to sign in. */
export async function ensureUserAccount(
  db: DbExecutor,
  personId: string,
  over: Over<typeof userAccounts> & { email: string },
) {
  await db
    .insert(userAccounts)
    .values({ hashedPassword: "x", ...over, personId })
    .onConflictDoNothing();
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

/** One at a time, in the order given, for a fixture that makes a row per item. */
export async function insertEach<T, R>(items: readonly T[], insert: (item: T) => Promise<R>) {
  const rows: R[] = [];
  for (const item of items) rows.push(await insert(item));
  return rows;
}

/** A list of rows through one builder, typed by that builder so a literal keeps its unions. */
export async function insertAll<T, R>(
  db: DbExecutor,
  insert: (db: DbExecutor, row: T) => Promise<R>,
  rows: readonly NoInfer<T>[],
) {
  return insertEach(rows, (row) => insert(db, row));
}

export async function insertTripAssignment(
  db: DbExecutor,
  seat: Seat & Over<typeof tripAssignments>,
  over: Over<typeof tripAssignments> = {},
) {
  return only(
    await db
      .insert(tripAssignments)
      .values({ ...over, ...seat })
      .returning(),
  );
}

/** For a departure that may already carry this person: the seeded crew, mostly. */
export async function ensureTripAssignment(
  db: DbExecutor,
  seat: Seat & Over<typeof tripAssignments>,
) {
  await db.insert(tripAssignments).values(seat).onConflictDoNothing();
}

export async function insertBooking(
  db: DbExecutor,
  seat: Seat & Over<typeof bookings>,
  over: Over<typeof bookings> = {},
) {
  const row = { ...over, ...seat };
  const participantType = row.participantType ?? row.bookedAs ?? "diver";
  return only(
    await db
      .insert(bookings)
      .values({ bookedAs: participantType, ...row, participantType })
      .returning(),
  );
}

/** The seat on this departure, reopened if this person already had one and let it go. */
export async function reopenSeat(db: DbExecutor, seat: Seat) {
  return only(
    await db
      .insert(bookings)
      .values({ ...seat, bookedAs: "diver", participantType: "diver", status: "booked" })
      .onConflictDoUpdate({
        target: [bookings.tripId, bookings.personId],
        set: { status: "booked", minorDeclaredAt: null },
      })
      .returning(),
  );
}

/** An Open Water card still waiting for a look; a `kind` brings the subject its CHECK asks for. */
export async function insertCard(
  db: DbExecutor,
  holder: { shopId: string; personId: string } & Omit<CardValues, "shopId" | "personId">,
  over: CardValues = {},
) {
  const card = { ...over, ...holder };
  const kind = card.kind ?? "level";
  const unnumbered = card.selfDeclaredAt || card.issuedByShopAt || card.listedFromCertificationId;
  return only(
    await db
      .insert(cards)
      .values({
        agency: "padi",
        ...(unnumbered ? {} : { identifier: `CARD-${randomUUID()}` }),
        ...(kind === "level" ? { level: "open_water" as const } : {}),
        ...(kind === "specialty" ? { specialty: "deep" as const } : {}),
        ...card,
        kind,
      })
      .returning(),
  );
}

export async function insertCourse(db: DbExecutor, row: { shopId: string } & Over<typeof courses>) {
  return only(
    await db
      .insert(courses)
      .values({ title: "Test course", slug: `course-${randomUUID()}`, ...row })
      .returning(),
  );
}

export async function insertDiveSite(
  db: DbExecutor,
  row: { shopId: string } & Over<typeof diveSites>,
) {
  return only(
    await db
      .insert(diveSites)
      .values({ name: "Test site", slug: `site-${randomUUID()}`, ...row })
      .returning(),
  );
}

/** `scope` decides which other columns the row may carry, so the caller names it. */
export async function insertInterest(
  db: DbExecutor,
  row: { shopId: string; scope: (typeof interests.$inferInsert)["scope"] } & Over<typeof interests>,
) {
  return only(
    await db
      .insert(interests)
      .values({ askedBy: "diver", ...row })
      .returning(),
  );
}

export async function insertWaiverRecord(
  db: DbExecutor,
  row: { shopId: string; personId: string; templateId: string } & Over<typeof waiverRecords>,
) {
  return only(
    await db
      .insert(waiverRecords)
      .values({ templateTitle: "Test waiver", templateVersion: 1, templateBody: "Text", ...row })
      .returning(),
  );
}

/** Marks a signed record as carried over from another system, then re-seals it as a valid v1. */
export async function sealAsImportedWaiver(
  db: DbExecutor,
  recordId: string,
  imported: Pick<
    typeof waiverRecords.$inferInsert,
    "importedFromLabel" | "importSourceDocumentUrl" | "importSourceMedicalDocumentUrl"
  >,
) {
  const [record] = await db
    .update(waiverRecords)
    .set(imported)
    .where(eq(waiverRecords.id, recordId))
    .returning();
  if (!record) throw new Error("waiver record missing");
  await db
    .update(waiverRecords)
    .set({ integrityHash: computeWaiverIntegrityHash(record), integrityVersion: 1 })
    .where(eq(waiverRecords.id, recordId));
}
