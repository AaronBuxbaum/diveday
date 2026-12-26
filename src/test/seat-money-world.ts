import { and, eq, inArray, sum } from "drizzle-orm";
import { vi } from "vitest";
import {
  cancelBooking,
  createBooking,
  createBookingParty,
  restoreBooking,
} from "@/db/bookings/bookings";
import type { AppDb } from "@/db/client";
import { markCheckoutPaidBySessionId } from "@/db/money/checkouts";
import {
  countDivesSpentOnBooking,
  createDivePackage,
  grantPackageEntitlements,
} from "@/db/money/dive-packages";
import {
  applyInvoicePaid,
  createOrder,
  recordOrderPaymentIntent,
  recordPaymentOnOpenOrder,
  refundOrder,
} from "@/db/money/orders";
import { fakeInvoicing, invoiceIdOf } from "@/db/money/orders.test-support";
import {
  REFUND_FAILURE_ATTRIBUTION,
  SETTLEMENT_AFTER_FINAL_STATE,
  SETTLEMENT_ON_CANCELLED_SEAT,
  SETTLEMENT_SOURCE_MISMATCH,
} from "@/db/money/payment-operations";
import { getBookingPayment } from "@/db/money/payments";
import { recordStripeChargeRefund } from "@/db/money/refunds";
import { setShopStripeAccountStatus, upsertShopStripeAccount } from "@/db/money/stripe-accounts";
import {
  bookingPaymentEvents,
  bookings,
  collectionEntries,
  orders,
  paymentOperationIntents,
} from "@/db/schema";
import { createTrip } from "@/db/trips/trips";
import {
  markOwedCancellationReturned,
  refundCancelledSeat,
} from "@/features/money/owed-cancellation-refunds";
import { recordStripeRefundFailure } from "@/features/money/refund-failures";
import {
  attributeUnattributedRefund,
  listUnattributedRefunds,
} from "@/features/money/unattributed-refunds";
import { minorToMajorText } from "@/lib/money/money";
import { heldBySeatSource } from "@/lib/money/seat-source";
import { recordFrom } from "@/lib/platform/typed-record";
import { nowDate } from "@/lib/time/clock";
import { advanceClock } from "@/test/clock";
import type { TestShop } from "@/test/db";
import { fakeCheckout } from "@/test/fakes";
import { signInAsPerson } from "@/test/harness";
import { openSeatCheckout } from "@/test/seat-checkout";
import { redirectedTo, SEEDED_OWNER_EMAIL, seededStaffPersonId } from "@/test/staff-session";

export const FARE_CENTS = 10_000;
export const DEPOSIT_CENTS = 3_000;
export const REST_CENTS = FARE_CENTS - DEPOSIT_CENTS;
export const GEAR_CENTS = 2_500;

const ACCOUNT = "acct_seat_money";
const INVOICE = "in_seat_money";
const GEAR_INTENT = "pi_seat_money_gear";
const DEPARTS = new Date("2031-08-02T12:00:00Z");
const INSIDE_WINDOW = new Date("2031-07-01T12:00:00Z");
const PACKAGE_DIVES = 10;

export const SEATS = ["ana", "ben"] as const;
export type SeatName = (typeof SEATS)[number];

export const CHARGES = ["deposit", "balance", "invoice"] as const;
export type ChargeName = (typeof CHARGES)[number];

export type PackageUse = "covers the seat" | "bought after booking";

export type CardAnswer = { refundId: string } | "refused";
export type AskCard = (charge: ChargeName, cents: number) => CardAnswer;

export type SeatBooks = {
  seat: "held" | "cancelled";
  status: string | null;
  heldCents: number;
  byHandCents: number;
  provider: string | null;
  alsoByHand: boolean;
  pointsAt: ChargeName | "refund" | null;
  everPaid: boolean;
  divesSpent: number;
  mostHeldCents: number;
};

export type MoneyBooks = {
  seats: Partial<Record<SeatName, SeatBooks>>;
  waitingForDesk: Partial<Record<ChargeName, number>>;
  parkedRefundCents: number;
  returnedWithNoSeatCents: number;
  ledger: Record<ChargeName | "hand", number>;
};

export type MoneyWorld = Awaited<ReturnType<typeof openMoneyWorld>>;

const diver = (name: SeatName) => ({
  fullName: `${name} money`,
  email: `${name}.money@example.com`,
});

const intentOf = (name: ChargeName) => `pi_seat_money_${name}`;
const sessionOf = (name: ChargeName) => (name === "invoice" ? INVOICE : `cs_seat_money_${name}`);
const chargeNamed = (ref: string | null) => CHARGES.find((name) => sessionOf(name) === ref) ?? null;

