import { and, eq } from "drizzle-orm";
import { describe, expect, it, vi } from "vitest";
import "@/test/fake-analytics";
import type { AppDb } from "@/db/client";
import { bookings, peopleWithRemoved, personRoles, tripsWithDeleted } from "@/db/schema";
import { ALL_ROLES, type Role } from "@/lib/accounts/authz";
import { KIND_AUDIENCE } from "@/lib/day/today-kinds";
import { SEND_HOLD_MS } from "@/lib/messages/held-sends";
import { nowMs } from "@/lib/time/clock";
import { fileScopedShopContext } from "@/test/db";
import { signInAsPerson } from "@/test/harness";
import { heldRows } from "@/test/held-sends";

const fileCtx = fileScopedShopContext();

import { revalidatePath } from "next/cache";
import { holdRescheduleNotice } from "@/db/trips/trip-rescheduled";
import { moveTrip, reinstateTrip, setTripStatus } from "@/db/trips/trips";
import { insertPerson, insertStaff } from "@/test/rows";
import { holdSendAction, releaseHeldSendAction, undoHeldSendAction } from "./held-sends";

async function context() {
  const { db, shop } = fileCtx;
  const staff = await db
    .select({ personId: personRoles.personId, role: personRoles.role })
    .from(personRoles)
    .innerJoin(peopleWithRemoved, eq(peopleWithRemoved.id, personRoles.personId))
    .where(eq(peopleWithRemoved.shopId, shop.id));
  const owner = staff.find((row) => row.role === "owner");
  const captain = staff.find((row) => row.role === "captain");
  const [seat] = await db
    .select({ bookingId: bookings.id, tripId: tripsWithDeleted.id })
    .from(bookings)
    .innerJoin(tripsWithDeleted, eq(tripsWithDeleted.id, bookings.tripId))
    .where(and(eq(bookings.shopId, shop.id), eq(bookings.status, "booked")))
    .limit(1);
  if (!owner || !captain || !seat) throw new Error("fixture needs an owner, a captain and a seat");
  return { db, shop, owner, captain, seat };
}

async function signIn(person: { personId: string; role: Role }) {
  await signInAsPerson(person.personId, { claims: { roles: [person.role] } });
}

function dealForm(tripId: string, recipient: string): FormData {
  const form = new FormData();
  form.set("holdKind", "seat_offer");
  form.set("tripId", tripId);
  form.set("discountPercent", "25");
  form.append("interestId", recipient);
  return form;
}

