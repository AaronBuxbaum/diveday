import { and, asc, desc, eq, getViewSelectedFields, inArray, or } from "drizzle-orm";
import { lockSeatRows } from "@/db/bookings/seat-locks";
import type { AppTransaction, DbExecutor } from "@/db/client";
import { boundLockWaits } from "@/db/platform/lock-bounds";
import type {
  BookingPayment,
  ManualPaymentMethod,
  PaymentEventOperation,
  PaymentStatus,
} from "@/db/schema";
import {
  bookingPaymentEvents,
  bookingPayments,
  bookings,
  checkoutBookingsOfEitherPurpose,
  includingDeleted,
  paymentOperationIntents,
  tripsWithDeleted,
} from "@/db/schema";
import { groupSeatSettled } from "@/lib/bookings/group-holds";
import type { ShopCurrency } from "@/lib/money/money";
import { isCapturedPaymentStatus } from "@/lib/money/payment-source";
import {
  isFinalPaymentStatus,
  paymentTransitionRefusal,
  receiptRefusedOnCancelledSeat,
} from "@/lib/money/payment-transition";
import {
  lineWithoutReceipt,
  type ReceiptSource,
  receiptColumns,
  type SeatSourceChange,
  type SeatSourceLine,
} from "@/lib/money/seat-source";
import { log } from "@/lib/platform/log";
import { firstRow, mustExist } from "@/lib/platform/must-exist";
import { nowDate } from "@/lib/time/clock";
import { recordCollectionBalance } from "./collection-ledger";
import {
  everWaitedForTheDesk,
  SETTLEMENT_AFTER_FINAL_STATE,
  SETTLEMENT_ON_CANCELLED_SEAT,
  SETTLEMENT_SOURCE_MISMATCH,
  stopsHandMarks,
} from "./payment-operations";
import { sourcesThatPaidSeat } from "./seat-checkouts";
import { paidOnlyExtras, seatFareCovered } from "./seat-fare";
import { seatSourceLine } from "./seat-sources";

/**
 * Serializes every write to one booking's payment entries through a lock on
 * the always-existing `bookings` row: there is no current-state row to lock
 * (`booking_payments` is a view), and an append takes no lock that would stop
 * a concurrent append from reading the same "current" entry. Without this, a staff "waived" write (via `setSeatSource`,
 * which trusts the caller and previously took no lock at all) could race a
 * webhook's first payment cascade (via `setBookingPaymentIfNotFinal`) and
 * regress the booking back to "paid" — the exact regression CR-004 exists to
 * prevent, missed because the original fix only locked a row that's usually
 * absent on the write that matters (security review finding). `fn` runs with
 * the lock held for its full duration, inside the same transaction that took
 * it, so the lock and the write it guards always commit or roll back together.
 */
async function withBookingPaymentLock<T>(
  db: DbExecutor,
  shopId: string,
  bookingId: string,
  fn: (
    tx: AppTransaction,
    booking: Pick<typeof bookings.$inferSelect, "status" | "seatReopenedAt">,
  ) => Promise<T | null>,
): Promise<T | null> {
  return db.transaction(async (tx) => {
    await boundLockWaits(tx);
    const [booking] = await lockSeatRows(
      tx
        .select({
          id: bookings.id,
          status: bookings.status,
          seatReopenedAt: bookings.seatReopenedAt,
        })
        .from(bookings)
        .where(and(eq(bookings.id, bookingId), eq(bookings.shopId, shopId))),
    );
    if (!booking) return null;
    return fn(tx, booking);
  });
}

