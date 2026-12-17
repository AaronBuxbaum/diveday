import { and, eq, isNotNull, isNull, not } from "drizzle-orm";
import { describe, expect, it, vi } from "vitest";
import { seatCheckedIn } from "@/db/boarding/arrival-provenance";
import type { AppDb } from "@/db/client";
import { getBookingPayment, setBookingPayment } from "@/db/money/payments";
import { activityEvents, bookings, tripRequirements, tripsWithDeleted } from "@/db/schema";
import { passesGate } from "@/features/accounts/person-gate";
import { shopClock } from "@/features/day/shop-clock";
import { noticeUrl, shopPath } from "@/lib/platform/staff-notices";
import { fileScopedShopContext } from "@/test/db";
import {
  redirectedTo,
  SEEDED_CAPTAIN_EMAIL,
  SEEDED_OWNER_EMAIL,
  seededStaffPersonId,
  staffSession,
} from "@/test/staff-session";
import {
  moneyForm,
  paymentForm,
  unpaidSeatAt120,
} from "@/test/substrate-fixtures/db/roster-payment-action.test-support";
import type { SeededContext } from "./actions.authz.test-support";

const ctx = fileScopedShopContext();

vi.mock("next/navigation", () => ({
  redirect: vi.fn((to: string) => {
    throw new Error(`REDIRECT:${to}`);
  }),
}));

vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));

vi.mock("@/db/client", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/db/client")>();
  return { ...actual, getDb: vi.fn() };
});

vi.mock("@/features/accounts/session", () => ({
  requireShopSurface: vi.fn(),
  requireStaffSession: vi.fn(),
}));

vi.mock("@/lib/platform/analytics", () => ({ trackEvent: vi.fn() }));

vi.mock("@/db/money/refunds", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/db/money/refunds")>();
  return { ...actual, refundBookingOnCancellation: vi.fn() };
});

const { getDb } = await import("@/db/client");

const { requireShopSurface, requireStaffSession } = await import("@/features/accounts/session");
const { markPaymentAction } = await import("./roster-payment-actions");

async function context() {
  const { db, shop } = ctx;
  vi.mocked(getDb).mockResolvedValue(db);
  activeSurface = { db, shop };
  return {
    db,
    shop,
    tripId: await seededTripId(db, shop.id),
    owner: await seededStaffPersonId(db, shop.id, SEEDED_OWNER_EMAIL),
    captain: await seededStaffPersonId(db, shop.id, SEEDED_CAPTAIN_EMAIL),
  };
}

let activeSurface: Pick<SeededContext, "db" | "shop"> | null = null;

function signIn(shop: { id: string; slug: string }, personId: string) {
  if (!activeSurface) throw new Error("test surface is not initialized");
  const surface = activeSurface;
  const session = staffSession({ shopId: shop.id, shopSlug: shop.slug, personId });
  vi.mocked(requireStaffSession).mockResolvedValue(session);
  vi.mocked(requireShopSurface).mockImplementation(async (_shopSlug, options) => {
    if (options?.allow && !(await passesGate(surface.db, shop.id, personId, options.allow))) {
      throw new Error(
        `REDIRECT:${noticeUrl(
          shopPath(shop.slug, ...(options.refusal.landing ?? [])),
          options.refusal.notice,
        )}`,
      );
    }
    const { db, shop: row } = surface;
    return { session, db, shop: row, clock: shopClock(row) };
  });
}

