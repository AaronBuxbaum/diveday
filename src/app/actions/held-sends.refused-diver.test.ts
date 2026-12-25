import { and, eq, isNull } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import "@/test/fake-next-server";
import "@/test/fake-analytics";
import { getBookingReadiness } from "@/db/boarding/readiness";
import { waiverRecords } from "@/db/schema";
import { getTripRoster, listStaff } from "@/db/trips/trips";
import { upcomingTripsWithCounts } from "@/db/trips/trips-queries.test-support";
import { waiverLinkDoor } from "@/db/waivers/waiver-doors";
import { deliverWaiverBatch } from "@/db/waivers/waiver-issue";
import { completeWaiver } from "@/db/waivers/waivers-completion";
import { recordMedicalEvaluation } from "@/db/waivers/waivers-medical";
import { issueWaiverRequest } from "@/db/waivers/waivers-requests";
import type { Role } from "@/lib/accounts/authz";
import { nowDate } from "@/lib/time/clock";
import { fileScopedShopContext } from "@/test/db";
import { signInAsPerson } from "@/test/harness";
import { heldRows } from "@/test/held-sends";
import { redirectedTo } from "@/test/staff-session";
import {
  clearAnswers,
  medicalReferralAnswers,
} from "@/test/substrate-fixtures/db/waivers-test-fixtures";
import { sendNewWaiverAction } from "../shop/[shopSlug]/trips/[id]/roster-waiver-actions";
import { holdSendAction, releaseHeldSendAction } from "./held-sends";

const fileCtx = fileScopedShopContext();

async function rosterSeat(tripTitle: string, index: number) {
  const { db, shop } = fileCtx;
  const trips = await upcomingTripsWithCounts(db, shop.id, new Date(0));
  const trip = trips.find((row) => row.title === tripTitle);
  if (!trip) throw new Error(`demo trip ${tripTitle} missing`);
  const entry = (await getTripRoster(db, shop.id, trip.id))[index];
  if (!entry) throw new Error(`demo roster has no seat ${index}`);
  const staff = await listStaff(db, shop.id);
  const owner = staff.find((row) => row.roles.includes("owner"))?.person;
  const captain = staff.find(
    (row) =>
      row.roles.includes("captain") &&
      !row.roles.includes("owner") &&
      !row.roles.includes("manager"),
  )?.person;
  if (!owner || !captain) throw new Error("demo owner and captain missing");
  return { db, shop, trip, booking: entry.booking, person: entry.person, owner, captain };
}

type Seat = Awaited<ReturnType<typeof rosterSeat>>;

async function physicianSaysNo({ db, shop, person, owner }: Seat) {
  const disclosedAt = new Date(nowDate().getTime() - 3 * 60 * 60 * 1000);
  const release = await issueWaiverRequest(db, {
    shopId: shop.id,
    personId: person.id,
    now: disclosedAt,
  });
  if (!release.ok) throw new Error(`release refused: ${release.reason}`);
  await completeWaiver(db, release.key, {
    signerName: person.fullName,
    agreed: true,
    medicalAnswers: medicalReferralAnswers,
    now: disclosedAt,
  });
  const answered = await recordMedicalEvaluation(db, {
    outcome: "not_cleared",
    shopId: shop.id,
    timeZone: shop.timezone,
    personId: person.id,
    recordedByPersonId: owner.id,
    evaluatedOn: disclosedAt.toISOString().slice(0, 10),
    physicianName: "Dr. Imani Reyes",
    now: new Date(disclosedAt.getTime() + 60_000),
  });
  if (!answered.ok) throw new Error("refusal not recorded");
  return release.recordId;
}

function waiverSendForm(fields: Record<string, string>): FormData {
  const form = new FormData();
  form.set("holdKind", "waiver_send");
  form.set("channel", "link");
  for (const [name, value] of Object.entries(fields)) form.set(name, value);
  return form;
}

async function signIn(personId: string, role: Role) {
  await signInAsPerson(personId, { claims: { roles: [role] } });
}

async function sentToken(form: FormData): Promise<string | null> {
  const ticket = await holdSendAction(form);
  const released = await releaseHeldSendAction(ticket.id);
  return released?.status === "done" && released.outcome.kind === "waiver_send"
    ? (released.outcome.links[0]?.token ?? null)
    : null;
}

async function refusalRetired(seat: Seat, refusalId: string) {
  const [row] = await seat.db
    .select({ supersededAt: waiverRecords.supersededAt })
    .from(waiverRecords)
    .where(and(eq(waiverRecords.shopId, seat.shop.id), eq(waiverRecords.id, refusalId)));
  return row?.supersededAt !== null;
}

async function liveSeatRelease(seat: Seat) {
  return seat.db
    .select({ id: waiverRecords.id, status: waiverRecords.status })
    .from(waiverRecords)
    .where(
      and(
        eq(waiverRecords.shopId, seat.shop.id),
        eq(waiverRecords.bookingId, seat.booking.id),
        isNull(waiverRecords.supersededAt),
      ),
    );
}

async function notCleared(seat: Seat) {
  const readiness = await getBookingReadiness(seat.db, seat.shop.id, seat.booking.id);
  return readiness?.blockers.some((blocker) => blocker.code === "medical_not_cleared") ?? false;
}