/** ADR 20260906-before-you-ask, decision 2. */
describe("holdSendAction", () => {
  it("refuses a captain the last-minute deal blast", async () => {
    const { db, shop, captain, seat } = await context();
    await signIn(captain);
    await expect(holdSendAction(dealForm(seat.tripId, captain.personId))).rejects.toThrow(
      "not_authorized",
    );
    expect(await heldRows(db, { shopId: shop.id })).toEqual([]);
  });

  it("holds an owner's deal eight seconds, with ids only in the row", async () => {
    const { db, shop, owner, seat } = await context();
    await signIn(owner);
    const ticket = await holdSendAction(dealForm(seat.tripId, owner.personId));
    // Against the clock, which the suite freezes (`src/lib/time/clock.ts`).
    expect(ticket.runAt - nowMs()).toBe(SEND_HOLD_MS);
    const [row] = await heldRows(db, { shopId: shop.id });
    expect(row?.payload).toEqual({
      kind: "seat_offer",
      tripId: seat.tripId,
      interestIds: [owner.personId],
      discount: { percent: 25 },
    });
    expect(row?.actorPersonId).toBe(owner.personId);
  });

  it("holds a fixed-amount deal in minor units, typed in whole currency units", async () => {
    const { db, shop, owner, seat } = await context();
    await signIn(owner);
    const form = dealForm(seat.tripId, owner.personId);
    form.delete("discountPercent");
    form.set("discount", "20");
    form.set("discountKind", "amount");
    await holdSendAction(form);
    const [row] = await heldRows(db, { shopId: shop.id });
    expect(row?.payload).toEqual({
      kind: "seat_offer",
      tripId: seat.tripId,
      interestIds: [owner.personId],
      discount: { amountCents: 2_000 },
    });
  });

  it("refuses a discount's kind with a blank amount, and holds nothing", async () => {
    const { db, shop, owner, seat } = await context();
    await signIn(owner);
    const form = dealForm(seat.tripId, owner.personId);
    form.delete("discountPercent");
    form.set("discount", " ");
    form.set("discountKind", "percent");
    await expect(holdSendAction(form)).rejects.toThrow("invalid_discount");
    expect(await heldRows(db, { shopId: shop.id })).toEqual([]);
  });

  it("holds a waiver send from the surface's own hidden inputs, and Undo takes it back", async () => {
    const { db, shop, captain, seat } = await context();
    await signIn(captain);
    const form = new FormData();
    form.set("holdKind", "waiver_send");
    form.set("surface", "roster");
    form.set("tripId", seat.tripId);
    form.append("bookingId", seat.bookingId);
    const ticket = await holdSendAction(form);
    const [row] = await heldRows(db, { shopId: shop.id });
    expect(row?.payload).toEqual({
      kind: "waiver_send",
      bookingIds: [seat.bookingId],
      channel: "email",
      surface: "roster",
      tripId: seat.tripId,
    });
    expect(await undoHeldSendAction(ticket.id)).toBe(true);
    expect(await heldRows(db, { shopId: shop.id })).toEqual([]);
  });

  // Issue #2346: a rental ticket's send is its own surface, carries the
  // ticket, and its release refreshes that ticket rather than the diver record.
  it("holds a counter rental's waiver send with its ticket, and refreshes that ticket", async () => {
    const { db, shop, captain } = await context();
    await signIn(captain);
    const walkIn = await insertPerson(db, shop.id, { fullName: "Counter Walk-In" });
    const ticketId = "6f3c2a10-1b2c-4d3e-8f4a-5b6c7d8e9f00";
    const form = new FormData();
    form.set("holdKind", "waiver_send");
    form.set("surface", "counter");
    form.set("ticketId", ticketId);
    form.set("personId", walkIn.id);
    const ticket = await holdSendAction(form);
    const [row] = await heldRows(db, { shopId: shop.id });
    expect(row?.payload).toEqual({
      kind: "waiver_send",
      bookingIds: [],
      personId: walkIn.id,
      channel: "email",
      surface: "counter",
      ticketId,
    });

    vi.mocked(revalidatePath).mockClear();
    expect((await releaseHeldSendAction(ticket.id)).status).toBe("done");
    expect(revalidatePath).toHaveBeenCalledWith(`/shop/${shop.slug}/gear/rentals/${ticketId}`);
  });

  // Issue #4019: the diver record's "Yes, copy the link" carries the desk's
  // answer that a parent or guardian is at the counter, and nothing else does.
  it("carries the desk's guardian answer on a Copy link, and only a yes", async () => {
    const { db, shop, captain } = await context();
    await signIn(captain);
    const minor = await insertPerson(db, shop.id, {
      fullName: "Counter Minor",
      dateOfBirth: "2012-03-04",
    });
    const form = (answer?: string) => {
      const data = new FormData();
      data.set("holdKind", "waiver_send");
      data.set("surface", "diver");
      data.set("personId", minor.id);
      data.set("channel", "link");
      if (answer !== undefined) data.set("guardianPresent", answer);
      return data;
    };
    await holdSendAction(form("yes"));
    await holdSendAction(form("no"));
    const rows = await heldRows(db, { shopId: shop.id });
    expect(rows.map((row) => row.payload)).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ personId: minor.id, guardianPresent: true }),
        expect.not.objectContaining({ guardianPresent: expect.anything() }),
      ]),
    );
  });

  it("refuses a form that names no send at all", async () => {
    const { owner } = await context();
    await signIn(owner);
    const form = new FormData();
    form.set("holdKind", "waiver_send");
    form.set("surface", "roster");
    await expect(holdSendAction(form)).rejects.toThrow();
  });
});

/**
 * Issue #2134: Today shows the wait-list row to owners and managers only, and
 * the action behind it holds the same line.
 */
describe("holdSendAction wait-list invite", () => {
  const waitlistForm = (tripId: string) => {
    const form = new FormData();
    form.set("holdKind", "seat_offer");
    form.set("tripId", tripId);
    form.set("interestId", crypto.randomUUID());
    return form;
  };

  // The gate reads the database, not the session's cached roles.
  it("refuses a stale session that claims manager for a person the database says is crew", async () => {
    const { db, shop, captain, seat } = await context();
    await signInAsPerson(captain.personId, { claims: { roles: ["manager"] } });
    await expect(holdSendAction(waitlistForm(seat.tripId))).rejects.toThrow("not_authorized");
    expect(await heldRows(db, { shopId: shop.id })).toEqual([]);
  });

  for (const role of ALL_ROLES) {
    const allowed = KIND_AUDIENCE.seat_wanted.includes(role);
    it(`${allowed ? "does not refuse" : "refuses"} a ${role}`, async () => {
      const { db, shop, seat } = await context();
      const person = await insertStaff(db, shop.id, [role]);
      await signInAsPerson(person.id, { claims: { roles: [role] } });
      const attempt = holdSendAction(waitlistForm(seat.tripId));
      if (allowed) {
        const ticket = await attempt;
        expect((await heldRows(db, { shopId: shop.id })).map((row) => row.id)).toEqual([ticket.id]);
      } else {
        await expect(attempt).rejects.toThrow(
          role === "diver" ? "REDIRECT:/sign-in" : "not_authorized",
        );
        expect(await heldRows(db, { shopId: shop.id })).toEqual([]);
      }
    });
  }
});

