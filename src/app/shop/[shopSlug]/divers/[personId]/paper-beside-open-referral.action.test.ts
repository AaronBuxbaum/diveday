import { and, eq } from "drizzle-orm";
import { expect, it } from "vitest";
import "@/test/fake-analytics";
import { bookings, tripsWithDeleted, waiverRecords } from "@/db/schema";
import { listStaff } from "@/db/trips/trips";
import { completeWaiver } from "@/db/waivers/waivers-completion";
import { recordMedicalEvaluation } from "@/db/waivers/waivers-medical";
import { issueWaiverRequest } from "@/db/waivers/waivers-requests";
import { getDiverProfile } from "@/features/people/divers/diver-profile";
import { nowDate } from "@/lib/time/clock";
import { PAPER_WAIVER_IDLE } from "@/lib/waivers/paper-waiver-form";
import { fileScopedShopContext } from "@/test/db";
import { signInAsPerson } from "@/test/harness";
import {
  medicalReferralAnswers,
  waiverContextFor,
} from "@/test/substrate-fixtures/db/waivers-test-fixtures";
import { markWaiverInPersonAction } from "./waiver-actions";

const waiverContext = waiverContextFor(fileScopedShopContext());
const HOUR_MS = 60 * 60 * 1000;

it("never says paper is on file when an older open referral kept it from being recorded", async () => {
  const { db, shop, booking, person } = await waiverContext();
  const at = (hoursAgo: number) => new Date(nowDate().getTime() - hoursAgo * HOUR_MS);
  const [trip] = await db
    .insert(tripsWithDeleted)
    .values({
      shopId: shop.id,
      title: "Second Boat",
      startsAt: at(-72),
      endsAt: at(-76),
      capacity: 8,
    })
    .returning();
  if (!trip) throw new Error("trip missing");
  const [second] = await db
    .insert(bookings)
    .values({
      shopId: shop.id,
      tripId: trip.id,
      personId: person.id,
      bookedAs: "diver",
      status: "booked",
    })
    .returning();
  if (!second) throw new Error("seat missing");
  const links = [];
  for (const bookingId of [booking.id, second.id]) {
    const issued = await issueWaiverRequest(db, { shopId: shop.id, bookingId, now: at(6) });
    if (!issued.ok) throw new Error(`no link: ${issued.reason}`);
    links.push(issued.key);
  }
  for (const [index, key] of links.entries()) {
    const done = await completeWaiver(db, key, {
      signerName: person.fullName,
      agreed: true,
      medicalAnswers: medicalReferralAnswers,
      now: at(5 - index),
    });
    if (!done.ok) throw new Error(`not signed: ${done.reason}`);
  }
  const staff = await listStaff(db, shop.id);
  const owner = staff.find((row) => row.roles.includes("owner"))?.person;
  if (!owner) throw new Error("owner missing");
  const no = await recordMedicalEvaluation(db, {
    outcome: "not_cleared",
    shopId: shop.id,
    timeZone: shop.timezone,
    personId: person.id,
    recordedByPersonId: owner.id,
    evaluatedOn: at(1).toISOString().slice(0, 10),
    physicianName: "Dr. Imani Reyes",
    now: at(1),
  });
  expect(no.ok).toBe(true);
  expect((await getDiverProfile(db, shop.id, person.id))?.waiver.state).toBe("medical_not_cleared");

  await signInAsPerson(owner.id);
  const form = new FormData();
  form.set("medicalAttested", "on");
  expect(await markWaiverInPersonAction(person.id, PAPER_WAIVER_IDLE, form)).toMatchObject({
    status: "refused",
    refusal: "awaits_physician",
  });
  const paper = await db
    .select({ id: waiverRecords.id })
    .from(waiverRecords)
    .where(
      and(
        eq(waiverRecords.personId, person.id),
        eq(waiverRecords.signatureMethod, "in_person_attested"),
      ),
    );
  expect(paper).toEqual([]);
});