export type SetPaymentInput = {
  shopId: string;
  bookingId: string;
  status: PaymentStatus;
  amountCents?: number | null;
  /** Only the manually received portion on a mixed Stripe/external payment. */
  manualHeldCents?: number;
  /**
   * Required, not defaulted. The old `?? "usd"` meant the counter-cash path —
   * which passes no currency — wrote `usd` onto a Mexican shop's settled row,
   * and that row is what the diver's own confirmation panel reads back. A
   * settled amount is evidence, so the currency has to be stated by whoever
   * knows it rather than guessed here (ADR 20260731-shop-currency).
   */
  currency: ShopCurrency;
  provider?: string | null;
  providerRef?: string | null;
  note?: string | null;
  /** How a manual mark's money changed hands; null on every provider write. */
  method?: ManualPaymentMethod | null;
  /** The staffer making a manual mark; null on every provider write. */
  recordedByPersonId?: string | null;
  /**
   * What is causing this transition, for the append-only
   * `booking_payment_events` trail (DATA-M3, ADR
   * 20260803-booking-payment-events). Optional, defaulting to `manual_mark`,
   * because that is what an unannotated write *is*: a staff member setting the
   * status by hand from the roster or the diver record, which is the only
   * caller that does not already know a more specific code. Every machine
   * writer — the checkout cascade, the invoice cascades, the automated
   * cancellation refund — states its own.
   */
  operation?: PaymentEventOperation;
  /** Staff form version, checked under the source lock; null means no entry yet. */
  expectedPaymentEntryId?: string | null;
};

export type SeatSourceInput = SetPaymentInput & { source: SeatSourceChange };

export type SeatReceiptInput = SetPaymentInput & {
  amountCents: number;
  receiptSource: ReceiptSource;
};

/**
 * Whether a write differs from the booking's current state in any way worth an
 * entry. Deliberately compares the whole material payload rather than just
 * `status`: a deposit topped up to a full fare, a refund re-pointed at a
 * different Stripe object, a staff note added, or the same mark made by a
 * different staffer are all real transitions even when the status word is
 * unchanged.
 *
 * A replayed Stripe webhook re-running the self-healing cascade in
 * `markCheckoutPaidBySessionId` changes none of these, so it appends nothing
 * and the booking's `updatedAt` keeps the time of the real transition
 * (ADR 20260803-booking-payment-events).
 */
function paymentStateChanged(
  previous: BookingPayment | null,
  next: Pick<
    BookingPayment,
    | "status"
    | "amountCents"
    | "manualHeldCents"
    | "currency"
    | "provider"
    | "providerRef"
    | "note"
    | "method"
    | "recordedByPersonId"
  >,
): boolean {
  if (!previous) return true;
  return (
    previous.status !== next.status ||
    previous.amountCents !== next.amountCents ||
    previous.manualHeldCents !== next.manualHeldCents ||
    previous.currency !== next.currency ||
    previous.provider !== next.provider ||
    previous.providerRef !== next.providerRef ||
    previous.note !== next.note ||
    previous.method !== next.method ||
    previous.recordedByPersonId !== next.recordedByPersonId
  );
}

/** The booking's current state: the newest entry, read through the fold. */
async function currentPayment(
  db: DbExecutor,
  shopId: string,
  bookingId: string,
): Promise<BookingPayment | null> {
  const [payment] = await db
    .select()
    .from(bookingPayments)
    .where(and(eq(bookingPayments.shopId, shopId), eq(bookingPayments.bookingId, bookingId)))
    .limit(1);
  return payment ?? null;
}

/**
 * Record a booking's payment state by appending one entry to
 * `booking_payment_events`; the `booking_payments` view folds the newest entry
 * into the current state. Tenant-safe: the booking must belong
 * to the shop, so this is callable outside a route. Accepts a `DbExecutor`
 * (not just `AppDb`) so a caller already inside a transaction can pass its
 * `tx` through and get one atomic commit.
 *
 * Every call states the whole state, not a patch: `note`, `amountCents` and
 * the rest are what this call passes, so a later write that omits a note
 * clears it.
 *
 * **This is the one funnel.** Nothing else writes a booking's payment state —
 * `setBookingPaymentIfNotFinal` delegates here, and the checkout, order and
 * refund cascades all go through one of the two — so the read of the current
 * state, the comparison and the append all happen under the one per-booking
 * lock (DATA-M3, ADR 20260803-booking-payment-events).
 *
 * Returns the booking's state after the call: the new entry, or the unchanged
 * current state when nothing material changed. Null when the booking is not
 * this shop's.
 */