const HOLDS_MONEY = ["paid", "deposit_paid", "partly_refunded"];
const WAITING_REASONS = [
  SETTLEMENT_AFTER_FINAL_STATE,
  SETTLEMENT_ON_CANCELLED_SEAT,
  SETTLEMENT_SOURCE_MISMATCH,
];

const paidOutsideStripe = fakeInvoicing({
  createInvoice: async (request) => ({
    status: "created",
    stripeCustomerId: "cus_seat_money",
    stripeInvoiceId: INVOICE,
    stripeStatus: "open",
    hostedInvoiceUrl: null,
    invoicePdfUrl: null,
    totalCents: request.lineItems.reduce((s, line) => s + line.quantity * line.unitAmountCents, 0),
    taxCents: 0,
  }),
});

export async function openMoneyWorld(
  { db, shop }: { db: AppDb; shop: TestShop },
  options: { seats: readonly SeatName[]; package?: PackageUse },
) {
  const shopId = shop.id;
  await upsertShopStripeAccount(db, shopId, ACCOUNT);
  await setShopStripeAccountStatus(db, ACCOUNT, {
    chargesEnabled: true,
    payoutsEnabled: true,
    detailsSubmitted: true,
  });
  const owner = await seededStaffPersonId(db, shopId, SEEDED_OWNER_EMAIL);
  const trip = await createTrip(db, {
    shopId,
    title: "Seat money departure",
    startsAt: DEPARTS,
    endsAt: new Date(DEPARTS.getTime() + 4 * 3_600_000),
    capacity: 6,
    priceCents: FARE_CENTS,
    depositCents: DEPOSIT_CENTS,
    cancellationWindowHours: 48,
  });
  if (!trip) throw new Error("departure not created");
  const tripId = trip.id;
  const party = await createBookingParty(
    db,
    options.seats.map((name) => ({
      actor: "staff" as const,
      shopId,
      tripId,
      ...diver(name),
    })),
  );
  if (!party.ok) throw new Error(party.reason);
  const seatIds = recordFrom(
    SEATS,
    (name) => party.bookings[options.seats.indexOf(name)]?.bookingId ?? "",
  );
  const [payer] = await db.select().from(bookings).where(eq(bookings.id, seatIds.ana));
  if (!payer) throw new Error("seat missing");
  const invoiced = await createOrder(
    db,
    {
      shopId,
      personId: payer.personId,
      createdByPersonId: owner,
      bookingId: seatIds.ana,
      lineItems: [
        { kind: "trip_fee", description: "Rest", quantity: 1, unitAmountCents: REST_CENTS },
      ],
    },
    paidOutsideStripe,
  );
  if (!invoiced.ok) throw new Error(invoiced.reason);
  const openCheckout = async (name: ChargeName, seats: readonly SeatName[], cents: number) => {
    const checkout = await openSeatCheckout(db, {
      shopId,
      tripId,
      bookingIds: seats.map((seat) => seatIds[seat]),
      cents,
      isDeposit: name === "deposit",
      accountId: ACCOUNT,
      sessionId: sessionOf(name),
      paymentIntentId: intentOf(name),
    });
    return checkout.id;
  };
  const chargeIds: Record<ChargeName, string> = {
    deposit: await openCheckout("deposit", options.seats, DEPOSIT_CENTS),
    balance: await openCheckout("balance", ["ana"], REST_CENTS),
    invoice: invoiced.order.id,
  };
  if (options.package) await givePackage(db, shopId, payer.personId, owner);
  if (options.package === "covers the seat") {
    await cancelBooking(db, shopId, seatIds.ana);
    await restoreBooking(db, shopId, seatIds.ana);
  }
  const { getDb } = await import("@/db/client");
  const { markPaymentAction } = await import(
    "@/app/shop/[shopSlug]/trips/[id]/roster-payment-actions"
  );
  const world = { shopId, tripId, seatNames: options.seats, seatIds, chargeIds };

  async function markByHand(on: AppDb, seat: SeatName, fields: Record<string, string>) {
    advanceClock();
    const newest = await newestEntry(on, shopId, seatIds[seat]);
    vi.mocked(getDb).mockResolvedValue(on);
    await signInAsPerson(owner, {
      db: on,
      claims: { roles: ["owner"], shop: { id: shopId, slug: shop.slug } },
    });
    const form = new FormData();
    form.set("bookingId", seatIds[seat]);
    form.set("paymentEntryId", newest?.id ?? "");
    for (const [name, value] of Object.entries(fields)) form.set(name, value);
    await redirectedTo(() => markPaymentAction(tripId, form));
    return (await newestEntry(on, shopId, seatIds[seat]))?.id !== newest?.id;
  }

  const chargeRefunded = async (on: AppDb, name: ChargeName, refundedSoFarCents: number) => {
    advanceClock();
    await recordStripeChargeRefund(on, {
      stripeAccountId: ACCOUNT,
      paymentIntentId: intentOf(name),
      chargeId: `ch_seat_money_${name}`,
      amountRefundedCents: refundedSoFarCents,
      occurredAt: nowDate(),
    });
  };

  return {
    ...world,
    payOnline: async (on: AppDb, name: ChargeName, cents: number) => {
      advanceClock();
      if (name !== "invoice") {
        await markCheckoutPaidBySessionId(on, {
          stripeSessionId: sessionOf(name),
          expectedAccountId: ACCOUNT,
          settledTotalCents: cents,
          settledTaxCents: 0,
        });
        return;
      }
      await applyInvoicePaid(on, {
        stripeInvoiceId: INVOICE,
        amountPaidCents: cents,
        expectedAccountId: ACCOUNT,
      });
      await recordOrderPaymentIntent(on, {
        stripeInvoiceId: INVOICE,
        paymentIntentId: intentOf(name),
      });
    },
    payInvoiceAtDesk: async (on: AppDb) => {
      advanceClock();
      const paid = await recordPaymentOnOpenOrder(
        on,
        { shopId, orderId: chargeIds.invoice, actorPersonId: owner, collection: "cash" },
        paidOutsideStripe,
      );
      if (!paid.ok) throw new Error(`invoice not taken at the desk: ${paid.reason}`);
    },
    takeCash: (on: AppDb, seat: SeatName, status: "paid" | "deposit_paid", cents: number) =>
      markByHand(on, seat, { status, amount: minorToMajorText(cents, "usd"), method: "cash" }),
    markWithNoMoney: (
      on: AppDb,
      seat: SeatName,
      status: "paid" | "deposit_paid" | "waived" | "unpaid",
    ) => markByHand(on, seat, { status, amount: "" }),
    handBack: (on: AppDb, seat: SeatName, cents: number) =>
      markByHand(on, seat, { status: "refunded", refundAmount: minorToMajorText(cents, "usd") }),
    chargeRefunded,
    payForGear: async (on: AppDb) => {
      const made = await createOrder(
        on,
        {
          shopId,
          personId: payer.personId,
          createdByPersonId: owner,
          bookingId: seatIds.ana,
          lineItems: [
            { kind: "rental", description: "Gear", quantity: 1, unitAmountCents: GEAR_CENTS },
          ],
        },
        fakeInvoicing(),
      );
      if (!made.ok) throw new Error(made.reason);
      const stripeInvoiceId = invoiceIdOf(made.order);
      advanceClock();
      await applyInvoicePaid(on, { stripeInvoiceId, amountPaidCents: GEAR_CENTS });
      await recordOrderPaymentIntent(on, { stripeInvoiceId, paymentIntentId: GEAR_INTENT });
    },
    refundGearInDiveDay: async (on: AppDb) => {
      advanceClock();
      const [order] = await on
        .select({ id: orders.id })
        .from(orders)
        .where(and(eq(orders.shopId, shopId), eq(orders.stripePaymentIntentId, GEAR_INTENT)));
      if (!order) throw new Error("no gear invoice to refund");
      const refunded = await refundOrder(on, shopId, order.id, fakeInvoicing());
      if (refunded.status !== "refunded") throw new Error(`gear not refunded: ${refunded.status}`);
    },
    refundGear: async (on: AppDb, refundedSoFarCents = GEAR_CENTS) => {
      advanceClock();
      await recordStripeChargeRefund(on, {
        stripeAccountId: ACCOUNT,
        paymentIntentId: GEAR_INTENT,
        chargeId: "ch_seat_money_gear",
        amountRefundedCents: refundedSoFarCents,
        occurredAt: nowDate(),
      });
    },
    gearRefundFailed: async (on: AppDb) => {
      advanceClock();
      await recordStripeRefundFailure(on, {
        stripeAccountId: ACCOUNT,
        paymentIntentId: GEAR_INTENT,
        refund: {
          id: "re_gear",
          amountCents: GEAR_CENTS,
          currency: "usd",
          status: "failed",
          failureReason: "expired_or_canceled_card",
        },
        occurredAt: nowDate(),
      });
    },
    refundFailed: async (on: AppDb, name: ChargeName, refund: { id: string; cents: number }) => {
      advanceClock();
      await recordStripeRefundFailure(on, {
        stripeAccountId: ACCOUNT,
        paymentIntentId: intentOf(name),
        refund: {
          id: refund.id,
          amountCents: refund.cents,
          currency: "usd",
          status: "failed",
          failureReason: "expired_or_canceled_card",
        },
        occurredAt: nowDate(),
      });
    },
    cancel: async (on: AppDb, seat: SeatName, askCard: AskCard) => {
      advanceClock();
      const bookingId = seatIds[seat];
      const cancelled = await cancelBooking(on, shopId, bookingId, { now: INSIDE_WINDOW });
      if (!cancelled.ok) throw new Error(`cancel refused: ${cancelled.reason}`);
      await refundCancelledSeat(
        on,
        { shopId, bookingId, by: "shop", now: INSIDE_WINDOW },
        fakeCheckout({
          refundCheckoutSession: async (_account, sessionId, _key, cents) => {
            const name = chargeNamed(sessionId);
            const answer = name && cents ? askCard(name, cents) : "refused";
            return answer === "refused"
              ? { status: "failed" }
              : { status: "refunded", refundId: answer.refundId };
          },
        }),
      );
    },
    restore: async (on: AppDb, seat: SeatName) => {
      advanceClock();
      const outcome = await restoreBooking(on, shopId, seatIds[seat]);
      if (outcome !== "restored") throw new Error(`seat not put back: ${outcome}`);
    },
    rebook: async (on: AppDb, seat: SeatName) => {
      advanceClock();
      const again = await createBooking(on, { actor: "staff", shopId, tripId, ...diver(seat) });
      if (!again.ok || again.bookingId !== seatIds[seat]) throw new Error("seat not booked again");
    },
    returnAfterCancel: async (on: AppDb, seat: SeatName) => {
      advanceClock();
      return markOwedCancellationReturned(on, {
        shopId,
        bookingId: seatIds[seat],
        personId: owner,
        note: "Handed back",
      });
    },
    matchRefund: async (on: AppDb, seat: SeatName) => {
      advanceClock();
      const [refund] = await listUnattributedRefunds(on, shopId);
      if (!refund) return "nothing_parked" as const;
      const hold = refund.cancelledSeats[0];
      const target = refund.seats.some((held) => held.bookingId === seatIds[seat])
        ? { bookingId: seatIds[seat] }
        : hold && { holdId: hold.holdId };
      if (!target) return "nothing_held" as const;
      const outcome = await attributeUnattributedRefund(on, {
        shopId,
        intentId: refund.intentId,
        actorPersonId: owner,
        target,
      });
      return outcome.status;
    },
    matchToFailedRefund: async (on: AppDb) => {
      advanceClock();
      const [refund] = await listUnattributedRefunds(on, shopId);
      if (!refund) return "nothing_parked" as const;
      const outcome = await attributeUnattributedRefund(on, {
        shopId,
        intentId: refund.intentId,
        actorPersonId: owner,
        target: "failed_refund",
      });
      return outcome.status;
    },
    books: (on: AppDb) => readBooks(on, world),
    sources: (on: AppDb) => readSources(on, world),
  };
}

