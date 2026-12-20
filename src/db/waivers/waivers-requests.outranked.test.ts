import { randomUUID } from "node:crypto";
import { and, eq, isNull } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { createPerson } from "@/db/people/people";
import { waiverRecords } from "@/db/schema";
import { getTripRoster, listStaff } from "@/db/trips/trips";
import { upcomingTripsWithCounts } from "@/db/trips/trips-queries.test-support";
import { completeWaiver } from "@/db/waivers/waivers-completion";
import { recordMedicalEvaluation } from "@/db/waivers/waivers-medical";
import { issueWaiverRequest, openWaiverInThread } from "@/db/waivers/waivers-requests";
import { nowDate } from "@/lib/time/clock";
import { fileScopedShopContext } from "@/test/db";
import { otherShop } from "@/test/other-shop";
import { medicalReferralAnswers } from "@/test/substrate-fixtures/db/waivers-test-fixtures";

const fileCtx = fileScopedShopContext();

async function seat(index: number) {
  const { db, shop } = fileCtx;
  const trips = await upcomingTripsWithCounts(db, shop.id, new Date(0));
  const trip = trips.find((row) => row.title === "Morning Two-Tank — Molasses Reef");
  if (!trip) throw new Error("demo trip missing");
  const entry = (await getTripRoster(db, shop.id, trip.id))[index];
  if (!entry) throw new Error("seat missing");
  const staff = await listStaff(db, shop.id);
  const owner = staff.find((row) => row.roles.includes("owner"))?.person;
  const captain = staff.find(
    (row) =>
      row.roles.includes("captain") &&
      !row.roles.includes("owner") &&
      !row.roles.includes("manager"),
  )?.person;
  if (!owner || !captain) throw new Error("staff missing");
  return { db, shop, trip, booking: entry.booking, person: entry.person, owner, captain };
}

type Seat = Awaited<ReturnType<typeof seat>>;

async function refuse({ db, shop, person, owner }: Seat) {
  const at = new Date(nowDate().getTime() - 3 * 60 * 60 * 1000);
  const release = await issueWaiverRequest(db, { shopId: shop.id, personId: person.id, now: at });
  if (!release.ok) throw new Error(release.reason);
  await completeWaiver(db, release.key, {
    signerName: person.fullName,
    agreed: true,
    medicalAnswers: medicalReferralAnswers,
    now: at,
  });
  const answered = await recordMedicalEvaluation(db, {
    outcome: "not_cleared",
    shopId: shop.id,
    timeZone: shop.timezone,
    personId: person.id,
    recordedByPersonId: owner.id,
    evaluatedOn: at.toISOString().slice(0, 10),
    physicianName: "Dr. Imani Reyes",
    now: new Date(at.getTime() + 60_000),
  });
  if (!answered.ok) throw new Error("refusal not recorded");
}

async function live(s: Seat) {
  return s.db
    .select({ id: waiverRecords.id, status: waiverRecords.status })
    .from(waiverRecords)
    .where(
      and(
        eq(waiverRecords.shopId, s.shop.id),
        eq(waiverRecords.bookingId, s.booking.id),
        isNull(waiverRecords.supersededAt),
      ),
    );
}

function open(s: Seat, actorPersonId: string | null, shopId = s.shop.id) {
  return openWaiverInThread(s.db, {
    shopId,
    bookingId: s.booking.id,
    expectedPersonId: s.person.id,
    expectedTripId: s.trip.id,
    actorPersonId,
  });
}

describe("a seat signed clean before a standing refusal", () => {
  it("opens nothing for a diver-facing door (null actor) or a captain", async () => {
    const s = await seat(0);
    await refuse(s);
    const before = await live(s);
    expect(before).toEqual([expect.objectContaining({ status: "completed" })]);

    expect(await open(s, null)).toEqual({ ok: false, reason: "not_authorized" });
    expect(await open(s, s.captain.id)).toEqual({ ok: false, reason: "not_authorized" });
    expect(await live(s)).toEqual(before);
  });

  it("opens nothing across shops: another shop's person here, or this seat under another shop", async () => {
    const s = await seat(1);
    await refuse(s);
    const before = await live(s);
    const { shop: other } = await otherShop(s.db);
    const otherOwner = await createPerson(s.db, {
      shopId: other.id,
      fullName: "Other Owner",
      email: `${randomUUID()}@example.com`,
      phone: null,
      origin: "counter",
      roles: ["owner"],
    });

    expect(await open(s, otherOwner.id)).toEqual({ ok: false, reason: "not_authorized" });
    // This shop's owner naming the seat under another shop's id.
    expect(await open(s, s.owner.id, other.id)).toEqual({
      ok: false,
      reason: "booking_not_found",
    });
    expect(await live(s)).toEqual(before);
  });

  it("keeps a signed seat when the refusal is on somebody else", async () => {
    const refused = await seat(2);
    await refuse(refused);
    const s = await seat(3);
    const before = await live(s);
    expect(before).toEqual([expect.objectContaining({ status: "completed" })]);

    expect(await open(s, s.owner.id)).toEqual({ ok: false, reason: "already_completed" });
    expect(await live(s)).toEqual(before);
  });

  it("supersedes only this seat when the owner opens it", async () => {
    const s = await seat(4);
    await refuse(s);
    const neighbour = await seat(3);
    const neighbourBefore = await live(neighbour);

    const opened = await open(s, s.owner.id);

    expect(opened).toEqual({ ok: true, recordId: expect.any(String) });
    expect(await live(s)).toEqual([expect.objectContaining({ status: "pending" })]);
    expect(await live(neighbour)).toEqual(neighbourBefore);
  });

  it("leaves a seat whose own release the physician refused to the retire step", async () => {
    const s = await seat(5);
    const issued = await issueWaiverRequest(s.db, {
      shopId: s.shop.id,
      bookingId: s.booking.id,
      actorPersonId: s.owner.id,
    });
    if (!issued.ok) throw new Error(issued.reason);
    await completeWaiver(s.db, issued.key, {
      signerName: s.person.fullName,
      agreed: true,
      medicalAnswers: medicalReferralAnswers,
    });
    const answered = await recordMedicalEvaluation(s.db, {
      outcome: "not_cleared",
      shopId: s.shop.id,
      timeZone: s.shop.timezone,
      personId: s.person.id,
      recordedByPersonId: s.owner.id,
      evaluatedOn: nowDate().toISOString().slice(0, 10),
      physicianName: "Dr. Imani Reyes",
      now: new Date(nowDate().getTime() + 60_000),
    });
    if (!answered.ok) throw new Error("refusal not recorded");
    const before = await live(s);

    expect(await open(s, s.owner.id)).toEqual({ ok: false, reason: "already_completed" });
    expect(await live(s)).toEqual(before);
  });
});