export async function setSeatSource(
  db: DbExecutor,
  input: SeatSourceInput,
): Promise<BookingPayment | null> {
  return withBookingPaymentLock(db, input.shopId, input.bookingId, async (tx, booking) => {
    const { operation = "manual_mark" } = input;
    const byHand = operation === "manual_mark";
    if (receiptRefusedOnCancelledSeat(booking.status, input.status, operation)) return null;
    const now = nowDate();
    const refundedInFull = input.status === "refunded";
    const stated = {
      shopId: input.shopId,
      bookingId: input.bookingId,
      status: input.status,
      amountCents: refundedInFull ? 0 : (input.amountCents ?? null),
      manualHeldCents: refundedInFull
        ? 0
        : (input.manualHeldCents ??
          (input.provider
            ? 0
            : ["paid", "deposit_paid", "partly_refunded"].includes(input.status)
              ? (input.amountCents ?? 0)
              : 0)),
      currency: input.currency,
      provider: input.provider ?? null,
      providerRef: input.providerRef ?? null,
      note: input.note ?? null,
      method: input.method ?? null,
      recordedByPersonId: input.recordedByPersonId ?? null,
    };
    // Read under the same lock that guards the append below, never before it:
    // this is both the entry's `previous_status` and the "did anything
    // actually change?" comparison, and a value read outside the lock could
    // describe a state a concurrent write has already replaced.
    const previous = await currentPayment(tx, input.shopId, input.bookingId);
    if (
      "expectedPaymentEntryId" in input &&
      (previous?.id ?? null) !== input.expectedPaymentEntryId
    )
      return null;
    if (byHand) {
      const [refund] = await tx
        .select({ id: paymentOperationIntents.id })
        .from(paymentOperationIntents)
        .leftJoin(
          checkoutBookingsOfEitherPurpose,
          and(
            eq(checkoutBookingsOfEitherPurpose.shopId, input.shopId),
            eq(checkoutBookingsOfEitherPurpose.checkoutId, paymentOperationIntents.checkoutId),
            eq(checkoutBookingsOfEitherPurpose.bookingId, input.bookingId),
          ),
        )
        .where(
          and(
            eq(paymentOperationIntents.shopId, input.shopId),
            stopsHandMarks(),
            or(
              eq(paymentOperationIntents.bookingId, input.bookingId),
              eq(checkoutBookingsOfEitherPurpose.bookingId, input.bookingId),
            ),
          ),
        )
        .limit(1);
      if (refund) return null;
    }
    if (groupSeatSettled(input.status)) {
      await tx
        .update(bookings)
        .set({ groupHoldUntil: null })
        .where(and(eq(bookings.id, input.bookingId), eq(bookings.shopId, input.shopId)));
    }
    const source = await seatSourceLine(tx, stated, input.source);
    const next = source.seatCents === null ? stated : { ...stated, amountCents: source.seatCents };
    if (!source.moved && !paymentStateChanged(previous, next)) return previous;
    const inserted = await tx
      .insert(bookingPaymentEvents)
      .values({
        ...next,
        ...source.line,
        previousStatus: previous?.status ?? null,
        operation,
        occurredAt: now,
      })
      .returning({
        id: bookingPaymentEvents.id,
        occurredAt: bookingPaymentEvents.occurredAt,
        createdAt: bookingPaymentEvents.createdAt,
      });
    const entry = firstRow(inserted, "the seat's new payment entry");
    // The economic receipt is elsewhere for Stripe or a package. A mixed
    // deposit records only its explicitly separated external portion here.
    if (next.provider === null || next.provider === "mixed") {
      await recordCollectionBalance(tx, {
        shopId: input.shopId,
        sourceType: "booking",
        sourceId: input.bookingId,
        currency: next.currency,
        method: next.method ?? "other",
        balanceCents: ["paid", "deposit_paid", "partly_refunded"].includes(next.status)
          ? next.manualHeldCents
          : 0,
        evidence: {
          paymentEntryId: entry.id,
          taxSplitRecorded: false,
          stripeProviderRef: next.providerRef,
        },
      });
    }
    return { ...next, id: entry.id, updatedAt: entry.occurredAt, createdAt: entry.createdAt };
  });
}

