// @vitest-environment node
import { and, eq } from "drizzle-orm";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { issueBookingCapability } from "@/db/bookings/booking-capabilities";
import { revokeBookingCapabilities } from "@/db/bookings/booking-capability-lifecycle";
import { staleReadinessBookingForResend } from "@/db/bookings/booking-capability-stale";
import { cancelBooking, createBooking } from "@/db/bookings/bookings";
import type { AppDb } from "@/db/client";
import {
  bookingCapabilities,
  bookings,
  courses,
  notificationDeliveries,
  peopleWithRemoved,
  tripsWithDeleted,
} from "@/db/schema/index";
import { setTripStatus } from "@/db/trips/trips";
import { upcomingTripsWithCounts } from "@/db/trips/trips-queries.test-support";
import { nowDate } from "@/lib/time/clock";
import { fileScopedShopContext } from "@/test/db";
import { record } from "@/test/narrow";
import {
  planReadinessLinkRescue,
  RESCUE_RESEND_COOLDOWN_MS,
  sendPlannedReadinessLink,
} from "./readiness-link-rescue";

async function emailFreshReadinessLink(db: AppDb, token: string, now: Date = nowDate()) {
  const plan = await planReadinessLinkRescue(db, token, now);
  return plan.ok ? sendPlannedReadinessLink(db, plan, now) : plan.reason;
}

/**
 * Whoever holds an expired readiness URL can reach this, including whoever it leaked to: the caller
 * gets a bare code and the fresh link goes to the address already on the booking.
 */

const APP_ORIGIN = "https://diveday.test";
const site = vi.hoisted((): { origin: string | null } => ({ origin: null }));

vi.mock("@/lib/messages/notifications/app-url", () => ({
  publicAppUrl: () => site.origin,
}));

const sent = vi.fn();
const delivery = vi.hoisted((): { status: "sent" | "failed" } => ({ status: "sent" }));
vi.mock("@/db/messages/notifications", () => ({
  // No staff session sends from here: the coordinated send reads no actor.
  scopedSendActor: () => null,
  withSendActor: <T>(_actor: unknown, run: () => T) => run(),
  // Records the delivery row as the real one does: the rescue's cooldown reads it.
  sendAndRecordNotification: async (
    db: AppDb,
    notification: { shopId: string; bookingId: string },
  ) => {
    sent(notification);
    await db.insert(notificationDeliveries).values({
      shopId: notification.shopId,
      bookingId: notification.bookingId,
      kind: "readiness_link",
      status: delivery.status,
      attemptedAt: nowDate(),
    });
    return delivery.status === "sent"
      ? { status: "sent", providerMessageId: "test" }
      : { status: "failed" };
  },
}));

const ctx = fileScopedShopContext();

beforeEach(() => {
  sent.mockClear();
  delivery.status = "sent";
  site.origin = APP_ORIGIN;
});

async function bookedDiver(db: AppDb, shopId: string, tripId: string, email?: string) {
  const outcome = await createBooking(db, {
    actor: "staff",
    shopId,
    tripId,
    fullName: "Nora Quinn",
    email: email ?? "nora@example.com",
  });
  if (!outcome.ok) throw new Error("expected booking to succeed");
  return outcome.bookingId;
}

async function bookingWithDeadLink(email?: string) {
  const { db, shop } = ctx;
  const [trip] = await upcomingTripsWithCounts(db, shop.id);
  if (!trip) throw new Error("expected a seeded trip");
  const bookingId = await bookedDiver(db, shop.id, trip.id, email);
  const issued = await issueBookingCapability(db, {
    shopId: shop.id,
    bookingId,
    purpose: "readiness",
  });
  if (!issued) throw new Error("expected a capability");
  // Revoked rather than aged out: same deadness, no clock to move.
  await revokeBookingCapabilities(db, { shopId: shop.id, bookingId, purpose: "readiness" });
  return { db, shop, bookingId, token: issued.token };
}