describe("money on the trip page", () => {
  /**
   * **The way *out* of a write-off is a write-off too.**
   *
   * The first gate asked only "is this staffer entering `waived`/`refunded`",
   * which left the reverse wide open: a shop blows out a departure, the owner
   * refunds the seats, the bookings survive on the roster, and a captain marks
   * one `paid` again. `setBookingPayment` trusts its caller, so it lands.
   *
   * Three consequences, none of them cosmetic: reported revenue rises on money
   * that was returned (`COLLECTED_PAYMENT_STATUSES`), the row stops pointing at
   * the real Stripe refund, and the seat re-enters
   * the owed-refund read (`src/db/platform/unfinished.ts`) — whose own docstring calls a `paid` row
   * on a cancelled trip "the obvious way to get this wrong".
   *
   * Found by `security-reviewer` after #714 shipped.
   */
  it("a refunded seat stays final for a captain too", async () => {
    const { db, shop, tripId, captain, owner } = await context();
    const [booking] = await db.select().from(bookings).where(eq(bookings.tripId, tripId)).limit(1);
    if (!booking) throw new Error("seeded trip has no bookings");

    // The owner writes the refund off, as they may.
    signIn(shop, owner);
    await redirectedTo(() => markPaymentAction(tripId, paymentForm(booking.id, "refunded")));

    signIn(shop, captain);
    const to = await redirectedTo(() => markPaymentAction(tripId, paymentForm(booking.id, "paid")));

    expect(to).toContain("notice=invalid");
    // And the row still says what the owner decided.
    const after = await getBookingPayment(db, shop.id, booking.id);
    expect(after?.status).toBe("refunded");
  });

  it("lets a captain re-submit a settled status without a confusing refusal", async () => {
    // The current status stays selectable in the control, so a captain looking
    // at a waived booking can submit `waived` unchanged. Refusing a tap that
    // changes nothing is the wrong answer to the right rule.
    const { db, shop, tripId, captain, owner } = await context();
    const [booking] = await db.select().from(bookings).where(eq(bookings.tripId, tripId)).limit(1);
    if (!booking) throw new Error("seeded trip has no bookings");

    signIn(shop, owner);
    await redirectedTo(() => markPaymentAction(tripId, paymentForm(booking.id, "waived")));

    signIn(shop, captain);
    const to = await redirectedTo(() =>
      markPaymentAction(tripId, paymentForm(booking.id, "waived")),
    );

    expect(to).not.toContain("not-authorized");
    expect((await getBookingPayment(db, shop.id, booking.id))?.status).toBe("waived");
  });

  it("lets a captain record counter cash but not write a seat off", async () => {
    const { db, shop, tripId, captain } = await context();
    signIn(shop, captain);
    const first = { fullName: "Rafael Okoye", email: "rafael.okoye@example.com" };
    const booking = { id: await unpaidSeatAt120(db, shop.id, tripId, first) };

    const form = (status: string) => {
      const data = new FormData();
      data.set("bookingId", booking.id);
      data.set("status", status);
      return data;
    };

    // Cash at the dock is front-desk work: the amount and how it was paid.
    const cash = form("paid");
    cash.set("amount", "120");
    cash.set("method", "cash");
    const paid = await redirectedTo(() => markPaymentAction(tripId, cash));
    expect(paid).not.toContain("notice=not-authorized");
    expect(await getBookingPayment(db, shop.id, booking.id)).toMatchObject({
      status: "paid",
      amountCents: 12_000,
      method: "cash",
      recordedByPersonId: captain,
    });

    // Crew cannot erase cash by relabeling it unpaid.
    expect(await redirectedTo(() => markPaymentAction(tripId, form("unpaid")))).toContain(
      "notice=not-authorized",
    );
    expect(await getBookingPayment(db, shop.id, booking.id)).toMatchObject({
      status: "paid",
      amountCents: 12_000,
    });
    // A Paid mark with no money on a fresh seat is a write-off.
    const freshBookingId = await unpaidSeatAt120(db, shop.id, tripId);
    const noMoney = await redirectedTo(() =>
      markPaymentAction(tripId, paymentForm(freshBookingId, "paid")),
    );
    expect(noMoney).toContain("notice=payment-amount");
    expect((await getBookingPayment(db, shop.id, freshBookingId))?.status ?? "unpaid").toBe(
      "unpaid",
    );

    // A free seat is not.
    const waived = await redirectedTo(() => markPaymentAction(tripId, form("waived")));
    expect(waived).toContain("notice=not-authorized");

    // And `refunded` — which reduces reported revenue without moving money.
    const refunded = await redirectedTo(() => markPaymentAction(tripId, form("refunded")));
    expect(refunded).toContain("notice=not-authorized");
    // A refused write-off leaves no line claiming one happened.
    expect(await activityLines(db, booking.id, "payment_waived")).toEqual([]);
    expect(await activityLines(db, booking.id, "payment_marked_refunded")).toEqual([]);
  });

  it("refuses an amount it cannot read, and money with no method, without writing", async () => {
    const { db, shop, tripId, captain } = await context();
    signIn(shop, captain);
    const [booking] = await db.select().from(bookings).where(eq(bookings.tripId, tripId)).limit(1);
    if (!booking) throw new Error("seeded trip has no bookings");
    const before = await getBookingPayment(db, shop.id, booking.id);

    const garbled = paymentForm(booking.id, "paid");
    garbled.set("amount", "a hundred");
    garbled.set("method", "cash");
    expect(await redirectedTo(() => markPaymentAction(tripId, garbled))).toContain(
      "notice=payment-amount",
    );
    const noMethod = paymentForm(booking.id, "paid");
    noMethod.set("amount", "120");
    noMethod.set("method", "bitcoin");
    expect(await redirectedTo(() => markPaymentAction(tripId, noMethod))).toContain(
      "notice=payment-method",
    );
    expect(await getBookingPayment(db, shop.id, booking.id)).toEqual(before);
  });

  it("lets an owner mark a seat paid with no money, as the write-off it is", async () => {
    const { db, shop, tripId, owner } = await context();
    signIn(shop, owner);
    const [booking] = await db.select().from(bookings).where(eq(bookings.tripId, tripId)).limit(1);
    if (!booking) throw new Error("seeded trip has no bookings");
    await redirectedTo(() => markPaymentAction(tripId, paymentForm(booking.id, "unpaid")));

    const to = await redirectedTo(() => markPaymentAction(tripId, paymentForm(booking.id, "paid")));
    expect(to).not.toContain("not-authorized");
    expect(await getBookingPayment(db, shop.id, booking.id)).toMatchObject({
      status: "paid",
      amountCents: null,
      method: null,
      recordedByPersonId: owner,
    });
  });

  /**
   * **A hand mark never touches a seat paid online** (security review of batch
   * 6 layer 2). `setBookingPayment` writes the whole row, so any hand mark on a
   * Stripe-paid seat nulled `provider`/`providerRef`, and the automatic refund
   * lost the payment it would have reversed. A plain POST is enough to try it.
   */
  it("refuses any hand mark on a seat paid online, for an owner too, and keeps its Stripe pointer", async () => {
    const { db, shop, tripId, owner, captain } = await context();
    const bookingId = await unpaidSeatAt120(db, shop.id, tripId);
    await setBookingPayment(db, {
      shopId: shop.id,
      bookingId,
      status: "paid",
      amountCents: 12_000,
      currency: "usd",
      provider: "stripe",
      providerRef: "pi_layer2_regression",
      operation: "checkout_settled",
    });
    const before = await getBookingPayment(db, shop.id, bookingId);

    for (const [who, form] of [
      [captain, moneyForm(bookingId, "paid", "120")],
      [captain, moneyForm(bookingId, "deposit_paid", "50")],
      [owner, moneyForm(bookingId, "paid", "120")],
      [owner, paymentForm(bookingId, "unpaid")],
      [owner, paymentForm(bookingId, "refunded")],
    ] as const) {
      signIn(shop, who);
      expect(await redirectedTo(() => markPaymentAction(tripId, form))).toContain(
        "notice=payment-online",
      );
    }
    expect(await getBookingPayment(db, shop.id, bookingId)).toEqual(before);
    expect(before).toMatchObject({ provider: "stripe", providerRef: "pi_layer2_regression" });
  });

  it("asks for the amount and the method apart", async () => {
    const { db, shop, tripId, captain } = await context();
    const bookingId = await unpaidSeatAt120(db, shop.id, tripId);
    signIn(shop, captain);
    expect(
      await redirectedTo(() => markPaymentAction(tripId, moneyForm(bookingId, "paid", "lots"))),
    ).toContain("notice=payment-amount");
    const noMethod = paymentForm(bookingId, "paid");
    noMethod.set("amount", "120");
    expect(await redirectedTo(() => markPaymentAction(tripId, noMethod))).toContain(
      "notice=payment-method",
    );
  });

  /**
   * **A cent is not a payment for a $120 seat** (security review of batch 6
   * layer 2). The write-off gate read `amountCents === 0`, so typing 0.01 marked
   * a seat Paid with nobody's say-so. Paid on less than the balance writes the
   * rest off; Deposit paid on part of it does not.
   */
  it("refuses crew a Paid mark short of the balance, and lets them record it as a deposit", async () => {
    const { db, shop, tripId, captain } = await context();
    const bookingId = await unpaidSeatAt120(db, shop.id, tripId);
    signIn(shop, captain);

    expect(
      await redirectedTo(() => markPaymentAction(tripId, moneyForm(bookingId, "paid", "0.01"))),
    ).toContain("notice=payment-short");
    expect((await getBookingPayment(db, shop.id, bookingId))?.status ?? "unpaid").toBe("unpaid");

    await redirectedTo(() =>
      markPaymentAction(tripId, moneyForm(bookingId, "deposit_paid", "0.01")),
    );
    expect(await getBookingPayment(db, shop.id, bookingId)).toMatchObject({
      status: "deposit_paid",
      amountCents: 1,
    });
    // The rest of the fare, in full, is crew work again.
    const balance = moneyForm(bookingId, "paid", "119.99");
    balance.set("paymentEntryId", (await getBookingPayment(db, shop.id, bookingId))?.id ?? "");
    await redirectedTo(() => markPaymentAction(tripId, balance));
    expect(await getBookingPayment(db, shop.id, bookingId)).toMatchObject({
      status: "paid",
      amountCents: 12_000,
    });
  });

  it("lets an owner mark Paid on part of the fare, and names the write-off", async () => {
    const { db, shop, tripId, owner } = await context();
    const bookingId = await unpaidSeatAt120(db, shop.id, tripId);
    signIn(shop, owner);
    const to = await redirectedTo(() =>
      markPaymentAction(tripId, moneyForm(bookingId, "paid", "100")),
    );
    expect(to).not.toContain("notice=payment-");
    expect(await getBookingPayment(db, shop.id, bookingId)).toMatchObject({
      status: "paid",
      amountCents: 10_000,
    });
    expect(await activityLines(db, bookingId, "payment_balance_written_off")).toEqual([
      expect.objectContaining({ actorPersonId: owner }),
    ]);
  });

  /**
   * **Comping the balance keeps the deposit** (dive-domain review of batch 6
   * layer 2). A blank Paid mark wrote `amount_cents: null`, so writing off the
   * rest of a seat erased the cash deposit the shop already held from Reports.
   */
  it("keeps a hand-taken deposit when an owner writes the balance off", async () => {
    const { db, shop, tripId, owner, captain } = await context();
    const bookingId = await unpaidSeatAt120(db, shop.id, tripId);
    signIn(shop, captain);
    await redirectedTo(() =>
      markPaymentAction(tripId, moneyForm(bookingId, "deposit_paid", "50", "card")),
    );

    signIn(shop, owner);
    const writeOff = paymentForm(bookingId, "paid");
    writeOff.set("paymentEntryId", (await getBookingPayment(db, shop.id, bookingId))?.id ?? "");
    await redirectedTo(() => markPaymentAction(tripId, writeOff));
    expect(await getBookingPayment(db, shop.id, bookingId)).toMatchObject({
      status: "paid",
      amountCents: 5_000,
      method: "card",
    });
    expect(await activityLines(db, bookingId, "payment_balance_written_off")).toEqual([
      expect.objectContaining({ actorPersonId: owner }),
    ]);
  });

  it("names the owner who wrote a seat off in the activity log", async () => {
    const { db, shop, tripId, owner } = await context();
    const [booking] = await db.select().from(bookings).where(eq(bookings.tripId, tripId)).limit(1);
    if (!booking) throw new Error("seeded trip has no bookings");
    signIn(shop, owner);

    await redirectedTo(() => markPaymentAction(tripId, paymentForm(booking.id, "waived")));
    await redirectedTo(() => markPaymentAction(tripId, paymentForm(booking.id, "refunded")));
    // Counter cash is not a decision about money, and writes no line.
    await redirectedTo(() => markPaymentAction(tripId, paymentForm(booking.id, "paid")));

    expect(await activityLines(db, booking.id, "payment_waived")).toEqual([
      expect.objectContaining({ actorPersonId: owner }),
    ]);
    expect(await activityLines(db, booking.id, "payment_marked_refunded")).toEqual([
      expect.objectContaining({ actorPersonId: owner }),
    ]);
  });
});

async function seededTripId(db: AppDb, shopId: string): Promise<string> {
  const [trip] = await db
    .select({ id: tripsWithDeleted.id })
    .from(tripsWithDeleted)
    .innerJoin(tripRequirements, eq(tripRequirements.tripId, tripsWithDeleted.id))
    .innerJoin(
      bookings,
      and(eq(bookings.tripId, tripsWithDeleted.id), eq(bookings.status, "booked")),
    )
    .where(
      and(
        eq(tripsWithDeleted.shopId, shopId),
        not(seatCheckedIn),
        isNull(tripsWithDeleted.courseId),
        isNotNull(tripRequirements.minimumCertificationLevel),
        eq(tripRequirements.requiresWaiver, true),
      ),
    )
    .orderBy(tripsWithDeleted.startsAt)
    .limit(1);
  if (!trip) throw new Error("seeded shop has no gated non-course trip");
  return trip.id;
}

async function activityLines(db: AppDb, bookingId: string, code: string) {
  return db
    .select()
    .from(activityEvents)
    .where(and(eq(activityEvents.bookingId, bookingId), eq(activityEvents.code, code)));
}
