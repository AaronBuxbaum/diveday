import { eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { orders, tripsWithDeleted, waiverTemplates } from "@/db/schema/index";
import { getTripRoster, listStaff } from "@/db/trips/trips";
import { upcomingTripsWithCounts } from "@/db/trips/trips-queries.test-support";
import { nowDate } from "@/lib/time/clock";
import { wallTimeToUtc } from "@/lib/time/zoned";
import { fileScopedShopContext } from "@/test/db";
import { insertWaiverRecord } from "@/test/rows";
import { getDisputeSheet } from "./store";

const ctx = fileScopedShopContext();
const ZONE = "America/New_York";
const DAY = { year: 2026, month: 7, day: 25 };
const at = (day: number, hour: number) => wallTimeToUtc({ ...DAY, day, hour, minute: 0 }, ZONE);

async function morningBoatSeat() {
  const { db, shop } = ctx;
  const [reef] = (await upcomingTripsWithCounts(db, shop.id)).filter(
    (trip) => trip.title === "Two-Tank Reef — Molasses & French",
  );
  const [staff] = await listStaff(db, shop.id);
  const [entry] = reef ? await getTripRoster(db, shop.id, reef.id) : [];
  const [template] = await db
    .select()
    .from(waiverTemplates)
    .where(eq(waiverTemplates.shopId, shop.id))
    .limit(1);
  if (!reef || !staff || !entry || !template) throw new Error("seeded reef seat missing");
  await db
    .update(tripsWithDeleted)
    .set({ startsAt: at(DAY.day, 9), endsAt: at(DAY.day, 13) })
    .where(eq(tripsWithDeleted.id, reef.id));
  const [order] = await db
    .insert(orders)
    .values({
      shopId: shop.id,
      bookingId: entry.booking.id,
      personId: entry.person.id,
      createdByPersonId: staff.person.id,
      status: "paid",
      currency: "usd",
      totalCents: 5000,
      taxCents: 0,
      amountPaidCents: 5000,
      description: "Trip deposit",
      stripeAccountId: "acct_dispute",
      stripeCustomerId: "cus_dispute",
      stripeInvoiceId: "in_dispute_imported",
      paidAt: nowDate(),
    })
    .returning();
  if (!order) throw new Error("order insert failed");
  const release = (signatureMethod: "imported" | "typed_consent", signedAt: Date) =>
    insertWaiverRecord(db, {
      shopId: shop.id,
      bookingId: null,
      personId: entry.person.id,
      templateId: template.id,
      templateTitle: template.title,
      templateVersion: template.version,
      templateBody: template.body,
      status: "completed",
      signedName: entry.person.fullName,
      signatureMethod,
      consentedAt: signedAt,
      signedAt,
      medicalReviewRequired: false,
      completedAt: signedAt,
      ...(signatureMethod === "imported" ? { importedFromLabel: "Old Reef Divers" } : {}),
    });
  const sheet = () =>
    getDisputeSheet(db, {
      shopId: shop.id,
      orderId: order.id,
      shopName: shop.name,
      timezone: ZONE,
    });
  return { release, sheet };
}

describe("getDisputeSheet and an imported paper release", () => {
  it("counts a paper dated on the morning boat's own day", async () => {
    const seat = await morningBoatSeat();
    await seat.release("imported", at(DAY.day, 12));
    expect((await seat.sheet())?.waiver).toMatchObject({ method: "imported" });
  });

  it("leaves off a paper dated the day after the departure", async () => {
    const seat = await morningBoatSeat();
    await seat.release("imported", at(DAY.day + 1, 12));
    expect((await seat.sheet())?.waiver).toBeNull();
  });

  it("keeps the exact cutoff for a release signed in DiveDay after the boat left", async () => {
    const seat = await morningBoatSeat();
    await seat.release("typed_consent", at(DAY.day, 12));
    expect((await seat.sheet())?.waiver).toBeNull();
  });
});