describe("emailFreshReadinessLink", () => {
  it("sends a fresh link to the address already on the booking", async () => {
    const { db, bookingId, token } = await bookingWithDeadLink();

    expect(await emailFreshReadinessLink(db, token)).toBe("sent");

    expect(sent).toHaveBeenCalledTimes(1);
    const notification = record(sent.mock.calls[0]?.[0]);
    expect(notification.kind).toBe("readiness_link");
    expect(notification.to).toBe("nora@example.com");
    expect(notification.bookingId).toBe(bookingId);
    expect(String(notification.readinessUrl)).toMatch(new RegExp(`^${APP_ORIGIN}/ready/`));
    expect(String(notification.readinessUrl)).not.toContain(token);
  });

  it("leaves a boat day's rescue without a course flag (issue #4912)", async () => {
    const { db, token } = await bookingWithDeadLink();
    await emailFreshReadinessLink(db, token);
    expect(sent.mock.calls[0]?.[0]).not.toHaveProperty("courseSession");
  });

  it("says it is a course session when the booking's trip has a course (issue #4912)", async () => {
    const { db, shop, bookingId, token } = await bookingWithDeadLink();
    const [course] = await db.select({ id: courses.id }).from(courses).limit(1);
    if (!course) throw new Error("expected a seeded course");
    const [booking] = await db
      .select({ tripId: bookings.tripId })
      .from(bookings)
      .where(and(eq(bookings.id, bookingId), eq(bookings.shopId, shop.id)));
    if (!booking) throw new Error("expected the booking");
    await db
      .update(tripsWithDeleted)
      .set({ courseId: course.id })
      .where(eq(tripsWithDeleted.id, booking.tripId));
    expect(await emailFreshReadinessLink(db, token)).toBe("sent");
    expect(sent.mock.calls[0]?.[0]).toMatchObject({ courseSession: true });
  });

  it("tells the caller nothing but a code", async () => {
    const { db, token } = await bookingWithDeadLink();
    const outcome = await emailFreshReadinessLink(db, token);
    // A bearer of a leaked dead URL learns only that a delivery happened.
    expect(outcome).toBe("sent");
    expect(typeof outcome).toBe("string");
  });

  /** A live mailed link may never have reached the diver: its send can bounce. */
  it("re-sends the booking's live delivered link instead of refusing", async () => {
    const { db, shop, bookingId, token } = await bookingWithDeadLink();
    const live = await issueBookingCapability(db, {
      shopId: shop.id,
      bookingId,
      purpose: "readiness",
      delivered: true,
    });

    expect(await emailFreshReadinessLink(db, token)).toBe("sent");
    const notification = record(sent.mock.calls[0]?.[0]);
    expect(String(notification.readinessUrl)).toContain(live?.token ?? "missing");
  });

  /** Decided under the booking lock from the delivery trail, so it holds when the rate limiter fails open. */
  it("mails once per cooldown, and again at once after a failed send", async () => {
    const { db, token } = await bookingWithDeadLink();
    delivery.status = "failed";
    expect(await emailFreshReadinessLink(db, token)).toBe("failed");
    delivery.status = "sent";
    expect(await emailFreshReadinessLink(db, token)).toBe("sent");
    expect(await emailFreshReadinessLink(db, token)).toBe("current_link_live");
    expect(sent).toHaveBeenCalledTimes(2);
    const later = new Date(nowDate().getTime() + RESCUE_RESEND_COOLDOWN_MS + 1000);
    expect(await emailFreshReadinessLink(db, token, later)).toBe("sent");
  });

  it("mails a fresh link when only the browser's undelivered link is alive", async () => {
    const { db, shop, bookingId, token } = await bookingWithDeadLink();
    await issueBookingCapability(db, { shopId: shop.id, bookingId, purpose: "readiness" });

    expect(await emailFreshReadinessLink(db, token)).toBe("sent");
    expect(sent).toHaveBeenCalledTimes(1);
  });

  it("says unavailable for a token that was never ours", async () => {
    const { db } = await bookingWithDeadLink();
    expect(await emailFreshReadinessLink(db, "not-a-real-token")).toBe("unavailable");
    expect(sent).not.toHaveBeenCalled();
  });

  /** `issueBookingCapability` owns the refusal of a cancelled booking. */
  it("says unavailable once the booking is canceled", async () => {
    const { db, shop, bookingId, token } = await bookingWithDeadLink();
    await cancelBooking(db, shop.id, bookingId);

    expect(await emailFreshReadinessLink(db, token)).toBe("unavailable");
    expect(sent).not.toHaveBeenCalled();
  });

  it("says no_email when there is no address to send to, and issues nothing", async () => {
    const { db, shop, bookingId, token } = await bookingWithDeadLink();
    await db
      .update(peopleWithRemoved)
      .set({ email: null })
      .where(eq(peopleWithRemoved.shopId, shop.id));

    expect(await emailFreshReadinessLink(db, token)).toBe("no_email");
    expect(sent).not.toHaveBeenCalled();
    // Checked before issuing, or it would spend one of the booking's live slots.
    const live = await db
      .select({ id: bookingCapabilities.id })
      .from(bookingCapabilities)
      .where(
        and(
          eq(bookingCapabilities.bookingId, bookingId),
          eq(bookingCapabilities.purpose, "readiness"),
        ),
      );
    expect(live).toHaveLength(1);
  });

  it("lets the same dead link rescue again once its replacement has died too", async () => {
    const { db, shop, bookingId, token } = await bookingWithDeadLink();
    expect(await emailFreshReadinessLink(db, token)).toBe("sent");
    const first = record(sent.mock.calls[0]?.[0]);

    await revokeBookingCapabilities(db, { shopId: shop.id, bookingId, purpose: "readiness" });
    const later = new Date(nowDate().getTime() + RESCUE_RESEND_COOLDOWN_MS + 1000);
    expect(await emailFreshReadinessLink(db, token, later)).toBe("sent");
    const second = record(sent.mock.calls[1]?.[0]);
    expect(second.readinessUrl).not.toBe(first.readinessUrl);
  });

  /** `verifyBookingCapability` fails closed on a cancelled trip while `issueBookingCapability` does not. */
  it("refuses once the trip is canceled, rather than pointing at a link that cannot work", async () => {
    const { db, shop, bookingId, token } = await bookingWithDeadLink();
    const [trip] = await upcomingTripsWithCounts(db, shop.id);
    if (!trip) throw new Error("expected a seeded trip");
    // Cancelled the way a blow-out cancels it: the bookings stay.
    await setTripStatus(db, { shopId: shop.id, tripId: trip.id, status: "cancelled" });

    expect(await emailFreshReadinessLink(db, token)).toBe("unavailable");
    expect(sent).not.toHaveBeenCalled();
    // The same answer whether or not a live capability exists.
    await issueBookingCapability(db, { shopId: shop.id, bookingId, purpose: "readiness" });
    expect(await emailFreshReadinessLink(db, token)).toBe("unavailable");
    expect(sent).not.toHaveBeenCalled();
  });

  it("mails once when two taps were both planned before either was sent", async () => {
    const { db, token } = await bookingWithDeadLink();
    const now = nowDate();
    const plan = await planReadinessLinkRescue(db, token, now);
    if (!plan.ok) throw new Error("expected a plan");
    expect(await sendPlannedReadinessLink(db, plan, now)).toBe("sent");
    expect(await sendPlannedReadinessLink(db, plan, now)).toBe("current_link_live");
    expect(sent).toHaveBeenCalledTimes(1);
  });

  it("fails rather than mailing a link with no site to point at", async () => {
    const { db, token } = await bookingWithDeadLink();
    site.origin = null;
    expect(await emailFreshReadinessLink(db, token)).toBe("failed");
    expect(sent).not.toHaveBeenCalled();
  });

  it("mails nothing when the booking is canceled between the plan and the send", async () => {
    const { db, shop, bookingId, token } = await bookingWithDeadLink();
    const plan = await planReadinessLinkRescue(db, token);
    if (!plan.ok) throw new Error("expected a plan");
    await cancelBooking(db, shop.id, bookingId);
    expect(await sendPlannedReadinessLink(db, plan)).toBe("unavailable");
    expect(sent).not.toHaveBeenCalled();
  });

  it("mails nothing when a party lead turns out to have typed a minor's address", async () => {
    const { db, bookingId, token } = await bookingWithDeadLink();
    const plan = await planReadinessLinkRescue(db, token);
    if (!plan.ok) throw new Error("expected a plan");
    await db
      .update(bookings)
      .set({ contactTypedByLeadAt: nowDate(), claimedAt: null })
      .where(eq(bookings.id, bookingId));
    expect(await sendPlannedReadinessLink(db, plan)).toBe("unavailable");
    expect(sent).not.toHaveBeenCalled();
  });

  /** The action rate-limits between the plan and the send, so a refusal the plan reaches costs nothing. */
  it("decides every refusal before anything is issued or spent", async () => {
    const { db, token } = await bookingWithDeadLink();
    expect(await emailFreshReadinessLink(db, token)).toBe("sent");
    sent.mockClear();

    const plan = await planReadinessLinkRescue(db, token);
    expect(plan).toEqual({ ok: false, reason: "current_link_live" });
    expect(sent).not.toHaveBeenCalled();
  });
});

describe("staleReadinessBookingForResend", () => {
  it("resolves a dead readiness token to its own booking and no other", async () => {
    const { db, shop, bookingId, token } = await bookingWithDeadLink();
    expect(await staleReadinessBookingForResend(db, token)).toEqual({
      shopId: shop.id,
      bookingId,
    });
  });

  it("does not resolve a token issued for a different purpose", async () => {
    const { db, shop } = ctx;
    const [trip] = await upcomingTripsWithCounts(db, shop.id);
    if (!trip) throw new Error("expected a seeded trip");
    const bookingId = await bookedDiver(db, shop.id, trip.id);
    const confirm = await issueBookingCapability(db, {
      shopId: shop.id,
      bookingId,
      purpose: "confirm",
    });
    if (!confirm) throw new Error("expected a capability");

    expect(await staleReadinessBookingForResend(db, confirm.token)).toBeNull();
  });
});
