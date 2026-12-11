import { eq } from "drizzle-orm";
import { describe, expect, it, vi } from "vitest";
import { createBooking } from "@/db/bookings/bookings";
import type { AppDb, AppTransaction } from "@/db/client";
import { getBookingPayment, setBookingPaymentIfNotFinal } from "@/db/money/payments";
import { recordStripeChargeRefund } from "@/db/money/refunds";
import {
  checkoutBookingsOfEitherPurpose,
  checkoutsOfEitherPurpose,
  tripsWithDeleted,
} from "@/db/schema";
import { createTrip } from "@/db/trips/trips";
import { fileScopedShopContext } from "@/test/db";
import { walkEveryState } from "@/test/model-walk";
import {
  redirectedTo,
  SEEDED_CAPTAIN_EMAIL,
  SEEDED_OWNER_EMAIL,
  seededStaffPersonId,
  staffSession,
} from "@/test/staff-session";

const ctx = fileScopedShopContext();

vi.mock("next/navigation", () => ({
  redirect: vi.fn((to: string) => {
    throw new Error(`REDIRECT:${to}`);
  }),
  notFound: vi.fn(() => {
    throw new Error("NOT_FOUND");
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

const { getDb } = await import("@/db/client");
const { requireStaffSession } = await import("@/features/accounts/session");
const { markPaymentAction } = await import("./roster-payment-actions");

const PRICE_CENTS = 12_000;
const STATUSES_A_HAND_MAY_SET = ["unpaid", "deposit_paid", "paid", "waived", "refunded"];
const STATUSES_NOTHING_LEAVES = ["refunded", "waived"];
const STATUSES_HOLDING_MONEY = ["deposit_paid", "paid", "partly_refunded"];

type Actor = "owner" | "captain";

type Door =
  | {
      kind: "mark";
      actor: Actor;
      status: string;
      amount?: string;
      receiptCents?: number;
      refundAmount?: string;
    }
  | { kind: "online_charge"; status: "paid" | "deposit_paid"; cents: number }
  | { kind: "online_refund" };

const HAND_MARKS: readonly Omit<Extract<Door, { kind: "mark" }>, "actor">[] = [
  { kind: "mark", status: "unpaid" },
  { kind: "mark", status: "waived" },
  { kind: "mark", status: "deposit_paid", amount: "30.00", receiptCents: 3_000 },
  { kind: "mark", status: "paid", amount: "90.00", receiptCents: 9_000 },
  { kind: "mark", status: "paid" },
  { kind: "mark", status: "refunded" },
  { kind: "mark", status: "refunded", refundAmount: "10.00" },
];

const DOORS: readonly Door[] = [
  ...HAND_MARKS.map((mark) => ({ ...mark, actor: "owner" as const })),
  ...HAND_MARKS.map((mark) => ({ ...mark, actor: "captain" as const })),
  { kind: "online_charge", status: "paid", cents: PRICE_CENTS },
  { kind: "online_charge", status: "deposit_paid", cents: 3_000 },
  { kind: "online_refund" },
];

type Row = {
  status: string;
  amountCents: number | null;
  manualHeldCents: number;
  provider: string | null;
} | null;

type Ledger = { capturedCents: number; returnedCents: number };
type State = { row: Row; ledger: Ledger };

type World = {
  shopId: string;
  shopSlug: string;
  tripId: string;
  bookingId: string;
  people: Record<Actor, string>;
};

type Findings = { mostHeldCents: number };

const held = (row: Row): number =>
  row && STATUSES_HOLDING_MONEY.includes(row.status) ? (row.amountCents ?? 0) : 0;

function expectMoneyAddsUp(state: State, trail: string) {
  const { row, ledger } = state;
  expect(ledger.returnedCents, trail).toBeLessThanOrEqual(ledger.capturedCents);
  if (!row) return;
  expect(row.amountCents ?? 0, trail).toBeGreaterThanOrEqual(0);
  expect(row.manualHeldCents, trail).toBeGreaterThanOrEqual(0);
  if (row.amountCents !== null) {
    expect(row.manualHeldCents, trail).toBeLessThanOrEqual(row.amountCents);
  }
  expect(held(row), trail).toBeLessThanOrEqual(ledger.capturedCents - ledger.returnedCents);
}

const newMoneyAfterRefund = (from: Row, door: Door) =>
  door.kind === "mark" && from?.status === "refunded" && door.amount !== undefined;

function tableAllows(from: Row, to: string, door: Door): boolean {
  const by = door.kind === "mark" ? "hand" : "provider";
  if (STATUSES_NOTHING_LEAVES.includes(to) || !from) return true;
  if (newMoneyAfterRefund(from, door)) return to === "paid" || to === "deposit_paid";
  if (STATUSES_NOTHING_LEAVES.includes(from.status)) return false;
  return !(
    by === "provider" &&
    from.status === "partly_refunded" &&
    (from.provider === "stripe" || from.provider === "mixed")
  );
}

async function rowOf(db: AppDb, world: World) {
  const payment = await getBookingPayment(db, world.shopId, world.bookingId);
  if (!payment) return { id: null, row: null };
  return {
    id: payment.id,
    row: {
      status: payment.status,
      amountCents: payment.amountCents,
      manualHeldCents: payment.manualHeldCents,
      provider: payment.provider,
    },
  };
}

async function markByHand(
  inside: AppDb,
  world: World,
  door: Extract<Door, { kind: "mark" }>,
  entryId: string | null,
) {
  vi.mocked(getDb).mockResolvedValue(inside);
  vi.mocked(requireStaffSession).mockResolvedValue(
    staffSession({
      shopId: world.shopId,
      shopSlug: world.shopSlug,
      personId: world.people[door.actor],
      roles: [door.actor],
    }),
  );
  const form = new FormData();
  form.set("bookingId", world.bookingId);
  form.set("status", door.status);
  form.set("paymentEntryId", entryId ?? "");
  if (door.amount) {
    form.set("amount", door.amount);
    form.set("method", "cash");
  }
  if (door.refundAmount) form.set("refundAmount", door.refundAmount);
  return redirectedTo(() => markPaymentAction(world.tripId, form));
}

async function chargeOnline(
  inside: AppDb,
  world: World,
  door: Extract<Door, { kind: "online_charge" }>,
) {
  await inside.transaction((tx) =>
    setBookingPaymentIfNotFinal(tx as AppTransaction, {
      shopId: world.shopId,
      bookingId: world.bookingId,
      status: door.status,
      amountCents: door.cents,
      currency: "usd",
      provider: "stripe",
      providerRef: `cs_model_${door.status}`,
      operation: "checkout_settled",
    }),
  );
}

async function checkoutForThePaidCharge(db: AppDb, world: World) {
  const [checkout] = await db
    .insert(checkoutsOfEitherPurpose)
    .values({
      expiresAt: new Date("2099-01-01T00:00:00Z"),
      shopId: world.shopId,
      tripId: world.tripId,
      currency: "usd",
      amountPerDiverCents: PRICE_CENTS,
      totalCents: PRICE_CENTS,
      settledTotalCents: PRICE_CENTS,
      taxCents: 0,
      status: "completed",
      stripeAccountId: "acct_model",
      stripeSessionId: "cs_model_paid",
      stripePaymentIntentId: "pi_model_paid",
      completedAt: new Date("2031-07-01T12:00:00Z"),
    })
    .returning();
  if (!checkout) throw new Error("model checkout not created");
  await db.insert(checkoutBookingsOfEitherPurpose).values({
    shopId: world.shopId,
    checkoutId: checkout.id,
    bookingId: world.bookingId,
    tripCents: PRICE_CENTS,
  });
}

async function refundOnline(inside: AppDb) {
  await recordStripeChargeRefund(inside, {
    stripeAccountId: "acct_model",
    paymentIntentId: "pi_model_paid",
    chargeId: "ch_model_paid",
    amountRefundedCents: PRICE_CENTS,
    occurredAt: new Date("2031-07-02T12:00:00Z"),
  });
}

function ledgerAfter(before: State, after: Row, door: Door, accepted: boolean): Ledger {
  const { capturedCents, returnedCents } = before.ledger;
  if (!accepted) return before.ledger;
  if (door.kind === "online_refund") {
    return {
      capturedCents,
      returnedCents: returnedCents + Math.max(0, held(before.row) - held(after)),
    };
  }
  if (door.kind === "online_charge") {
    const gained = Math.max(0, held(after) - held(before.row));
    return { capturedCents: capturedCents + gained, returnedCents };
  }
  const returned =
    door.status === "refunded" && before.row?.provider !== "stripe"
      ? Math.max(0, (before.row?.manualHeldCents ?? 0) - (after?.manualHeldCents ?? 0))
      : 0;
  return {
    capturedCents: capturedCents + (door.receiptCents ?? 0),
    returnedCents: returnedCents + returned,
  };
}

function expectHandRules(
  before: State,
  after: Row,
  door: Extract<Door, { kind: "mark" }>,
  trail: string,
) {
  if (!after) return;
  const partialRefund = door.status === "refunded" && after.status === "partly_refunded";
  expect(STATUSES_A_HAND_MAY_SET.includes(after.status) || partialRefund, trail).toBe(true);
  if (door.actor === "captain") {
    expect(STATUSES_NOTHING_LEAVES, trail).not.toContain(after.status);
    expect(
      before.row?.status !== undefined &&
        STATUSES_NOTHING_LEAVES.includes(before.row.status) &&
        !newMoneyAfterRefund(before.row, door),
      trail,
    ).toBe(false);
    expect(after.manualHeldCents, trail).toBeGreaterThanOrEqual(before.row?.manualHeldCents ?? 0);
  }
}

async function walkPayments(doors: readonly Door[], maxDepth: number) {
  const { db, shop } = ctx;
  const trip = await createTrip(db, {
    shopId: shop.id,
    title: "Model payment departure",
    startsAt: new Date("2031-08-02T12:00:00Z"),
    endsAt: new Date("2031-08-02T16:00:00Z"),
    capacity: 4,
  });
  if (!trip) throw new Error("model departure not created");
  await db
    .update(tripsWithDeleted)
    .set({ priceCents: PRICE_CENTS })
    .where(eq(tripsWithDeleted.id, trip.id));
  const seated = await createBooking(db, {
    actor: "staff",
    shopId: shop.id,
    tripId: trip.id,
    fullName: "Model Payer",
    email: "model.payer@example.com",
  });
  if (!seated.ok) throw new Error("model seat not booked");
  const world: World = {
    shopId: shop.id,
    shopSlug: shop.slug,
    tripId: trip.id,
    bookingId: seated.bookingId,
    people: {
      owner: await seededStaffPersonId(db, shop.id, SEEDED_OWNER_EMAIL),
      captain: await seededStaffPersonId(db, shop.id, SEEDED_CAPTAIN_EMAIL),
    },
  };
  await checkoutForThePaidCharge(db, world);
  const findings: Findings = { mostHeldCents: 0 };
  const start: State = { row: null, ledger: { capturedCents: 0, returnedCents: 0 } };
  const walked = await walkEveryState<State, Door, string | null>({
    db,
    start,
    startReal: null,
    maxDepth,
    steps: () => doors,
    take: async (inside, { state, real: entryId }, door) => {
      if (door.kind === "mark") await markByHand(inside, world, door, entryId);
      else if (door.kind === "online_charge") await chargeOnline(inside, world, door);
      else await refundOnline(inside);
      const after = await rowOf(inside, world);
      const accepted = after.id !== entryId;
      const next: State = {
        row: after.row,
        ledger: ledgerAfter(state, after.row, door, accepted),
      };
      const trail = JSON.stringify({ state, door, after: after.row });
      expectMoneyAddsUp(next, trail);
      findings.mostHeldCents = Math.max(findings.mostHeldCents, held(after.row));
      if (accepted && after.row) {
        if (door.kind === "mark") expectHandRules(state, after.row, door, trail);
        if (door.kind === "online_refund") {
          expect(held(after.row), trail).toBeLessThan(held(state.row));
        } else {
          expect(tableAllows(state.row, after.row.status, door), trail).toBe(true);
        }
      }
      return { accepted, state: next, real: after.id };
    },
  });
  return {
    ...walked,
    mostHeldOnTheSeatCents: findings.mostHeldCents,
    seatPriceCents: PRICE_CENTS,
  };
}

describe("a seat's payment, checked in every state four moves deep", () => {
  it("never holds negative money, returns more than came in, or lets crew decide about money", async () => {
    const walked = await walkPayments(DOORS, 4);

    expect(walked).toMatchInlineSnapshot(`
      {
        "mostHeldOnTheSeatCents": 29000,
        "refused": 1338,
        "seatPriceCents": 12000,
        "states": 303,
        "steps": 2074,
      }
    `);
  }, 60_000);
});
