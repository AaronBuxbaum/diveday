import { and, eq, sql } from "drizzle-orm";
import type { AppDb, DbExecutor } from "@/db/client";
import {
  counterPaymentActivity,
  counterPaymentNotRecordedActivity,
  recordShopActivity,
} from "@/db/day/shop-activity";
import { heldQueuedOfKind, heldSendValues } from "@/db/messages/held-send-rows";
import { claimHeldSend, executeHeldSend, type HeldSendOutcome } from "@/db/messages/held-sends";
import { notificationSendQueue, orders, shops } from "@/db/schema";
import {
  type CounterPaymentPayload,
  heldSendPayloadSchema,
  heldSendRunAt,
} from "@/lib/messages/held-sends";
import { nowDate } from "@/lib/time/clock";
import {
  isStaleCounterClaim,
  type RecordPaymentOnOrderOutcome,
  recordDemoPaymentOnOpenOrder,
  recordPaymentOnOpenOrder,
} from "./orders";

/**
 * **Record payment: one tap with an eight-second Undo hold** (issue #3030,
 * decided 2026-10-25; the send hold of H-20260906-diveday-fill-already-knows and ADR 20260906-before-you-ask).
 *
 * Cash or the card machine is not recorded on the tap. The tap writes a
 * held send (a `notification_send_queue` row) of kind `counter_payment` eight seconds out; Undo deletes
 * it and the order is what it was; the tapping screen's release, or the
 * screen leaving inside the hold (`commitCounterPaymentHold`, sent as the
 * page goes), claims the row and records the payment through the same
 * writers the one-tap button used; the hourly sweep is the fallback for a
 * screen that could not say so (a dead battery). Every path records the tap's
 * own time as `paid_at`. A second tap on the same order inside the hold is
 * that hold, never a second one, and the record path refuses an order that is
 * no longer open behind that, with a line in the shop's log saying so.
 */

export type CounterPaymentOutcome = {
  outcome: RecordPaymentOnOrderOutcome;
  /** A demo shop records locally; its notice says so. */
  demo: boolean;
};

/**
 * Hold a counter payment on an open order, or hand back the hold already
 * draining on it. Null when there is nothing to hold: no such order in this
 * shop, or one that is not an open invoice (paid, void, or claimed by another
 * counter payment already in flight). Under the order's row lock, so two taps
 * at once still make one hold.
 */
export async function holdCounterPayment(
  db: AppDb,
  input: {
    shopId: string;
    orderId: string;
    actorPersonId: string;
    collection: CounterPaymentPayload["collection"];
    now?: Date;
  },
): Promise<{ id: string; runAt: Date } | null> {
  const now = input.now ?? nowDate();
  return db.transaction(async (tx) => {
    const [order] = await tx
      .select({
        status: orders.status,
        collection: orders.collection,
        stripePaymentIntentId: orders.stripePaymentIntentId,
        counterClaimedAt: orders.counterClaimedAt,
      })
      .from(orders)
      .where(and(eq(orders.id, input.orderId), eq(orders.shopId, input.shopId)))
      .for("update");
    if (order?.status !== "open" || order.stripePaymentIntentId !== null) return null;
    // An unclaimed invoice, or a claim whose call died (stale), which the
    // record path takes again; a live claim is another tap still with Stripe.
    const claimFree =
      order.counterClaimedAt === null
        ? order.collection === "stripe_invoice"
        : isStaleCounterClaim(order, now);
    if (!claimFree) return null;
    const existing = await pendingCounterPaymentRow(tx, input.shopId, input.orderId);
    if (existing) return { id: existing.id, runAt: existing.runAt };
    const payload = heldSendPayloadSchema.parse({
      kind: "counter_payment",
      orderId: input.orderId,
      collection: input.collection,
      heldAt: now.toISOString(),
    });
    const runAt = heldSendRunAt(payload, now);
    const [row] = await tx
      .insert(notificationSendQueue)
      .values(
        heldSendValues({
          shopId: input.shopId,
          payload,
          actorPersonId: input.actorPersonId,
          runAt,
        }),
      )
      .returning({ id: notificationSendQueue.id });
    if (!row) throw new Error("counter payment hold was not written");
    return { id: row.id, runAt };
  });
}

async function pendingCounterPaymentRow(db: DbExecutor, shopId: string, orderId: string) {
  const [row] = await db
    .select({
      id: notificationSendQueue.id,
      runAt: notificationSendQueue.nextAttemptAt,
      payload: notificationSendQueue.intent,
    })
    .from(notificationSendQueue)
    .where(
      and(
        heldQueuedOfKind(shopId, "counter_payment"),
        sql`${notificationSendQueue.intent}->>'orderId' = ${orderId}`,
      ),
    )
    .limit(1);
  return row ?? null;
}

/**
 * The counter payment still held on this order, for the order page to show
 * its hold draining with Undo after a reload. Null when there is none.
 */