describe("a fresh release to a diver a physician refused", () => {
  it("is refused to a captain on the diver record, with nothing held or retired", async () => {
    const seat = await rosterSeat("Night Dive — City of Washington", 0);
    const refusalId = await physicianSaysNo(seat);
    await signIn(seat.captain.id, "captain");
    const before = await heldRows(seat.db, { shopId: seat.shop.id });

    await expect(
      holdSendAction(waiverSendForm({ surface: "diver", personId: seat.person.id })),
    ).rejects.toThrow("not_authorized");

    expect(await heldRows(seat.db, { shopId: seat.shop.id })).toEqual(before);
    expect(await refusalRetired(seat, refusalId)).toBe(false);
    expect(await notCleared(seat)).toBe(true);
  });

  it("is refused to a captain naming another of the diver's seats", async () => {
    const seat = await rosterSeat("Two-Tank Reef — Molasses & French", 0);
    await physicianSaysNo(seat);
    await signIn(seat.captain.id, "captain");
    const seatBefore = await liveSeatRelease(seat);

    await expect(
      holdSendAction(
        waiverSendForm({ surface: "roster", bookingId: seat.booking.id, tripId: seat.trip.id }),
      ),
    ).rejects.toThrow("not_authorized");

    expect(await liveSeatRelease(seat)).toEqual(seatBefore);
    expect(await notCleared(seat)).toBe(true);
  });

  it("opens nothing for a captain's send that reaches the release step", async () => {
    const seat = await rosterSeat("Night Dive — City of Washington", 1);
    const refusalId = await physicianSaysNo(seat);
    const seatBefore = await liveSeatRelease(seat);

    const outcome = await deliverWaiverBatch(seat.db, seat.shop.id, {
      bookingIds: [seat.booking.id],
      personId: seat.person.id,
      channel: "link",
      actorPersonId: seat.captain.id,
    });

    expect({ links: outcome.links, sent: outcome.sent, errors: outcome.errors.length }).toEqual({
      links: [],
      sent: [],
      errors: 2,
    });
    expect(await refusalRetired(seat, refusalId)).toBe(false);
    expect(await liveSeatRelease(seat)).toEqual(seatBefore);
  });

  it("is the owner's to send from the diver record, and signing it clean clears the diver", async () => {
    const seat = await rosterSeat("Night Dive — City of Washington", 2);
    await physicianSaysNo(seat);
    await signIn(seat.owner.id, "owner");

    const token = await sentToken(waiverSendForm({ surface: "diver", personId: seat.person.id }));

    if (!token) throw new Error("the owner's link was not minted");
    const door = await waiverLinkDoor(seat.db, token);
    if (!door) throw new Error("counter link has no door");
    await completeWaiver(seat.db, door.key, {
      signerName: seat.person.fullName,
      agreed: true,
      medicalAnswers: clearAnswers,
    });
    expect(await notCleared(seat)).toBe(false);
  });

  it("is still a captain's to send to a diver no physician refused", async () => {
    const seat = await rosterSeat("Dawn Two-Tank — Molasses Reef", 0);
    await signIn(seat.captain.id, "captain");

    const token = await sentToken(waiverSendForm({ surface: "diver", personId: seat.person.id }));

    expect(token).toEqual(expect.any(String));
  });

  it("is the owner's Send a new waiver on the roster, on a seat whose release predates the refusal", async () => {
    const seat = await rosterSeat("Morning Two-Tank — Molasses Reef", 5);
    await physicianSaysNo(seat);
    await signIn(seat.owner.id, "owner");
    const form = new FormData();
    form.set("bookingId", seat.booking.id);

    const landed = await redirectedTo(() => sendNewWaiverAction(seat.trip.id, form));

    expect(landed).toMatch(/new-waiver-(sent|ready)/);
    expect(await liveSeatRelease(seat)).toEqual([expect.objectContaining({ status: "pending" })]);
  });

  it("is the owner's Send a new waiver on the roster, on a seat whose clean release was signed before the refusal", async () => {
    const seat = await rosterSeat("Morning Two-Tank — Molasses Reef", 0);
    const [signedBefore] = await liveSeatRelease(seat);
    expect(signedBefore).toEqual(expect.objectContaining({ status: "completed" }));
    await physicianSaysNo(seat);
    expect(await notCleared(seat)).toBe(true);
    await signIn(seat.owner.id, "owner");
    const form = new FormData();
    form.set("bookingId", seat.booking.id);

    const landed = await redirectedTo(() => sendNewWaiverAction(seat.trip.id, form));

    expect(landed).toMatch(/new-waiver-(sent|ready)/);
    expect(await liveSeatRelease(seat)).toEqual([expect.objectContaining({ status: "pending" })]);
    expect(await notCleared(seat)).toBe(true);
  });

  it("is a captain's to hand over once the owner's Send a new waiver opened it", async () => {
    const seat = await rosterSeat("Deep Wreck Charter — the Duane on EANx", 0);
    await physicianSaysNo(seat);
    await signIn(seat.owner.id, "owner");
    const form = new FormData();
    form.set("bookingId", seat.booking.id);
    expect(await redirectedTo(() => sendNewWaiverAction(seat.trip.id, form))).toMatch(
      /new-waiver-(sent|ready)/,
    );
    const opened = await liveSeatRelease(seat);
    await signIn(seat.captain.id, "captain");

    const ticket = await holdSendAction(
      waiverSendForm({ surface: "roster", bookingId: seat.booking.id, tripId: seat.trip.id }),
    );
    const released = await releaseHeldSendAction(ticket.id);

    expect(
      released?.status === "done" && released.outcome.kind === "waiver_send"
        ? released.outcome.links.map((link) => link.name)
        : released,
    ).toEqual([seat.person.fullName]);
    expect(await liveSeatRelease(seat)).toEqual(opened);
    expect(opened).toEqual([expect.objectContaining({ status: "pending" })]);
  });
});
