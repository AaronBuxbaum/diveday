import { and, eq, isNull } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import "@/test/fake-analytics";
import { getBookingReadiness } from "@/db/boarding/readiness";
import { createBooking } from "@/db/bookings/bookings";
import { bookings, peopleWithRemoved, shops, waiverRecords } from "@/db/schema";
import { listStaff } from "@/db/trips/trips";
import { upcomingTripsWithCounts } from "@/db/trips/trips-queries.test-support";
import { waiverLinkDoor } from "@/db/waivers/waiver-doors";
import { completeWaiver } from "@/db/waivers/waivers-completion";
import { recordMedicalEvaluation } from "@/db/waivers/waivers-medical";
import { issueWaiverRequest } from "@/db/waivers/waivers-requests";
import { nowDate } from "@/lib/time/clock";
import { fileScopedShopContext } from "@/test/db";
import {
  clearAnswers,
  medicalReferralAnswers,
} from "@/test/substrate-fixtures/db/waivers-test-fixtures";
import { issuePartyWaiver } from "./party-waiver-queue";

const fileCtx = fileScopedShopContext();

describe("the counter QR for a refused diver whose birthday shows them a minor", () => {
  it("is refused to a captain, with no fresh release opened", async () => {
    const { db, shop } = fileCtx;
    await db.update(shops).set({ isDemo: false }).where(eq(shops.id, shop.id));
    const staff = await listStaff(db, shop.id);
    const owner = staff.find((row) => row.roles.includes("owner"))?.person;
    const captain = staff.find(
      (row) =>
        row.roles.includes("captain") &&
        !row.roles.includes("owner") &&
        !row.roles.includes("manager"),
    )?.person;
    if (!owner || !captain) throw new Error("demo owner and captain missing");
    const trips = await upcomingTripsWithCounts(db, shop.id, new Date(0));
    let bookingId: string | null = null;
    let tripId: string | null = null;
    for (const trip of trips) {
      const booked = await createBooking(db, {
        actor: "staff",
        shopId: shop.id,
        tripId: trip.id,
        fullName: "Milo Minor",
        email: "milo.minor@dive.day",
      });
      if (booked.ok) {
        bookingId = booked.bookingId;
        tripId = trip.id;
        break;
      }
    }
    if (!bookingId || !tripId) throw new Error("no demo seat could be booked");
    const [seat] = await db
      .select({ personId: bookings.personId })
      .from(bookings)
      .where(eq(bookings.id, bookingId));
    if (!seat) throw new Error("seat missing");

    const disclosedAt = new Date(nowDate().getTime() - 3 * 60 * 60 * 1000);
    const release = await issueWaiverRequest(db, {
      shopId: shop.id,
      personId: seat.personId,
      now: disclosedAt,
    });
    if (!release.ok) throw new Error(`release refused: ${release.reason}`);
    await completeWaiver(db, release.key, {
      signerName: "Milo Minor",
      agreed: true,
      medicalAnswers: medicalReferralAnswers,
      now: disclosedAt,
    });
    const answered = await recordMedicalEvaluation(db, {
      outcome: "not_cleared",
      shopId: shop.id,
      timeZone: shop.timezone,
      personId: seat.personId,
      recordedByPersonId: owner.id,
      evaluatedOn: disclosedAt.toISOString().slice(0, 10),
      physicianName: "Dr. Imani Reyes",
      now: new Date(disclosedAt.getTime() + 60_000),
    });
    expect(answered).toMatchObject({ ok: true });
    await db
      .update(peopleWithRemoved)
      .set({ dateOfBirth: "2011-03-04" })
      .where(and(eq(peopleWithRemoved.shopId, shop.id), eq(peopleWithRemoved.id, seat.personId)));
    const id = bookingId;
    const blocked = async () =>
      (await getBookingReadiness(db, shop.id, id))?.blockers.some(
        (blocker) => blocker.code === "medical_not_cleared",
      ) ?? false;
    expect(await blocked()).toBe(true);

    const issued = await issuePartyWaiver(db, {
      shopId: shop.id,
      tripId,
      leadBookingId: bookingId,
      bookingId,
      actorPersonId: captain.id,
      guardianPresent: true,
    });
    const opened = await db
      .select({ id: waiverRecords.id })
      .from(waiverRecords)
      .where(
        and(
          eq(waiverRecords.bookingId, bookingId),
          eq(waiverRecords.status, "pending"),
          isNull(waiverRecords.supersededAt),
        ),
      );

    let clearedToBoard = false;
    if (issued && "token" in issued) {
      const door = await waiverLinkDoor(db, issued.token);
      if (!door) throw new Error("counter code has no door");
      const signed = await completeWaiver(db, door.key, {
        signerName: "Milo Minor",
        agreed: true,
        medicalAnswers: clearAnswers,
        guardian: {
          name: "Ana Minor",
          relationship: "parent",
          email: "ana.minor@dive.day",
          agreed: true,
        },
      });
      clearedToBoard = signed.ok && !(await blocked());
    }

    expect({
      codeShown: Boolean(issued && "token" in issued),
      opened: opened.length,
      clearedToBoard,
    }).toEqual({ codeShown: false, opened: 0, clearedToBoard: false });
  });
});