export async function pendingCounterPayment(
  db: DbExecutor,
  shopId: string,
  orderId: string,
): Promise<{ id: string; runAt: Date; payload: CounterPaymentPayload } | null> {
  const row = await pendingCounterPaymentRow(db, shopId, orderId);
  const parsed = row ? heldSendPayloadSchema.safeParse(row.payload) : null;
  if (!row || !parsed?.success || parsed.data.kind !== "counter_payment") return null;
  return { id: row.id, runAt: row.runAt, payload: parsed.data };
}

/**
 * **The screen left inside the hold** (review of #3061, dde-a F2): the page
 * sends this as it goes (`pagehide`, hidden, or a navigation inside the app),
 * and the hold is recorded now rather than at the hourly sweep, so the order
 * stops reading Open and Stripe stops asking the diver within seconds. Only a
 * `counter_payment` row of this shop; any other kind, or a row already taken
 * by Undo, a release or the sweep, is left alone (`gone`).
 */
export async function commitCounterPaymentHold(
  db: AppDb,
  input: { shopId: string; heldId: string; now?: Date },
): Promise<
  | { status: "gone" }
  | {
      status: "done";
      orderId: string;
      outcome: Extract<HeldSendOutcome, { kind: "counter_payment" }>;
    }
> {
  const [row] = await db
    .select({ id: notificationSendQueue.id })
    .from(notificationSendQueue)
    .where(
      and(
        eq(notificationSendQueue.id, input.heldId),
        heldQueuedOfKind(input.shopId, "counter_payment"),
      ),
    );
  if (!row) return { status: "gone" };
  const claim = await claimHeldSend(db, input.shopId, input.heldId, input.now, { early: true });
  if (claim.status !== "claimed" || claim.row.payload.kind !== "counter_payment") {
    return { status: "gone" };
  }
  const outcome = await executeHeldSend(db, claim.row);
  if (outcome.kind !== "counter_payment") return { status: "gone" };
  return { status: "done", orderId: claim.row.payload.orderId, outcome };
}

/**
 * Record the held payment: locally on a demo shop, through Stripe's
 * out-of-band mark on a real one (`recordPaymentOnOpenOrder`), and on success
 * the activity line naming who tapped it. Both writers re-check staff, the
 * shop and that the order is still open, so a hold that outlived its order's
 * openness records nothing; then the log says so (most often the diver paid
 * the invoice online inside the hold), because no screen may be there to.
 */
export async function recordHeldCounterPayment(
  db: AppDb,
  input: {
    shopId: string;
    actorPersonId: string | null;
    payload: CounterPaymentPayload;
  },
): Promise<CounterPaymentOutcome> {
  const [shop] = await db
    .select({ isDemo: shops.isDemo })
    .from(shops)
    .where(eq(shops.id, input.shopId));
  const demo = shop?.isDemo === true;
  if (!input.actorPersonId) return { outcome: { ok: false, reason: "invalid" }, demo };
  const { orderId, collection } = input.payload;
  const paidAt = new Date(input.payload.heldAt);
  let outcome: RecordPaymentOnOrderOutcome;
  if (demo) {
    const recorded = await recordDemoPaymentOnOpenOrder(db, {
      shopId: input.shopId,
      orderId,
      actorPersonId: input.actorPersonId,
      collection,
      paidAt,
    });
    outcome = recorded.ok ? recorded : { ok: false, reason: "invalid" };
  } else {
    outcome = await recordPaymentOnOpenOrder(db, {
      shopId: input.shopId,
      orderId,
      actorPersonId: input.actorPersonId,
      collection,
      paidAt,
    });
  }
  if (outcome.ok) {
    await recordShopActivity(db, {
      shopId: input.shopId,
      actorPersonId: input.actorPersonId,
      write: counterPaymentActivity(outcome.order.id, collection),
    });
  } else if (NOT_RECORDED.has(outcome.reason)) {
    await recordShopActivity(db, {
      shopId: input.shopId,
      actorPersonId: input.actorPersonId,
      write: counterPaymentNotRecordedActivity(
        orderId,
        await paidOnline(db, input.shopId, orderId),
      ),
    });
  }
  return { outcome, demo };
}

/**
 * The outcomes that end the hold with nothing recorded. Not `stripe_unknown`
 * or `claim_held`: there the claim stands and Stripe's echo may still finish
 * it, so "not recorded" could be false.
 */
const NOT_RECORDED = new Set<string>(["invalid", "stripe_refused", "not_configured"]);

/** The order was settled by its own Stripe invoice (the diver paid online). */
async function paidOnline(db: DbExecutor, shopId: string, orderId: string): Promise<boolean> {
  const [order] = await db
    .select({ status: orders.status, collection: orders.collection })
    .from(orders)
    .where(and(eq(orders.id, orderId), eq(orders.shopId, shopId)));
  return (
    order?.collection === "stripe_invoice" &&
    (order.status === "paid" || order.status === "partly_refunded" || order.status === "refunded")
  );
}