function stripeRefOf({ providerRef }: SetPaymentInput): string {
  return mustExist(providerRef, "the Stripe object a card receipt names");
}

/** A refund ID may replace the pointer, but its original receipt stays in the trail. */
async function providerSourceWasApplied(tx: AppTransaction, input: SeatReceiptInput) {
  const [row] = await tx
    .select({ id: bookingPaymentEvents.id })
    .from(bookingPaymentEvents)
    .where(
      and(
        eq(bookingPaymentEvents.shopId, input.shopId),
        eq(bookingPaymentEvents.bookingId, input.bookingId),
        eq(bookingPaymentEvents.providerRef, stripeRefOf(input)),
        inArray(bookingPaymentEvents.provider, ["stripe", "mixed"]),
        inArray(bookingPaymentEvents.status, ["paid", "deposit_paid", "partly_refunded"]),
      ),
    )
    .limit(1);
  return Boolean(row);
}

/** Called only under the booking lock, with a known provider receipt. */
async function holdUnallocatedSettlement(
  tx: AppTransaction,
  input: SeatReceiptInput,
  reason: string,
) {
  const [held] = await tx
    .select({ id: paymentOperationIntents.id })
    .from(paymentOperationIntents)
    .where(
      and(
        eq(paymentOperationIntents.shopId, input.shopId),
        eq(paymentOperationIntents.bookingId, input.bookingId),
        eq(paymentOperationIntents.kind, "refund"),
        eq(paymentOperationIntents.errorMessage, reason),
        eq(paymentOperationIntents.stripeObjectId, stripeRefOf(input)),
      ),
    )
    .limit(1);
  if (!held)
    await tx.insert(paymentOperationIntents).values({
      shopId: input.shopId,
      bookingId: input.bookingId,
      ...input.receiptSource,
      kind: "refund",
      stripeObjectId: input.providerRef,
      amountCents: input.amountCents,
      errorMessage: reason,
    });
}

function stripeReceiptOnCancelledSeat(bookingStatus: string, input: SetPaymentInput) {
  const { operation = "manual_mark" } = input;
  return (
    input.provider === "stripe" &&
    receiptRefusedOnCancelledSeat(bookingStatus, input.status, operation)
  );
}

function reopenedSinceHandedBack(seatReopenedAt: Date | null, seat: BookingPayment | null) {
  return (
    seat?.status === "refunded" &&
    seat.provider === null &&
    seatReopenedAt !== null &&
    seatReopenedAt >= seat.updatedAt
  );
}

async function isFirstWordOfReceipt(tx: AppTransaction, input: SeatReceiptInput) {
  return (
    input.provider === "stripe" &&
    !(await providerSourceWasApplied(tx, input)) &&
    !(await everWaitedForTheDesk(tx, input.shopId, input.receiptSource))
  );
}

async function paidWholeByAnotherSeatSource(
  tx: AppTransaction,
  input: SeatReceiptInput,
  current: BookingPayment,
) {
  const paidBy =
    current.status === "paid"
      ? await sourcesThatPaidSeat(tx, input.shopId, input.bookingId)
      : { checkouts: [], invoiceIds: [] };
  return [
    ...paidBy.checkouts.map((checkout) => checkout.stripeSessionId),
    ...paidBy.invoiceIds,
  ].some((source) => source === current.providerRef);
}

