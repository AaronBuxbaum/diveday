import { and, eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { listTripReadiness } from "@/db/boarding/readiness";
import { bookings, waiverRecords } from "@/db/schema";
import { createTrip, listStaff } from "@/db/trips/trips";
import { fileScopedShopContext } from "@/test/db";
import {
  clearAnswers,
  medicalReferralAnswers,
  now,
  waiverContextFor,
} from "@/test/substrate-fixtures/db/waivers-test-fixtures";
import { setAsideImportedOverHold } from "./waiver-refile";
import { completeWaiver } from "./waivers-completion";
import { recordInPersonWaiver } from "./waivers-in-person";
import { recordMedicalEvaluation } from "./waivers-medical";
import { issueWaiverRequest } from "./waivers-requests";
import { getCurrentWaiverTemplate } from "./waivers-templates";

const fileCtx = fileScopedShopContext();
const waiverContext = waiverContextFor(fileCtx);
const minute = 60_000;
type Ctx = Awaited<ReturnType<typeof waiverContext>>;

async function signSeat(
  context: Ctx,
  person: { id: string; fullName: string },
  bookingId: string,
  at: Date,
  answers: typeof clearAnswers,
) {
  const issued = await issueWaiverRequest(context.db, {
    shopId: context.shop.id,
    bookingId,
    now: at,
  });
  if (!issued.ok) throw new Error(`link refused: ${issued.reason}`);
  const done = await completeWaiver(context.db, issued.key, {
    signerName: person.fullName,
    agreed: true,
    medicalAnswers: answers,
    now: at,
  });
  if (!done.ok) throw new Error(`sign failed: ${JSON.stringify(done)}`);
}

async function staffWith(context: Ctx, role: "owner" | "divemaster") {
  const staff = await listStaff(context.db, context.shop.id);
  const found = staff.find((row) => row.roles.includes(role))?.person;
  if (!found) throw new Error(`demo ${role} missing`);
  return found;
}

async function secondSeat(context: Ctx) {
  const { db, shop, person } = context;
  const startsAt = new Date(now.getTime() + 7 * 24 * 60 * minute);
  const trip = await createTrip(db, {
    shopId: shop.id,
    title: "Saturday, signed clean before the refusal",
    startsAt,
    endsAt: new Date(startsAt.getTime() + 4 * 60 * minute),
    capacity: 8,
    plannedDives: 2,
  });
  if (!trip) throw new Error("trip insert failed");
  const [seat] = await db
    .insert(bookings)
    .values({
      bookedAs: "diver",
      shopId: shop.id,
      tripId: trip.id,
      personId: person.id,
      status: "booked",
    })
    .returning();
  if (!seat) throw new Error("booking insert failed");
  return seat;
}

async function blocked(context: Ctx, tripId: string, bookingId: string) {
  const rows = await listTripReadiness(context.db, context.shop.id, tripId);
  const row = rows.find((entry) => entry.booking.id === bookingId);
  if (!row) throw new Error("seat row missing");
  return row.readiness.blockers.some(
    (blocker) => blocker.code === "medical_not_cleared" || blocker.code === "medical_review",
  );
}

describe("paper over a refusal a set-aside release does not answer", () => {
  it("the clean seat's roster paper clears the diver, not 'already signed'", async () => {
    const context = await waiverContext();
    const { db, shop, booking, person } = context;
    const saturday = await secondSeat(context);
    await signSeat(context, person, saturday.id, now, clearAnswers);
    await signSeat(
      context,
      person,
      booking.id,
      new Date(now.getTime() + 2 * minute),
      medicalReferralAnswers,
    );
    const owner = await staffWith(context, "owner");
    const refused = await recordMedicalEvaluation(db, {
      outcome: "not_cleared",
      shopId: shop.id,
      timeZone: shop.timezone,
      personId: person.id,
      recordedByPersonId: owner.id,
      evaluatedOn: "2026-07-18",
      physicianName: "Dr. Imani Reyes",
      now: new Date(now.getTime() + 3 * minute),
    });
    if (!refused.ok) throw new Error(`refusal not recorded: ${refused.reason}`);

    const template = await getCurrentWaiverTemplate(db, shop.id);
    if (!template) throw new Error("template missing");
    const importedAt = new Date(now.getTime() + 5 * minute);
    const [imported] = await db
      .insert(waiverRecords)
      .values({
        shopId: shop.id,
        personId: person.id,
        templateId: template.id,
        templateTitle: template.title,
        templateVersion: template.version,
        templateBody: template.body,
        templateGeneration: template.materialGeneration,
        status: "completed",
        signedName: person.fullName,
        signatureMethod: "imported",
        consentedAt: importedAt,
        signedAt: importedAt,
        completedAt: importedAt,
      })
      .returning();
    if (!imported) throw new Error("imported insert failed");
    const setAside = await setAsideImportedOverHold(db, {
      shopId: shop.id,
      personId: person.id,
      movedRecordIds: new Set([imported.id]),
      now: new Date(now.getTime() + 6 * minute),
    });

    const saturdayBlockedBefore = await blocked(context, saturday.tripId, saturday.id);
    const divemaster = await staffWith(context, "divemaster");
    const press = await recordInPersonWaiver(db, {
      shopId: shop.id,
      subject: { bookingId: saturday.id },
      recordedByPersonId: divemaster.id,
      medicalAttested: true,
      now: new Date(now.getTime() + 10 * minute),
    });
    const desk = await db
      .select({ id: waiverRecords.id })
      .from(waiverRecords)
      .where(and(eq(waiverRecords.personId, person.id), eq(waiverRecords.signedVia, "desk")));

    expect({
      setAside: setAside.length,
      saturdayBlockedBefore,
      press,
      deskPapers: desk.length,
      saturdayBlockedAfter: await blocked(context, saturday.tripId, saturday.id),
    }).toMatchObject({
      setAside: 1,
      saturdayBlockedBefore: true,
      press: { ok: true, alreadySigned: false },
      deskPapers: 1,
      saturdayBlockedAfter: false,
    });
  });
});