/**
 * A departure with a booked seat that a move can still slide a day later:
 * scheduled, upcoming, no head count against it.
 */
async function movableTrip(db: AppDb, shopId: string) {
  const candidates = await db
    .selectDistinct({ id: tripsWithDeleted.id, startsAt: tripsWithDeleted.startsAt })
    .from(tripsWithDeleted)
    .innerJoin(bookings, eq(bookings.tripId, tripsWithDeleted.id))
    .where(
      and(
        eq(tripsWithDeleted.shopId, shopId),
        eq(tripsWithDeleted.status, "scheduled"),
        eq(bookings.status, "booked"),
      ),
    );
  for (const trip of candidates.filter((row) => row.startsAt.getTime() > nowMs())) {
    const moved = await moveTrip(
      db,
      shopId,
      trip.id,
      new Date(trip.startsAt.getTime() + 24 * 60 * 60 * 1000),
    );
    if (moved.ok) return { tripId: trip.id, toldStartsAt: trip.startsAt };
  }
  throw new Error("fixture needs a movable departure with a booked seat");
}

function tellThemForm(
  tripId: string,
  previousStartsAt?: string,
  meetingPointMoved = "false",
): FormData {
  const form = new FormData();
  form.set("holdKind", "trip_rescheduled");
  form.set("tripId", tripId);
  if (previousStartsAt) form.set("previousStartsAt", previousStartsAt);
  form.set("meetingPointMoved", meetingPointMoved);
  return form;
}

/**
 * Security review of the reschedule notice: the "It was <time>" a diver reads is the server's
 * record of what they were told, never a posted field, and a held send is taken back or sent early
 * only by someone the hold's own gate admits.
 */
describe("Tell them", () => {
  it("refuses when nothing records a move, whatever previous time is posted", async () => {
    const { db, shop, owner, seat } = await context();
    await signIn(owner);
    await expect(
      holdSendAction(tellThemForm(seat.tripId, "2020-01-01T06:00:00.000Z")),
    ).rejects.toThrow("nothing_to_send");
    expect(await heldRows(db, { shopId: shop.id })).toEqual([]);
  });

  it("ignores a posted previous time and says the one the divers were told", async () => {
    const { db, shop, owner } = await context();
    await signIn(owner);
    const { tripId, toldStartsAt } = await movableTrip(db, shop.id);
    const moveHeld = await holdRescheduleNotice(db, {
      shopId: shop.id,
      tripId,
      movedFrom: toldStartsAt,
      meetingPointMoved: false,
      actorPersonId: owner.personId,
    });
    if (!moveHeld) throw new Error("the move should hold a notice");
    expect(await undoHeldSendAction(moveHeld.id)).toBe(true);

    await holdSendAction(tellThemForm(tripId, "2020-01-01T06:00:00.000Z"));
    const [row] = await heldRows(db, { shopId: shop.id });
    expect(row?.payload).toMatchObject({ previousStartsAt: toldStartsAt.toISOString() });
  });
});

describe("Tell them and the meeting point", () => {
  async function undoneMove(meetingPointMoved: boolean) {
    const ctx = await context();
    await signIn(ctx.owner);
    const { tripId, toldStartsAt } = await movableTrip(ctx.db, ctx.shop.id);
    const moveHeld = await holdRescheduleNotice(ctx.db, {
      shopId: ctx.shop.id,
      tripId,
      movedFrom: toldStartsAt,
      meetingPointMoved,
      actorPersonId: ctx.owner.personId,
    });
    if (!moveHeld) throw new Error("the move should hold a notice");
    expect(await undoHeldSendAction(moveHeld.id)).toBe(true);
    return { ...ctx, tripId };
  }

  it("ignores a posted meetingPointMoved when the meeting point never moved", async () => {
    const { db, shop, tripId } = await undoneMove(false);
    await holdSendAction(tellThemForm(tripId, undefined, "true"));
    const [row] = await heldRows(db, { shopId: shop.id });
    expect(row?.payload).toMatchObject({ meetingPointMoved: false });
  });

  it("says the meeting point moved from the record, whatever is posted", async () => {
    const { db, shop, tripId } = await undoneMove(true);
    await holdSendAction(tellThemForm(tripId, undefined, "false"));
    const [row] = await heldRows(db, { shopId: shop.id });
    expect(row?.payload).toMatchObject({ meetingPointMoved: true });
  });
});