async function statusTheFareAllows(
  tx: AppTransaction,
  input: SetPaymentInput,
  current: BookingPayment | null,
): Promise<PaymentStatus> {
  const { shopId, bookingId } = input;
  if (input.operation === "order_settled" && input.status === "paid") {
    const covered = await seatFareCovered(tx, { shopId, bookingId, seat: current });
    return covered === false ? "deposit_paid" : "paid";
  }
  const addsToAPartPaidSeat = current?.status === "deposit_paid" && current.provider === "stripe";
  if (input.status === "deposit_paid" && input.provider === "stripe" && addsToAPartPaidSeat) {
    const covered = await seatFareCovered(tx, {
      shopId,
      bookingId,
      seat: current,
      landingSessionId: input.providerRef,
    });
    return covered ? "paid" : "deposit_paid";
  }
  return input.status;
}

/**
 * Same contract as {@link setSeatSource}, but refuses to write a lesser
 * status (e.g. "paid") over one already in `FINAL_PAYMENT_STATUSES`. Which
 * status may follow which is decided by `paymentTransitionRefusal`
 * (`src/lib/money/payment-transition.ts`); this function only carries it out.
 * Provider-webhook reconciliation (checkout/order payment cascades) should
 * call this instead of `setSeatSource` directly; ordinary staff writes —
 * including the refund/waive writes that produce those final states in the
 * first place — go through `setSeatSource`, which trusts the caller.
 *
 * Both this function and `setSeatSource` take the *same* per-booking
 * lock (`withBookingPaymentLock`), so a staff refund/waive write and a
 * replayed/duplicate webhook cascade landing concurrently always serialize
 * against each other, regardless of which function either one calls or
 * whether the booking has any entry yet (CR-004 review finding — see
 * `withBookingPaymentLock`'s comment for why the lock is on `bookings`).
 *
 * When this does swallow a write — a real payment landing after a refund or
 * waive, which today has no legitimate path back to "paid" — it logs rather
 * than regressing it. A new online receipt after a manual final state, or on a
 * cancelled seat, becomes a visible source reconciliation hold, not orphaned money.
 */
export async function setBookingPaymentIfNotFinal(db: AppTransaction, input: SeatReceiptInput) {
  const source = { from: input.receiptSource, holds: input.amountCents };
  return withBookingPaymentLock(db, input.shopId, input.bookingId, async (tx, booking) => {
    // Re-checked under the same lock that guards the write below, not from
    // an earlier unlocked read by the caller (Codex finding): a caller like
    // `markCheckoutPaidBySessionId` reads booking status via a plain SELECT
    // before this lock is acquired, so a self-cancellation racing in between
    // that read and this lock would otherwise still let a provider-webhook
    // reconciliation write a phantom "paid" onto a seat that's already been
    // released. This refuses every status, holding a Stripe receipt for the
    // desk; `setSeatSource` refuses only a new receipt on a cancelled seat.
    if (booking.status === "cancelled") {
      if (
        stripeReceiptOnCancelledSeat(booking.status, input) &&
        !(await providerSourceWasApplied(tx, input))
      )
        await holdUnallocatedSettlement(tx, input, SETTLEMENT_ON_CANCELLED_SEAT);
      log("payment.refused_cancelled_booking", "error", {
        shopId: input.shopId,
        bookingId: input.bookingId,
        attemptedStatus: input.status,
      });
      return null;
    }
    const newest = await currentPayment(tx, input.shopId, input.bookingId);
    const startsAgain =
      reopenedSinceHandedBack(booking.seatReopenedAt, newest) &&
      (await isFirstWordOfReceipt(tx, input));
    const current = startsAgain ? null : newest;
    const status = await statusTheFareAllows(tx, input, current);
    if (!isFinalPaymentStatus(status)) {
      const refusal = paymentTransitionRefusal(current, { status }, "provider");
      if (input.provider === "stripe" && current && current.providerRef !== input.providerRef) {
        if (await providerSourceWasApplied(tx, input)) return current;
        const joinsASibling =
          current.provider === "stripe" &&
          (current.status === "deposit_paid" ||
            (await paidWholeByAnotherSeatSource(tx, input, current)));
        if (current.provider !== null && !joinsASibling) {
          await holdUnallocatedSettlement(tx, input, SETTLEMENT_SOURCE_MISMATCH);
          return current;
        }
      }
      if (current?.provider === "mixed" && current.providerRef !== input.providerRef)
        return current;
      if (current && refusal === "partly_refunded") return current;
      if (current && refusal === "final") {
        if (input.provider === "stripe" && current.provider === null)
          await holdUnallocatedSettlement(tx, input, SETTLEMENT_AFTER_FINAL_STATE);
        log("payment.refused_final_status_regression", "error", {
          shopId: input.shopId,
          bookingId: input.bookingId,
          currentStatus: current.status,
          attemptedStatus: input.status,
        });
        return current;
      }
      // A first paid webhook can arrive after staff have already taken cash.
      // Reconcile only the online portion, retaining the independent receipt.
      const joinsHandMoney = input.provider === "stripe" || input.operation === "order_settled";
      if (
        joinsHandMoney &&
        current &&
        (current.provider === null || current.provider === "mixed") &&
        ["paid", "deposit_paid", "partly_refunded"].includes(current.status) &&
        current.manualHeldCents > 0
      ) {
        return setSeatSource(tx, {
          ...input,
          source,
          status:
            current.status === "paid" || current.status === "partly_refunded"
              ? current.status
              : status,
          manualHeldCents: current.manualHeldCents,
          method: current.method,
          provider: "mixed",
          recordedByPersonId: current.recordedByPersonId,
        });
      }
    }
    const aDepositLeavesAPaidSeatPaid = current?.status === "paid" && status === "deposit_paid";
    return setSeatSource(tx, {
      ...input,
      source,
      status: aDepositLeavesAPaidSeatPaid ? "paid" : status,
    });
  });
}