async function givePackage(db: AppDb, shopId: string, personId: string, staffId: string) {
  const pkg = await createDivePackage(db, {
    shopId,
    name: "Ten dives",
    diveCount: PACKAGE_DIVES,
    priceCents: 90_000,
    scope: "all",
    validUntil: null,
  });
  const [order] = await db
    .insert(orders)
    .values({
      shopId,
      personId,
      createdByPersonId: staffId,
      description: "Ten dives",
      status: "paid",
      paidAt: nowDate(),
      totalCents: 90_000,
      amountPaidCents: 90_000,
      currency: "usd",
      stripeAccountId: ACCOUNT,
      stripeCustomerId: "cus_ten_dives",
      stripeInvoiceId: "in_ten_dives",
    })
    .returning();
  if (!pkg || !order) throw new Error("package not sold");
  await grantPackageEntitlements(db, {
    shopId,
    packageId: pkg.id,
    personId,
    orderId: order.id,
    diveCount: PACKAGE_DIVES,
    validUntil: null,
  });
}

async function newestEntry(on: AppDb, shopId: string, bookingId: string) {
  return (await trailOf(on, shopId, bookingId)).at(-1);
}

async function trailOf(on: AppDb, shopId: string, bookingId: string) {
  return on
    .select()
    .from(bookingPaymentEvents)
    .where(
      and(eq(bookingPaymentEvents.shopId, shopId), eq(bookingPaymentEvents.bookingId, bookingId)),
    )
    .orderBy(bookingPaymentEvents.seq);
}