describe("undo and early release", () => {
  async function heldNotice() {
    const ctx = await context();
    const { tripId, toldStartsAt } = await movableTrip(ctx.db, ctx.shop.id);
    const held = await holdRescheduleNotice(ctx.db, {
      shopId: ctx.shop.id,
      tripId,
      movedFrom: toldStartsAt,
      meetingPointMoved: false,
      actorPersonId: ctx.owner.personId,
    });
    if (!held) throw new Error("the move should hold a notice");
    return { ...ctx, held };
  }

  it("answers a malformed id with nothing done rather than a throw", async () => {
    const { db, shop, owner, held } = await heldNotice();
    await signIn(owner);
    expect(await undoHeldSendAction("not-a-uuid")).toBe(false);
    expect(await releaseHeldSendAction("not-a-uuid")).toEqual({ status: "gone" });
    expect((await heldRows(db, { shopId: shop.id })).map((row) => row.id)).toEqual([held.id]);
  });

  it("refuses a captain's Undo of a manager's reschedule notice", async () => {
    const { db, shop, captain, held } = await heldNotice();
    await signIn(captain);
    await expect(undoHeldSendAction(held.id)).rejects.toThrow("not_authorized");
    expect((await heldRows(db, { shopId: shop.id })).map((row) => row.id)).toEqual([held.id]);
  });

  it("refuses a captain's early release of it", async () => {
    const { db, shop, captain, held } = await heldNotice();
    await signIn(captain);
    await expect(releaseHeldSendAction(held.id)).rejects.toThrow("not_authorized");
    expect((await heldRows(db, { shopId: shop.id })).map((row) => row.id)).toEqual([held.id]);
  });

  it("refuses a captain's Undo of an owner's deal blast", async () => {
    const { db, shop, owner, captain, seat } = await context();
    await signIn(owner);
    const ticket = await holdSendAction(dealForm(seat.tripId, owner.personId));
    await signIn(captain);
    await expect(undoHeldSendAction(ticket.id)).rejects.toThrow("not_authorized");
    expect(await heldRows(db, { shopId: shop.id })).toHaveLength(1);
  });
});

describe("a seat offer's own gates", () => {
  async function heldOffer(discounted: boolean) {
    const ctx = await context();
    await signIn(ctx.owner);
    const form = dealForm(ctx.seat.tripId, ctx.owner.personId);
    if (!discounted) form.delete("discountPercent");
    const ticket = await holdSendAction(form);
    return { ...ctx, form, ticket };
  }

  async function asDesk(db: AppDb, shopId: string) {
    await signInAsPerson((await insertStaff(db, shopId, ["desk"])).id);
  }

  it("keeps a discount from the desk, which may offer an ordinary seat", async () => {
    const { db, shop, form, ticket } = await heldOffer(true);
    await asDesk(db, shop.id);
    await expect(holdSendAction(form)).rejects.toThrow("not_authorized");
    await expect(undoHeldSendAction(ticket.id)).rejects.toThrow("not_authorized");
    await expect(releaseHeldSendAction(ticket.id)).rejects.toThrow("not_authorized");
    expect(await heldRows(db, { shopId: shop.id })).toHaveLength(1);
  });

  it("lets the desk take back an ordinary offer, and not a captain", async () => {
    const { db, shop, captain, ticket } = await heldOffer(false);
    await signIn(captain);
    await expect(undoHeldSendAction(ticket.id)).rejects.toThrow("not_authorized");
    await asDesk(db, shop.id);
    expect(await undoHeldSendAction(ticket.id)).toBe(true);
  });
});

describe("telling the divers a departure is back on", () => {
  async function reinstated() {
    const setup = await context();
    const { db, shop, seat } = setup;
    await setTripStatus(db, {
      shopId: shop.id,
      tripId: seat.tripId,
      status: "cancelled",
      actorPersonId: null,
    });
    await reinstateTrip(db, { shopId: shop.id, tripId: seat.tripId, actorPersonId: null });
    const form = new FormData();
    form.set("holdKind", "back_on_notice");
    form.set("tripId", seat.tripId);
    return { ...setup, form };
  }

  it("refuses a captain the hold, and the early release of a manager's", async () => {
    const { owner, captain, form } = await reinstated();
    await signIn(captain);
    await expect(holdSendAction(form)).rejects.toThrow("not_authorized");
    await signIn(owner);
    const held = await holdSendAction(form);
    await signIn(captain);
    await expect(releaseHeldSendAction(held.id)).rejects.toThrow("not_authorized");
  });

  it("holds nothing for a departure that is not waiting to tell anyone", async () => {
    const { owner, seat, db, shop } = await context();
    await db
      .update(tripsWithDeleted)
      .set({ backOnUntoldAt: null })
      .where(and(eq(tripsWithDeleted.id, seat.tripId), eq(tripsWithDeleted.shopId, shop.id)));
    await signIn(owner);
    const form = new FormData();
    form.set("holdKind", "back_on_notice");
    form.set("tripId", seat.tripId);
    await expect(holdSendAction(form)).rejects.toThrow("nothing_to_send");
  });
});
