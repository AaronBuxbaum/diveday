// @vitest-environment node
import { and, eq, inArray, ne, sql } from "drizzle-orm";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { AppDb } from "@/db/client";
import { seededShopContext } from "@/test/db";

const { sesSend } = vi.hoisted(() => ({ sesSend: vi.fn() }));
vi.mock("@aws-sdk/client-sesv2", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@aws-sdk/client-sesv2")>();
  return {
    ...actual,
    SESv2Client: vi.fn().mockImplementation(function SESv2Client() {
      return { send: sesSend };
    }),
  };
});

import {
  bookingPayments,
  bookings,
  peopleWithRemoved,
  personRoles,
  shops,
  waiverRecords,
} from "@/db/schema";
import { upcomingTripsWithCounts } from "@/db/trips/trips-queries.test-support";
import { seatDiver } from "@/features/bookings/seat-diver";

/** A seeded departure with room, in a shop whose mail goes out. */
async function context() {
  // A database of its own per test: the failed statement would abort a shared transaction.
  const { db, shop } = await seededShopContext();
  // A demo shop sends no mail; these tests are about mail.
  await db.update(shops).set({ isDemo: false }).where(eq(shops.id, shop.id));
  const trips = await upcomingTripsWithCounts(db, shop.id);
  const open = trips.find((trip) => trip.title === "Two-Tank Reef — Christ of the Abyss");
  if (!open) throw new Error("expected seeded trip missing");
  const [staff] = await db
    .select({ id: peopleWithRemoved.id })
    .from(peopleWithRemoved)
    .innerJoin(personRoles, eq(personRoles.personId, peopleWithRemoved.id))
    .where(
      and(eq(peopleWithRemoved.shopId, shop.id), inArray(personRoles.role, ["owner", "manager"])),
    )
    .limit(1);
  if (!staff) throw new Error("seed has no staff actor");
  return { db, shop, open, actorPersonId: staff.id };
}

/**
 * A seeded diver who is not already on `tripId` — the returning-diver picker's
 * own precondition, so a test can seat one by identity the way every picker
 * does.
 */
async function bookableDiver(db: AppDb, shopId: string, tripId: string) {
  const booked = await db
    .select({ personId: bookings.personId })
    .from(bookings)
    .where(and(eq(bookings.tripId, tripId), ne(bookings.status, "cancelled")));
  const bookedIds = new Set(booked.map((row) => row.personId));
  const rows = await db
    .select({ id: peopleWithRemoved.id, fullName: peopleWithRemoved.fullName })
    .from(peopleWithRemoved)
    .innerJoin(personRoles, eq(personRoles.personId, peopleWithRemoved.id))
    .where(and(eq(peopleWithRemoved.shopId, shopId), eq(personRoles.role, "diver")));
  const person = rows.find((row) => !bookedIds.has(row.id));
  if (!person) throw new Error("seed has no bookable diver");
  return person;
}

/** A non-reserved address the reserved-test-domain guard lets through. */
const DELIVERABLE_EMAIL = "delivered@dive.day";

/** Stub a shop whose waiver email can actually go out, and capture the send. */
function deliverableEmailEnv() {
  vi.stubEnv("APP_HOST", "https://diveday.example");
  vi.stubEnv("SES_AWS_REGION", "us-east-1");
  vi.stubEnv("SES_AWS_ACCESS_KEY_ID", "AKIA_TEST");
  vi.stubEnv("SES_AWS_SECRET_ACCESS_KEY", "test-secret");
  vi.stubEnv("SES_FROM_EMAIL", "shop@diveday.example");
  sesSend.mockReset().mockResolvedValue({ MessageId: "ses-id" });
  return sesSend;
}

/** The dotted code of every error line written while the seat's consequences ran. */
function errorLines() {
  const logged = vi.spyOn(console, "error").mockImplementation(() => {});
  return () => logged.mock.calls.map(([line]) => JSON.parse(String(line)).event);
}

afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

describe("seatDiver consequence failures (the seat stands, the door says so)", () => {
  /** A held seat owes no confirmation, so it takes the waiver-on-join path. */
  const heldSeat = async ({
    db,
    shop,
    open,
    actorPersonId,
  }: Awaited<ReturnType<typeof context>>) => {
    const diver = await bookableDiver(db, shop.id, open.id);
    return await seatDiver(db, {
      participantType: "diver",
      shopId: shop.id,
      tripId: open.id,
      actorPersonId,
      diver: { personId: diver.id, fromNameMatch: { typedName: "Someone Else Entirely" } },
      entry: "roster",
      refusals: "specific",
    });
  };

  it("reports not_sent and failed when the confirmation's read fails", async () => {
    const { db, shop, open, actorPersonId } = await context();
    deliverableEmailEnv();
    // Only the confirmation asks who took the money for the seat.
    await db.execute(sql`alter table ${bookingPayments} rename to payments_missing`);
    const errors = errorLines();

    const result = await seatDiver(db, {
      participantType: "diver",
      shopId: shop.id,
      tripId: open.id,
      actorPersonId,
      diver: { fullName: "Fault Fay", email: DELIVERABLE_EMAIL },
      entry: "roster",
      refusals: "specific",
    });

    expect(result).toMatchObject({ ok: true, confirmation: "not_sent", waiver: "failed" });
    expect(errors()).toContain("booking.staff_confirmation_failed");
    expect(sesSend).not.toHaveBeenCalled();
  });

  it("reports failed when a held seat's waiver cannot be looked up", async () => {
    const seat = await context();
    await seat.db.execute(sql`alter table ${waiverRecords} rename to waivers_missing`);
    const errors = errorLines();

    expect(await heldSeat(seat)).toMatchObject({
      ok: true,
      identityUnconfirmed: true,
      waiver: "failed",
    });
    expect(errors()).toContain("booking.waiver_on_join_failed");
  });

  it("still seats a held diver when the course materials mail's read fails", async () => {
    const seat = await context();
    await seat.db.execute(sql`alter table ${bookingPayments} rename to payments_missing`);
    const errors = errorLines();

    expect(await heldSeat(seat)).toMatchObject({ ok: true, identityUnconfirmed: true });
    expect(errors()).toContain("booking.course_confirmation_failed");
  });
});