/**
 * One booking's money history, newest first — every recorded transition of its
 * payment state, including the captures a later refund superseded (DATA-M3).
 * Tenant-scoped like every other read here.
 *
 * `limit` bounds the read because this is a per-booking trail with no natural
 * ceiling: a long-lived booking can accumulate a deposit, a balance, a partial
 * refund and staff corrections. Callers that need a page beyond the newest
 * `limit` rows should move to the repo's shared paging (`src/db/platform/paging.ts`)
 * rather than raising it.
 */
export async function listBookingPaymentEvents(
  db: DbExecutor,
  shopId: string,
  bookingId: string,
  limit = 50,
) {
  return db
    .select()
    .from(bookingPaymentEvents)
    .where(
      and(eq(bookingPaymentEvents.shopId, shopId), eq(bookingPaymentEvents.bookingId, bookingId)),
    )
    .orderBy(desc(bookingPaymentEvents.occurredAt), desc(bookingPaymentEvents.seq))
    .limit(limit);
}

/** One booking's current payment state, or null when it has no entry yet. */
export async function getBookingPayment(db: DbExecutor, shopId: string, bookingId: string) {
  return currentPayment(db, shopId, bookingId);
}

export async function bookingPaymentsFor(
  db: DbExecutor,
  shopId: string,
  bookingIds: readonly string[],
): Promise<Map<string, BookingPayment>> {
  if (bookingIds.length === 0) return new Map();
  const rows = await db
    .select()
    .from(bookingPayments)
    .where(
      and(eq(bookingPayments.shopId, shopId), inArray(bookingPayments.bookingId, [...bookingIds])),
    );
  return new Map(rows.map((row) => [row.bookingId, row]));
}

/**
 * Current payment status and source for a set of bookings, keyed by bookingId.
 * `provider` is "stripe" when a card was taken online, null for a manual mark —
 * enough for the roster to say *how* a booking was paid.
 */