type WorldRows = {
  shopId: string;
  seatNames: readonly SeatName[];
  seatIds: Record<SeatName, string>;
  chargeIds: Record<ChargeName, string>;
};

async function readSeat(on: AppDb, world: WorldRows, name: SeatName): Promise<SeatBooks> {
  const bookingId = world.seatIds[name];
  const [seat] = await on
    .select({ status: bookings.status })
    .from(bookings)
    .where(eq(bookings.id, bookingId));
  const trail = await trailOf(on, world.shopId, bookingId);
  const heldBy = (entry: (typeof trail)[number] | undefined) =>
    entry && HOLDS_MONEY.includes(entry.status) ? (entry.amountCents ?? 0) : 0;
  const now = trail.at(-1);
  return {
    seat: seat?.status === "cancelled" ? "cancelled" : "held",
    status: now?.status ?? null,
    heldCents: heldBy(now),
    byHandCents: heldBySeatSource(trail.toReversed()).get("hand") ?? 0,
    provider: now?.provider ?? null,
    alsoByHand: (await getBookingPayment(on, world.shopId, bookingId))?.alsoByHand === true,
    pointsAt: chargeNamed(now?.providerRef ?? null) ?? (now?.providerRef ? "refund" : null),
    everPaid: trail.some((entry) => entry.status === "paid"),
    divesSpent: await countDivesSpentOnBooking(on, world.shopId, bookingId),
    mostHeldCents: Math.max(0, ...trail.map(heldBy)),
  };
}

