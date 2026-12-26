import { eq, sql } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import type { AppDb } from "@/db/client";
import {
  applyInvoicePaid,
  recordPaymentOnOpenOrder,
  refundOrder,
  voidCounterOrder,
} from "@/db/money/orders";
import { markOrderPaidByInvoiceId } from "@/db/money/orders.test-support";
import { setShopStripeAccountStatus, upsertShopStripeAccount } from "@/db/money/stripe-accounts";
import { orders } from "@/db/schema/index";
import type { InvoicingProvider } from "@/lib/money/payments/invoicing";
import { PAYMENT_CLAIM_STALE_AFTER_MS as CLAIM_MS } from "@/lib/platform/attempts";
import { nowDate } from "@/lib/time/clock";
import { fileScopedShopContext } from "@/test/db";
import { insertShop } from "@/test/rows";
import {
  SEEDED_CAPTAIN_EMAIL,
  SEEDED_OWNER_EMAIL,
  seededStaffPersonId,
} from "@/test/staff-session";
import { billWorkOrder, getWorkOrderBill, recordWorkOrderCounterPayment } from "./bill";
import { diver, fakeInvoicing, LINES, piece, readyTicket } from "./store.test-support";

const ctx = fileScopedShopContext();

async function context() {
  const { db, shop: demo } = ctx;
  const shop = await insertShop(db, {
    name: "Bench Divers",
    slug: "bench-follow-up",
    timezone: "America/New_York",
  });
  return { db, shop, demo };
}

async function billingContext() {
  const { db, demo: shop } = await context();
  await upsertShopStripeAccount(db, shop.id, "acct_bench");
  await setShopStripeAccountStatus(db, "acct_bench", {
    chargesEnabled: true,
    payoutsEnabled: true,
    detailsSubmitted: true,
  });
  const owner = await seededStaffPersonId(db, shop.id, SEEDED_OWNER_EMAIL);
  const maya = await diver(db, shop.id, "Maya Bill");
  const reg = await piece(db, shop.id, maya.id);
  const ticket = await readyTicket(db, { shopId: shop.id, personId: maya.id, pieceId: reg.id });
  return { db, shop, owner, maya, ticket };
}

/**
 * Money taken at the counter for a bench job or an invoice already sent
 * (ADR 20261009-counter-payments).
 */