export async function paymentsByBooking(db: DbExecutor, shopId: string, bookingIds: string[]) {
  const map = new Map<
    string,
    { status: PaymentStatus; provider: string | null; paidOnlyExtras: boolean }
  >();
  if (bookingIds.length === 0) return map;
  const rows = await db
    .select({
      bookingId: bookingPayments.bookingId,
      status: bookingPayments.status,
      provider: bookingPayments.provider,
      paidOnlyExtras,
    })
    .from(bookingPayments)
    .innerJoin(
      bookings,
      and(eq(bookings.id, bookingPayments.bookingId), eq(bookings.shopId, bookingPayments.shopId)),
    )
    .where(and(eq(bookingPayments.shopId, shopId), inArray(bookingPayments.bookingId, bookingIds)));
  for (const { bookingId, ...payment } of rows) map.set(bookingId, payment);
  return map;
}

/** Current booking payment records for one diver, with the trip that owns each booking. */
export async function listPersonBookingPayments(db: DbExecutor, shopId: string, personId: string) {
  return db
    .select({
      payment: getViewSelectedFields(bookingPayments),
      booking: bookings,
      trip: tripsWithDeleted,
    })
    .from(bookingPayments)
    .innerJoin(bookings, eq(bookings.id, bookingPayments.bookingId))
    .innerJoin(includingDeleted(tripsWithDeleted), eq(tripsWithDeleted.id, bookings.tripId))
    .where(
      and(
        eq(bookingPayments.shopId, shopId),
        eq(bookings.shopId, shopId),
        eq(bookings.personId, personId),
      ),
    )
    .orderBy(tripsWithDeleted.startsAt, asc(tripsWithDeleted.title), asc(tripsWithDeleted.id));
}

export type PaymentEntrySeed = {
  shopId: string;
  bookingId: string;
  status: PaymentStatus;
  amountCents?: number | null;
  /** Only the manually received portion on a mixed Stripe/external payment. */
  manualHeldCents?: number;
  currency: ShopCurrency;
  provider?: string | null;
  providerRef?: string | null;
  note?: string | null;
  method?: ManualPaymentMethod | null;
  recordedByPersonId?: string | null;
  operation?: PaymentEventOperation;
  receiptSource?: ReceiptSource;
  /** When the state was reached; falls back to `createdAt`, then the clock. */
  updatedAt?: Date;
  createdAt?: Date;
};

const SOURCES_WITHOUT_RECEIPT = ["dive_package", "trip_credit"] as const;

function seededLine(
  seed: Pick<PaymentEntrySeed, "status" | "amountCents" | "manualHeldCents" | "provider">,
  receipt: ReceiptSource | undefined,
): SeatSourceLine {
  const heldCents = isCapturedPaymentStatus(seed.status) ? (seed.amountCents ?? 0) : 0;
  const byHandCents = seed.manualHeldCents ?? 0;
  if (receipt) return { ...receiptColumns(receipt), sourceHeldCents: heldCents - byHandCents };
  const from = SOURCES_WITHOUT_RECEIPT.find((kind) => kind === seed.provider);
  if (!from && seed.provider && heldCents > 0)
    throw new Error(`a ${seed.provider} payment names the checkout or order that holds it`);
  return lineWithoutReceipt(from ?? (seed.provider ? "decision" : "hand"), {
    status: seed.status,
    amountCents: seed.amountCents ?? null,
    manualHeldCents: seed.manualHeldCents ?? heldCents,
  });
}

/**
 * Entry rows for demo data and tests that set a booking's payment state
 * directly, without the lock and comparison of {@link setSeatSource}. Each
 * seed becomes one first entry (no `previous_status`), stamped with the time
 * the state was reached. A Stripe payment reads as a settled checkout, anything
 * else as a manual mark.
 */
export function paymentEntries(seeds: PaymentEntrySeed | readonly PaymentEntrySeed[]) {
  const list: readonly PaymentEntrySeed[] = Array.isArray(seeds) ? seeds : [seeds];
  return list.map(({ updatedAt, createdAt, operation, receiptSource, ...seed }) => ({
    ...seed,
    ...seededLine(seed, receiptSource),
    previousStatus: null,
    operation: operation ?? (seed.provider === "stripe" ? "checkout_settled" : "manual_mark"),
    occurredAt: updatedAt ?? createdAt ?? nowDate(),
    ...(createdAt ? { createdAt } : {}),
  }));
}