export type SeatSources = Record<ChargeName | "hand" | "all", number>;

async function readSources(on: AppDb, world: WorldRows) {
  const sources: Partial<Record<SeatName, SeatSources>> = {};
  for (const name of world.seatNames) {
    const trail = await trailOf(on, world.shopId, world.seatIds[name]);
    const held = heldBySeatSource(trail.reverse());
    const from = (source: string) => held.get(source) ?? 0;
    sources[name] = {
      deposit: from(world.chargeIds.deposit),
      balance: from(world.chargeIds.balance),
      invoice: from(world.chargeIds.invoice),
      hand: from("hand"),
      all: [...held.values()].reduce((sum, cents) => sum + cents, 0),
    };
  }
  return sources;
}

async function readBooks(on: AppDb, world: WorldRows): Promise<MoneyBooks> {
  const seats: MoneyBooks["seats"] = {};
  for (const name of world.seatNames) seats[name] = await readSeat(on, world, name);
  const intents = await on
    .select()
    .from(paymentOperationIntents)
    .where(
      and(
        eq(paymentOperationIntents.shopId, world.shopId),
        eq(paymentOperationIntents.status, "started"),
      ),
    );
  const waitingForDesk: MoneyBooks["waitingForDesk"] = {};
  let parkedRefundCents = 0;
  let returnedWithNoSeatCents = 0;
  for (const { errorMessage, checkoutId, orderId, amountCents } of intents) {
    const name = CHARGES.find((charge) => world.chargeIds[charge] === (checkoutId ?? orderId));
    if (!name || !errorMessage || !amountCents) continue;
    if (WAITING_REASONS.includes(errorMessage))
      waitingForDesk[name] = (waitingForDesk[name] ?? 0) + amountCents;
    else if (errorMessage === REFUND_FAILURE_ATTRIBUTION) returnedWithNoSeatCents += amountCents;
    else if (errorMessage.startsWith("unattributed_refund:")) parkedRefundCents += amountCents;
  }
  const totals = await on
    .select({ sourceId: collectionEntries.sourceId, cents: sum(collectionEntries.amountCents) })
    .from(collectionEntries)
    .where(
      inArray(collectionEntries.sourceId, [
        ...Object.values(world.chargeIds),
        ...world.seatNames.map((name) => world.seatIds[name]),
      ]),
    )
    .groupBy(collectionEntries.sourceId);
  const collected = (id: string) =>
    Number(totals.find((total) => total.sourceId === id)?.cents ?? 0);
  return {
    seats,
    waitingForDesk,
    parkedRefundCents,
    returnedWithNoSeatCents,
    ledger: {
      deposit: collected(world.chargeIds.deposit),
      balance: collected(world.chargeIds.balance),
      invoice: collected(world.chargeIds.invoice),
      hand: world.seatNames.reduce((total, name) => total + collected(world.seatIds[name]), 0),
    },
  };
}