describe("recording a payment taken at the counter", () => {
  it("records cash at pickup as the ticket's paid bill, by any staff, once", async () => {
    const { db, shop, ticket } = await billingContext();
    const captain = await seededStaffPersonId(db, shop.id, SEEDED_CAPTAIN_EMAIL);
    const record = () =>
      recordWorkOrderCounterPayment(db, {
        shopId: shop.id,
        workOrderId: ticket.id,
        actorPersonId: captain,
        collection: "cash",
        description: "Service ticket",
        lineItems: LINES,
      });

    expect((await record()).ok).toBe(true);
    const bill = await getWorkOrderBill(db, shop.id, ticket.id);
    expect(bill).toMatchObject({
      status: "paid",
      collection: "cash",
      totalCents: 11_500,
      amountPaidCents: 11_500,
    });
    expect(await record()).toEqual({ ok: false, reason: "already_billed" });
  });

  it("keeps no cash when the ticket cannot be marked paid, so a second try records it once", async () => {
    const { db, shop, owner, ticket } = await billingContext();
    const record = () =>
      recordWorkOrderCounterPayment(db, {
        shopId: shop.id,
        workOrderId: ticket.id,
        actorPersonId: owner,
        collection: "cash",
        description: "Service ticket",
        lineItems: LINES,
      });
    const taken = () => db.select({ id: orders.id }).from(orders).where(eq(orders.shopId, shop.id));

    await db.execute(
      sql`create function refuse_bill() returns trigger language plpgsql as $$ begin raise exception 'no bill today'; end $$`,
    );
    await db.execute(
      sql`create trigger refuse_bill before insert on work_order_bills for each row execute function refuse_bill()`,
    );
    await expect(record()).rejects.toThrow();
    expect(await taken()).toEqual([]);

    await db.execute(sql`drop trigger refuse_bill on work_order_bills`);
    expect((await record()).ok).toBe(true);
    expect(await taken()).toHaveLength(1);
  });

  it("refuses someone who is not staff here", async () => {
    const { db, shop, ticket, maya } = await billingContext();
    expect(
      await recordWorkOrderCounterPayment(db, {
        shopId: shop.id,
        workOrderId: ticket.id,
        actorPersonId: maya.id,
        collection: "card_machine",
        description: "Service ticket",
        lineItems: LINES,
      }),
    ).toEqual({ ok: false, reason: "invalid" });
    expect(await getWorkOrderBill(db, shop.id, ticket.id)).toBeNull();
  });

  it("settles an open invoice in cash, tells Stripe first, and keeps Stripe's ids", async () => {
    const { db, shop, owner, ticket } = await billingContext();
    const captain = await seededStaffPersonId(db, shop.id, SEEDED_CAPTAIN_EMAIL);
    const marked: string[] = [];
    const invoicing = {
      ...fakeInvoicing(),
      async markInvoicePaidOutOfBand(_account: string, invoiceId: string) {
        marked.push(invoiceId);
        return { status: "paid" as const };
      },
    };
    const billed = await billWorkOrder(
      db,
      {
        shopId: shop.id,
        workOrderId: ticket.id,
        actorPersonId: owner,
        description: "Service ticket",
        lineItems: LINES,
      },
      invoicing,
    );
    if (!billed.ok) throw new Error("bill not sent");

    const outcome = await recordPaymentOnOpenOrder(
      db,
      { shopId: shop.id, orderId: billed.orderId, actorPersonId: captain, collection: "cash" },
      invoicing,
    );
    expect(outcome.ok).toBe(true);
    const [order] = await db.select().from(orders).where(eq(orders.id, billed.orderId));
    expect(order).toMatchObject({ status: "paid", collection: "cash", amountPaidCents: 11_500 });
    expect(order?.paidAt).not.toBeNull();
    // Kept, so erasure still files the Stripe customer's deletion request.
    expect(order?.stripeCustomerId).not.toBeNull();
    expect(marked).toEqual([order?.stripeInvoiceId]);

    // The `invoice.paid` the out-of-band mark sends back changes nothing.
    await markOrderPaidByInvoiceId(db, order?.stripeInvoiceId ?? "", 0, "acct_bench");
    const [after] = await db.select().from(orders).where(eq(orders.id, billed.orderId));
    expect(after?.amountPaidCents).toBe(11_500);
    // And no Stripe refund can reach money Stripe never took.
    expect((await refundOrder(db, shop.id, billed.orderId, invoicing)).status).toBe("not_invoiced");
    expect(await getWorkOrderBill(db, shop.id, ticket.id)).toMatchObject({
      status: "paid",
      collection: "cash",
    });
  });

  it("records nothing when Stripe will not mark the invoice paid", async () => {
    const { db, shop, owner, ticket } = await billingContext();
    const invoicing = {
      ...fakeInvoicing(),
      async markInvoicePaidOutOfBand() {
        return { status: "refused" as const };
      },
    };
    const billed = await billWorkOrder(
      db,
      {
        shopId: shop.id,
        workOrderId: ticket.id,
        actorPersonId: owner,
        description: "Service ticket",
        lineItems: LINES,
      },
      invoicing,
    );
    if (!billed.ok) throw new Error("bill not sent");
    expect(
      await recordPaymentOnOpenOrder(
        db,
        { shopId: shop.id, orderId: billed.orderId, actorPersonId: owner, collection: "cash" },
        invoicing,
      ),
    ).toEqual({ ok: false, reason: "stripe_refused" });
    const [order] = await db.select().from(orders).where(eq(orders.id, billed.orderId));
    expect(order).toMatchObject({ status: "open", collection: "stripe_invoice" });
  });

  /** The bench ticket billed as an open Stripe invoice, through `invoicing`. */
  async function openInvoice(invoicing: InvoicingProvider) {
    const context = await billingContext();
    const billed = await billWorkOrder(
      context.db,
      {
        shopId: context.shop.id,
        workOrderId: context.ticket.id,
        actorPersonId: context.owner,
        description: "Service ticket",
        lineItems: LINES,
      },
      invoicing,
    );
    if (!billed.ok) throw new Error("bill not sent");
    const [order] = await context.db.select().from(orders).where(eq(orders.id, billed.orderId));
    if (!order?.stripeInvoiceId) throw new Error("no invoice");
    return { ...context, orderId: billed.orderId, invoiceId: order.stripeInvoiceId };
  }

  it("books the cash as cash when Stripe's echo outruns the counter's own write", async () => {
    // The out-of-band mark's `invoice.paid` lands before the call that sent it
    // returns. The row was claimed first, so the echo finishes the counter
    // settlement instead of booking the cash as a Stripe payment.
    const echoes: string[] = [];
    let echo: () => Promise<void> = async () => {};
    const invoicing = {
      ...fakeInvoicing(),
      async markInvoicePaidOutOfBand() {
        await echo();
        return { status: "paid" as const };
      },
    };
    const { db, shop, owner, orderId, invoiceId } = await openInvoice(invoicing);
    echo = async () => {
      const outcome = await applyInvoicePaid(db, {
        stripeInvoiceId: invoiceId,
        amountPaidCents: 11_500,
        expectedAccountId: "acct_bench",
        paidOutOfBand: true,
      });
      echoes.push(outcome.status);
    };

    const outcome = await recordPaymentOnOpenOrder(
      db,
      { shopId: shop.id, orderId, actorPersonId: owner, collection: "cash" },
      invoicing,
    );
    expect(echoes).toEqual(["counter"]);
    expect(outcome.ok).toBe(true);
    const [order] = await db.select().from(orders).where(eq(orders.id, orderId));
    expect(order).toMatchObject({
      status: "paid",
      collection: "cash",
      amountPaidCents: 11_500,
      stripePaymentIntentId: null,
    });
  });

  it("lets a diver's own online payment win a counter tap in the same moment", async () => {
    // The diver paid on the hosted invoice just as the captain tapped. Their
    // `invoice.paid` waits while the claim stands (Stripe delivers it again),
    // Stripe refuses the out-of-band mark, the claim is given back, and the
    // redelivery books the money Stripe took.
    let online: () => Promise<void> = async () => {};
    const invoicing = {
      ...fakeInvoicing(),
      async markInvoicePaidOutOfBand() {
        await online();
        return { status: "refused" as const };
      },
    };
    const { db, shop, owner, orderId, invoiceId } = await openInvoice(invoicing);
    const delivery = {
      stripeInvoiceId: invoiceId,
      amountPaidCents: 11_500,
      expectedAccountId: "acct_bench",
      paidOutOfBand: false,
    };
    const during: string[] = [];
    online = async () => {
      during.push((await applyInvoicePaid(db, delivery)).status);
    };

    expect(
      await recordPaymentOnOpenOrder(
        db,
        { shopId: shop.id, orderId, actorPersonId: owner, collection: "cash" },
        invoicing,
      ),
    ).toEqual({ ok: false, reason: "stripe_refused" });
    expect(during).toEqual(["deferred"]);
    const [between] = await db.select().from(orders).where(eq(orders.id, orderId));
    expect(between).toMatchObject({ status: "open", collection: "stripe_invoice" });

    expect((await applyInvoicePaid(db, delivery)).status).toBe("settled");
    const [after] = await db.select().from(orders).where(eq(orders.id, orderId));
    expect(after).toMatchObject({
      status: "paid",
      collection: "stripe_invoice",
      amountPaidCents: 11_500,
    });
  });

  it("refuses a second tap while the first is still with Stripe", async () => {
    let second: () => Promise<unknown> = async () => null;
    const seen: unknown[] = [];
    const invoicing = {
      ...fakeInvoicing(),
      async markInvoicePaidOutOfBand() {
        seen.push(await second());
        return { status: "paid" as const };
      },
    };
    const { db, shop, owner, orderId } = await openInvoice(invoicing);
    second = () =>
      recordPaymentOnOpenOrder(
        db,
        { shopId: shop.id, orderId, actorPersonId: owner, collection: "card_machine" },
        fakeInvoicing(),
      );
    const first = await recordPaymentOnOpenOrder(
      db,
      { shopId: shop.id, orderId, actorPersonId: owner, collection: "cash" },
      invoicing,
    );
    // Not a failure: the staffer is told a payment is being recorded.
    expect(seen).toEqual([{ ok: false, reason: "claim_held" }]);
    expect(first.ok).toBe(true);
    const [order] = await db.select().from(orders).where(eq(orders.id, orderId));
    expect(order).toMatchObject({ status: "paid", collection: "cash", counterClaimedAt: null });
  });

  it("books the cash as cash when Stripe marked the invoice but its answer was lost", async () => {
    // Stripe accepted the mark and sent its echo, then the connection died
    // before the answer came back. The claim must stand: given back, the echo
    // would have booked the cash as a Stripe payment.
    let echo: () => Promise<void> = async () => {};
    const keys: string[] = [];
    const invoicing = {
      ...fakeInvoicing(),
      async markInvoicePaidOutOfBand(_account: string, _invoice: string, key: string) {
        keys.push(key);
        await echo();
        throw new Error("socket hang up");
      },
    };
    const { db, shop, owner, orderId, invoiceId } = await openInvoice(invoicing);
    echo = async () => {
      await applyInvoicePaid(db, {
        stripeInvoiceId: invoiceId,
        amountPaidCents: 11_500,
        expectedAccountId: "acct_bench",
        paidOutOfBand: true,
      });
    };

    const outcome = await recordPaymentOnOpenOrder(
      db,
      { shopId: shop.id, orderId, actorPersonId: owner, collection: "cash" },
      invoicing,
    );
    expect(outcome.ok).toBe(true);
    expect(keys).toEqual([`order:${orderId}:paid_out_of_band`]);
    const [order] = await db.select().from(orders).where(eq(orders.id, orderId));
    expect(order).toMatchObject({
      status: "paid",
      collection: "cash",
      amountPaidCents: 11_500,
      stripePaymentIntentId: null,
      counterClaimedAt: null,
    });
  });

  it("keeps the claim when Stripe does not answer, and lets the late echo finish it", async () => {
    const invoicing = {
      ...fakeInvoicing(),
      async markInvoicePaidOutOfBand() {
        return { status: "unknown" as const };
      },
    };
    const { db, shop, owner, orderId, invoiceId } = await openInvoice(invoicing);
    const tap = (collection: "cash" | "card_machine") =>
      recordPaymentOnOpenOrder(
        db,
        { shopId: shop.id, orderId, actorPersonId: owner, collection },
        invoicing,
      );

    expect(await tap("cash")).toEqual({ ok: false, reason: "stripe_unknown" });
    const [held] = await db.select().from(orders).where(eq(orders.id, orderId));
    expect(held).toMatchObject({ status: "open", collection: "cash" });
    expect(held?.counterClaimedAt).not.toBeNull();
    // Tapping again changes nothing while the claim stands.
    expect(await tap("card_machine")).toEqual({ ok: false, reason: "claim_held" });

    const echoed = await applyInvoicePaid(db, {
      stripeInvoiceId: invoiceId,
      amountPaidCents: 11_500,
      expectedAccountId: "acct_bench",
      paidOutOfBand: true,
    });
    expect(echoed.status).toBe("counter");
    const [after] = await db.select().from(orders).where(eq(orders.id, orderId));
    expect(after).toMatchObject({ status: "paid", collection: "cash", counterClaimedAt: null });
  });

  /** Age the order's counter claim past its horizon, as a call that died leaves it. */
  async function strandClaim(db: AppDb, orderId: string) {
    await db
      .update(orders)
      .set({ counterClaimedAt: new Date(nowDate().getTime() - CLAIM_MS - 1_000) })
      .where(eq(orders.id, orderId));
  }

  it("lets a later tap retake a stale claim, replaying the first call's key", async () => {
    let answer: "unknown" | "paid" = "unknown";
    const keys: string[] = [];
    const invoicing = {
      ...fakeInvoicing(),
      async markInvoicePaidOutOfBand(_account: string, _invoice: string, key: string) {
        keys.push(key);
        return { status: answer };
      },
    };
    const { db, shop, owner, orderId } = await openInvoice(invoicing);
    const tap = (collection: "cash" | "card_machine") =>
      recordPaymentOnOpenOrder(
        db,
        { shopId: shop.id, orderId, actorPersonId: owner, collection },
        invoicing,
      );
    expect(await tap("cash")).toEqual({ ok: false, reason: "stripe_unknown" });
    await strandClaim(db, orderId);

    answer = "paid";
    expect((await tap("card_machine")).ok).toBe(true);
    expect(keys).toEqual([
      `order:${orderId}:paid_out_of_band`,
      `order:${orderId}:paid_out_of_band`,
    ]);
    const [order] = await db.select().from(orders).where(eq(orders.id, orderId));
    expect(order).toMatchObject({
      status: "paid",
      collection: "card_machine",
      counterClaimedAt: null,
    });
  });

  it("gives a stale claim back when Stripe says the diver paid online", async () => {
    const invoicing = {
      ...fakeInvoicing(),
      async markInvoicePaidOutOfBand() {
        return { status: "unknown" as const };
      },
    };
    const { db, shop, owner, orderId, invoiceId } = await openInvoice(invoicing);
    expect(
      await recordPaymentOnOpenOrder(
        db,
        { shopId: shop.id, orderId, actorPersonId: owner, collection: "cash" },
        invoicing,
      ),
    ).toEqual({ ok: false, reason: "stripe_unknown" });
    const online = {
      stripeInvoiceId: invoiceId,
      amountPaidCents: 11_500,
      expectedAccountId: "acct_bench",
      paidOutOfBand: false,
    };
    // While the claim is fresh, the diver's payment waits for redelivery.
    expect((await applyInvoicePaid(db, online)).status).toBe("deferred");

    await strandClaim(db, orderId);
    expect((await applyInvoicePaid(db, online)).status).toBe("settled");
    const [order] = await db.select().from(orders).where(eq(orders.id, orderId));
    expect(order).toMatchObject({
      status: "paid",
      collection: "stripe_invoice",
      amountPaidCents: 11_500,
      counterClaimedAt: null,
    });
  });

  it("refuses a counter claim on anything but an open invoice", async () => {
    const { db, orderId } = await openInvoice(fakeInvoicing());
    await expect(
      db
        .update(orders)
        .set({ status: "paid", counterClaimedAt: nowDate() })
        .where(eq(orders.id, orderId)),
    ).rejects.toThrow();
  });

  it("will not void a counter-settled invoice, because Stripe cannot un-pay one", async () => {
    const invoicing = fakeInvoicing();
    const { db, shop, owner, orderId } = await openInvoice(invoicing);
    const settled = await recordPaymentOnOpenOrder(
      db,
      { shopId: shop.id, orderId, actorPersonId: owner, collection: "cash" },
      invoicing,
    );
    expect(settled.ok).toBe(true);
    expect(await voidCounterOrder(db, { shopId: shop.id, orderId, actorPersonId: owner })).toEqual({
      ok: false,
      reason: "not_voidable",
    });
    const [order] = await db.select().from(orders).where(eq(orders.id, orderId));
    expect(order).toMatchObject({ status: "paid", amountPaidCents: 11_500 });
  });

  it("refuses another shop's order and anyone who is not staff", async () => {
    const { db, shop, owner, ticket, maya } = await billingContext();
    const invoicing = fakeInvoicing();
    const billed = await billWorkOrder(
      db,
      {
        shopId: shop.id,
        workOrderId: ticket.id,
        actorPersonId: owner,
        description: "Service ticket",
        lineItems: LINES,
      },
      invoicing,
    );
    if (!billed.ok) throw new Error("bill not sent");
    const other = await insertShop(db, {
      name: "Other Divers",
      slug: "bench-other-shop",
      timezone: "UTC",
    });
    for (const attempt of [
      { shopId: other.id, actorPersonId: owner },
      { shopId: shop.id, actorPersonId: maya.id },
    ]) {
      expect(
        await recordPaymentOnOpenOrder(
          db,
          { ...attempt, orderId: billed.orderId, collection: "cash" },
          invoicing,
        ),
      ).toEqual({ ok: false, reason: "invalid" });
    }
  });
});
