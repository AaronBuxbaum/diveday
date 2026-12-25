import { and, eq, isNull } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { createBookingParty } from "@/db/bookings/bookings";
import { waiverRecords } from "@/db/schema/index";
import { listStaff } from "@/db/trips/trips";
import { upcomingTripsWithCounts } from "@/db/trips/trips-queries.test-support";
import { waiverLinkDoor } from "@/db/waivers/waiver-doors";
import { issueAndDeliverPersonWaiver } from "@/db/waivers/waiver-person-send";
import { completeWaiver } from "@/db/waivers/waivers-completion";
import { recordMedicalEvaluation } from "@/db/waivers/waivers-medical";
import { nowDate } from "@/lib/time/clock";
import { fileScopedShopContext } from "@/test/db";
import { medicalReferralAnswers } from "@/test/substrate-fixtures/db/waivers-test-fixtures";
import { openMinorSeatWaiver } from "./store";

const ctx = fileScopedShopContext();

describe("a parent signing the release of a minor a physician refused", () => {
  it("opens no release on the child's seat", async () => {
    const { db, shop } = ctx;
    const trips = await upcomingTripsWithCounts(db, shop.id);
    const trip = trips.find((row) => row.title === "Two-Tank Reef — Christ of the Abyss");
    if (!trip) throw new Error("expected seeded trip missing");
    const owner = (await listStaff(db, shop.id)).find((row) => row.roles.includes("owner"))?.person;
    if (!owner) throw new Error("demo owner missing");
    const party = await createBookingParty(db, [
      {
        actor: "public",
        shopId: shop.id,
        tripId: trip.id,
        fullName: "Rae Parent",
        email: "rae.parent@example.com",
      },
      {
        actor: "public",
        shopId: shop.id,
        tripId: trip.id,
        fullName: "Kai Child",
        minorDeclared: true,
      },
    ]);
    if (!party.ok) throw new Error(`party booking failed: ${party.reason}`);
    const [lead, kai] = party.bookings;
    if (!lead || !kai) throw new Error("party booking incomplete");

    const disclosedAt = new Date(nowDate().getTime() - 3 * 60 * 60 * 1000);
    const counter = await issueAndDeliverPersonWaiver(db, shop.id, kai.personId, {
      channel: "link",
      actorPersonId: owner.id,
      guardianPresent: true,
      now: disclosedAt,
    });
    const token = counter.ok ? counter.token : null;
    if (!token) throw new Error("no counter link for the child");
    const door = await waiverLinkDoor(db, token, { now: disclosedAt });
    if (!door) throw new Error("counter link has no door");
    await completeWaiver(db, door.key, {
      signerName: "Kai Child",
      agreed: true,
      medicalAnswers: medicalReferralAnswers,
      guardian: {
        name: "Rae Parent",
        relationship: "parent",
        email: "rae.parent@example.com",
        agreed: true,
      },
      now: disclosedAt,
    });
    const answered = await recordMedicalEvaluation(db, {
      outcome: "not_cleared",
      shopId: shop.id,
      timeZone: shop.timezone,
      personId: kai.personId,
      recordedByPersonId: owner.id,
      evaluatedOn: disclosedAt.toISOString().slice(0, 10),
      physicianName: "Dr. Imani Reyes",
      now: new Date(disclosedAt.getTime() + 60_000),
    });
    expect(answered).toMatchObject({ ok: true });

    const opened = await openMinorSeatWaiver(db, {
      shopId: shop.id,
      leadBookingId: lead.bookingId,
      seatBookingId: kai.bookingId,
    });

    const onSeat = await db
      .select({ id: waiverRecords.id })
      .from(waiverRecords)
      .where(
        and(
          eq(waiverRecords.shopId, shop.id),
          eq(waiverRecords.bookingId, kai.bookingId),
          isNull(waiverRecords.supersededAt),
        ),
      );
    expect({ opened, onSeat }).toEqual({ opened: { ok: false }, onSeat: [] });
  });
});
