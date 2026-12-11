// @vitest-environment node
import { and, eq } from "drizzle-orm";
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  issueBookingCapability,
  revokeBookingCapabilities,
  staleReadinessBookingForResend,
} from "@/db/bookings/booking-capabilities";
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
import {
  emailFreshReadinessLink,
  planReadinessLinkRescue,
  RESCUE_RESEND_COOLDOWN_MS,
} from "./readiness-link-rescue";

/**
 * **The rescue a dead trip-prep link offers, and everything it must not do.**
 *
 * A readiness URL *is* its capability, so this action is reachable by whoever
 * holds an expired one — including whoever it leaked to. The tests that matter
 * are therefore the refusals: the caller gets a bare code, the fresh link goes
 * to the address already on the booking, and a live link is never replaced.
 */

const APP_ORIGIN = "https://diveday.test";

vi.mock("@/lib/messages/notifications/app-url", () => ({
  publicAppUrl: () => APP_ORIGIN,
}));

const sent = vi.fn();
const delivery = vi.hoisted(() => ({ status: "sent" as "sent" | "failed" }));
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

// One seeded database for the file and a rolled-back transaction per test
// (src/test/db.ts, `fileScopedShopContext`); nothing here commits or races.
const ctx = fileScopedShopContext();

beforeEach(() => {
  sent.mockClear();
  delivery.status = "sent";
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

/** A booking holding one readiness capability that has already been revoked. */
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
    const notification = sent.mock.calls[0]?.[0] as Record<string, unknown>;
    expect(notification.kind).toBe("readiness_link");
    // **To the address on file, and to nothing the caller supplied** — the
    // action takes a token and nothing else, so there is no address to pass.
    expect(notification.to).toBe("nora@example.com");
    expect(notification.bookingId).toBe(bookingId);
    // A real, followable link — and a different one from the dead token, which
    // is the whole point.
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
    // The whole return value. No address, no token, no name, no booking — a
    // bearer of a leaked dead URL learns only that a delivery happened.
    expect(outcome).toBe("sent");
    expect(typeof outcome).toBe("string");
  });

  /**
   * A live mailed link may never have reached the diver: a rotation revokes
   * the link they hold and the send carrying its replacement can bounce.
   * So the rescue re-sends that
   * live link, to the address on file, rather than refusing with nothing sent.
   * A dead URL still buys only a mail to the owner.
   */
  it("re-sends the booking's live delivered link instead of refusing", async () => {
    const { db, shop, bookingId, token } = await bookingWithDeadLink();
    const live = await issueBookingCapability(db, {
      shopId: shop.id,
      bookingId,
      purpose: "readiness",
      delivered: true,
    });

    expect(await emailFreshReadinessLink(db, token)).toBe("sent");
    const notification = sent.mock.calls[0]?.[0] as Record<string, unknown>;
    expect(String(notification.readinessUrl)).toContain(live?.token ?? "missing");
  });

  /**
   * What bounds a dead URL now that a live link no longer refuses: one mail per
   * booking per cooldown, decided under the booking lock from the delivery
   * trail, so it holds even when the rate limiter fails open. A send that
   * failed does not count.
   */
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

  /**
   * Only the delivered link counts. The
   * browser's undelivered link is not in the diver's inbox, so a booking whose
   * mailed link died while that one lived on must still get a fresh mail.
   */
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

  /**
   * A cancelled booking is refused by `issueBookingCapability`, which owns that
   * rule — so a diver who cancelled cannot be mailed a working link to a seat
   * they no longer hold, and nobody holding their old URL can trigger one.
   */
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
    // Checked *before* issuing: a capability nothing can carry would still have
    // spent one of the booking's live slots.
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

  /**
   * The original stale token keeps resolving after a send, which is what lets a
   * diver whose *replacement* has since died ask again — and what makes the
   * live-link guard, rather than a one-shot flag, the thing that bounds it.
   */
  it("lets the same dead link rescue again once its replacement has died too", async () => {
    const { db, shop, bookingId, token } = await bookingWithDeadLink();
    expect(await emailFreshReadinessLink(db, token)).toBe("sent");
    const first = sent.mock.calls[0]?.[0] as Record<string, unknown>;

    await revokeBookingCapabilities(db, { shopId: shop.id, bookingId, purpose: "readiness" });
    const later = new Date(nowDate().getTime() + RESCUE_RESEND_COOLDOWN_MS + 1000);
    expect(await emailFreshReadinessLink(db, token, later)).toBe("sent");
    const second = sent.mock.calls[1]?.[0] as Record<string, unknown>;
    expect(second.readinessUrl).not.toBe(first.readinessUrl);
  });

  /**
   * **A called-off departure must refuse, not reassure.**
   *
   * `verifyBookingCapability` fails closed on a cancelled trip while
   * `issueBookingCapability` does not, so before this was checked here the
   * dead-link page's rescue answered `current_link_live` — rendered in *success*
   * tone, "you already have a link and it still works" — about a trip that no
   * longer runs, permanently, with no rescue ever possible. And once those
   * capabilities aged out it mailed a fresh link naming the cancelled
   * departure. Found by `security-reviewer`.
   */
  it("refuses once the trip is canceled, rather than pointing at a link that cannot work", async () => {
    const { db, shop, bookingId, token } = await bookingWithDeadLink();
    const [trip] = await upcomingTripsWithCounts(db, shop.id);
    if (!trip) throw new Error("expected a seeded trip");
    // The booking's own trip, cancelled the way a blow-out cancels it — the
    // bookings deliberately stay (`setTripStatus`).
    await setTripStatus(db, shop.id, trip.id, "cancelled");

    expect(await emailFreshReadinessLink(db, token)).toBe("unavailable");
    expect(sent).not.toHaveBeenCalled();
    // And it is the same answer whether or not a live capability exists, which
    // is the half that used to read as reassurance.
    await issueBookingCapability(db, { shopId: shop.id, bookingId, purpose: "readiness" });
    expect(await emailFreshReadinessLink(db, token)).toBe("unavailable");
    expect(sent).not.toHaveBeenCalled();
  });

  /**
   * **Every refusal has to be reachable without spending the diver's budget.**
   *
   * The action rate-limits *between* the plan and the send, so a refusal that
   * the plan can reach costs nothing. This pins the split rather than the
   * limiter: a plan that comes back `ok: false` is a refusal decided from reads
   * alone, with nothing issued and nothing sent.
   */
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

  /**
   * Purpose-scoped like its sibling: a `confirm` or `claim` token is not a key
   * to the readiness rescue, even though every capability lives in one table.
   */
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
