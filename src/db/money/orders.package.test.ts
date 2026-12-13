import { and, eq } from "drizzle-orm";
import { assert, describe, expect, it } from "vitest";
import {
  divePackages,
  paymentOperationIntents,
  peopleWithRemoved,
  personRoles,
  shops,
} from "@/db/schema";
import { setShopTaxEnabled } from "@/db/shop-setup/shops.test-support";
import { recordStripeDispute } from "@/features/money/payment-disputes";
import type { CreateInvoiceRequest, CreateInvoiceResult } from "@/lib/money/payments/invoicing";
import { fileScopedShopContext } from "@/test/db";
import { SEEDED_OWNER_EMAIL, seededStaffPersonId } from "@/test/staff-session";
import { countSpendableDives, createDivePackage, deleteDivePackage } from "./dive-packages";
import {
  createDiverPackageOrder,
  createOrder,
  getOrder,
  maxLineItemUnitAmountCents,
  recordOrderPaymentIntent,
  refundOrder,
} from "./orders";
import { connectedShop, fakeInvoicing, markOrderPaidByInvoiceId } from "./orders.test-support";

const fileCtx = fileScopedShopContext();

describe("a diver buying a package online", () => {
  async function packageShop() {
    const { db, shop } = fileCtx;
    await connectedShop(db, shop.id);
    const pkg = await createDivePackage(db, {
      shopId: shop.id,
      name: "Ten-dive card",
      diveCount: 10,
      priceCents: 45_000,
      scope: "all",
      validUntil: null,
    });
    if (!pkg) throw new Error("package not created");
    return { db, shop, pkg };
  }

  it("bills the package's own price on one line, without asking Stripe to email", async () => {
    const { db, shop, pkg } = await packageShop();
    const requests: CreateInvoiceRequest[] = [];
    const invoicing = fakeInvoicing({
      async createInvoice(request) {
        requests.push(request);
        return fakeInvoicing().createInvoice(request);
      },
    });
    const result = await createDiverPackageOrder(
      db,
      {
        shopId: shop.id,
        packageId: pkg.id,
        fullName: "Ola Online",
        email: "ola.online@example.com",
        lineDescription: "Ten-dive card",
      },
      invoicing,
    );
    if (!result.ok) throw new Error(`refused: ${result.reason}`);
    expect(requests).toHaveLength(1);
    expect(requests[0]?.sendEmail).toBe(false);
    expect(requests[0]?.lineItems).toEqual([
      { description: "Ten-dive card", quantity: 1, unitAmountCents: 45_000 },
    ]);
    expect(result.order.status).toBe("open");
    // Nobody on the staff raised it: the diver is its own creator.
    expect(result.order.createdByPersonId).toBe(result.order.personId);
    expect(result.order.source).toBe("public");
    const fetched = await getOrder(db, shop.id, result.order.id);
    expect(fetched?.lineItems.map((line) => [line.kind, line.packageId])).toEqual([
      ["dive_package", pkg.id],
    ]);
  });

  it("grants the dives only when Stripe reports the invoice paid", async () => {
    const { db, shop, pkg } = await packageShop();
    const result = await createDiverPackageOrder(
      db,
      {
        shopId: shop.id,
        packageId: pkg.id,
        fullName: "Pia Paid",
        email: "pia.paid@example.com",
        lineDescription: "Ten-dive card",
      },
      fakeInvoicing(),
    );
    assert(result.ok && result.order.stripeInvoiceId && result.order.personId);
    expect(await countSpendableDives(db, shop.id, result.order.personId)).toBe(0);
    await markOrderPaidByInvoiceId(db, result.order.stripeInvoiceId, result.order.totalCents);
    expect(await countSpendableDives(db, shop.id, result.order.personId)).toBe(10);
  });

  async function paidPackage() {
    const ctx = await packageShop();
    const result = await createDiverPackageOrder(
      ctx.db,
      {
        shopId: ctx.shop.id,
        packageId: ctx.pkg.id,
        fullName: "Rhea Reversed",
        email: "rhea.reversed@example.com",
        lineDescription: "Ten-dive card",
      },
      fakeInvoicing(),
    );
    assert(result.ok && result.order.stripeInvoiceId && result.order.personId);
    await markOrderPaidByInvoiceId(ctx.db, result.order.stripeInvoiceId, result.order.totalCents);
    return { ...ctx, order: result.order, personId: result.order.personId };
  }

  it("takes back the unspent dives when the whole package is refunded", async () => {
    // Regression (layer-7 security review): the money went back and the dives stayed.
    const { db, shop, order, personId } = await paidPackage();
    expect(await countSpendableDives(db, shop.id, personId)).toBe(10);
    const outcome = await refundOrder(db, shop.id, order.id, fakeInvoicing());
    expect(outcome.status).toBe("refunded");
    expect(await countSpendableDives(db, shop.id, personId)).toBe(0);
  });

  it("leaves the dives with the diver after a partial refund — the desk decides", async () => {
    const { db, shop, order, personId } = await paidPackage();
    const outcome = await refundOrder(db, shop.id, order.id, fakeInvoicing(), {
      amountCents: 5_000,
    });
    expect(outcome.status).toBe("refunded");
    expect(await countSpendableDives(db, shop.id, personId)).toBe(10);
  });

  it("takes back the unspent dives when the card dispute is lost, and only then", async () => {
    const { db, shop, order, personId } = await paidPackage();
    if (!order.stripeInvoiceId || !order.stripeAccountId) throw new Error("no invoice");
    const stripeAccountId = order.stripeAccountId;
    await recordOrderPaymentIntent(db, {
      stripeInvoiceId: order.stripeInvoiceId,
      paymentIntentId: "pi_package",
    });
    const disputeEvent = (status: string, eventType: string, at: string) => ({
      stripeAccountId,
      eventType,
      occurredAt: new Date(at),
      dispute: {
        id: "dp_package",
        paymentIntentId: "pi_package",
        amountCents: order.totalCents,
        currency: order.currency,
        reason: "fraudulent",
        status,
        evidenceDueBy: null,
        createdAt: new Date("2026-10-01T00:00:00.000Z"),
      },
    });
    await recordStripeDispute(
      db,
      disputeEvent("needs_response", "charge.dispute.created", "2026-10-01T00:00:00.000Z"),
    );
    // An open dispute may still be won; the diver keeps diving meanwhile.
    expect(await countSpendableDives(db, shop.id, personId)).toBe(10);
    await recordStripeDispute(
      db,
      disputeEvent("lost", "charge.dispute.closed", "2026-10-05T00:00:00.000Z"),
    );
    expect(await countSpendableDives(db, shop.id, personId)).toBe(0);
  });

  it("refuses a package the shop stopped selling, one that has lapsed, or another shop's", async () => {
    const { db, shop, pkg } = await packageShop();
    const input = {
      shopId: shop.id,
      fullName: "Rae Refused",
      email: "rae.refused@example.com",
      lineDescription: "Card",
    };
    const lapsed = await createDivePackage(db, {
      shopId: shop.id,
      name: "Old card",
      diveCount: 5,
      priceCents: 20_000,
      scope: "all",
      validUntil: "2020-01-01",
    });
    if (!lapsed) throw new Error("lapsed not created");
    const invoicing = fakeInvoicing();
    expect(
      await createDiverPackageOrder(db, { ...input, packageId: lapsed.id }, invoicing),
    ).toEqual({ ok: false, reason: "not_on_sale" });
    expect(
      await createDiverPackageOrder(
        db,
        { ...input, shopId: "00000000-0000-4000-8000-000000000000", packageId: pkg.id },
        invoicing,
      ),
    ).toEqual({ ok: false, reason: "not_on_sale" });
    await deleteDivePackage(db, shop.id, pkg.id);
    expect(await createDiverPackageOrder(db, { ...input, packageId: pkg.id }, invoicing)).toEqual({
      ok: false,
      reason: "not_on_sale",
    });
    const [person] = await db
      .select({ id: peopleWithRemoved.id })
      .from(peopleWithRemoved)
      .where(eq(peopleWithRemoved.email, "rae.refused@example.com"));
    expect(person).toBeUndefined();
  });

  it("keeps no details from a shop that cannot take money", async () => {
    const { db, shop } = fileCtx;
    const pkg = await createDivePackage(db, {
      shopId: shop.id,
      name: "Card",
      diveCount: 5,
      priceCents: 20_000,
      scope: "all",
      validUntil: null,
    });
    if (!pkg) throw new Error("package not created");
    const result = await createDiverPackageOrder(
      db,
      {
        shopId: shop.id,
        packageId: pkg.id,
        fullName: "Nia Nostripe",
        email: "nia.nostripe@example.com",
        lineDescription: "Card",
      },
      fakeInvoicing(),
    );
    expect(result).toEqual({ ok: false, reason: "not_connected" });
    const [person] = await db
      .select({ id: peopleWithRemoved.id })
      .from(peopleWithRemoved)
      .where(eq(peopleWithRemoved.email, "nia.nostripe@example.com"));
    expect(person).toBeUndefined();
  });

  function recordingInvoicing() {
    const requests: CreateInvoiceRequest[] = [];
    const invoicing = fakeInvoicing({
      async createInvoice(request) {
        requests.push(request);
        return fakeInvoicing().createInvoice(request);
      },
    });
    return { requests, invoicing };
  }

  it("never attaches to the record at a typed email when the name does not match", async () => {
    // Regression (layer-7 security review): anyone could type anyone's email and
    // have the order, and the dives it grants, land on that diver's record.
    const { db, shop, pkg } = await packageShop();
    const [existing] = await db
      .insert(peopleWithRemoved)
      .values({ shopId: shop.id, fullName: "Private Person", email: "known@example.com" })
      .returning();
    if (!existing) throw new Error("person not inserted");
    const { requests, invoicing } = recordingInvoicing();
    const result = await createDiverPackageOrder(
      db,
      {
        shopId: shop.id,
        packageId: pkg.id,
        fullName: "Someone Else",
        email: "known@example.com",
        lineDescription: "Ten-dive card",
      },
      invoicing,
    );
    assert(result.ok && result.order.stripeInvoiceId && result.order.personId);
    // Stripe bills what was typed; nothing the shop has on file is shown.
    expect(requests[0]?.customerName).toBe("Someone Else");
    expect(requests[0]?.customerEmail).toBe("known@example.com");
    // A fresh record under the typed name, for the desk to merge if it is one person.
    expect(result.order.personId).not.toBe(existing.id);
    const [fresh] = await db
      .select({ fullName: peopleWithRemoved.fullName, email: peopleWithRemoved.email })
      .from(peopleWithRemoved)
      .where(eq(peopleWithRemoved.id, result.order.personId));
    expect(fresh).toEqual({ fullName: "Someone Else", email: null });
    await markOrderPaidByInvoiceId(db, result.order.stripeInvoiceId, result.order.totalCents);
    expect(await countSpendableDives(db, shop.id, existing.id)).toBe(0);
    expect(await countSpendableDives(db, shop.id, result.order.personId)).toBe(10);
  });

  it("never attaches to a staff member's record, even under their own name", async () => {
    const { db, shop, pkg } = await packageShop();
    const ownerId = await seededStaffPersonId(db, shop.id, SEEDED_OWNER_EMAIL);
    const [owner] = await db
      .select({ fullName: peopleWithRemoved.fullName })
      .from(peopleWithRemoved)
      .where(eq(peopleWithRemoved.id, ownerId));
    if (!owner) throw new Error("owner missing");
    const result = await createDiverPackageOrder(
      db,
      {
        shopId: shop.id,
        packageId: pkg.id,
        fullName: owner.fullName,
        email: SEEDED_OWNER_EMAIL,
        lineDescription: "Ten-dive card",
      },
      fakeInvoicing(),
    );
    if (!result.ok) throw new Error(`refused: ${result.reason}`);
    expect(result.order.personId).not.toBe(ownerId);
    expect(result.order.createdByPersonId).not.toBe(ownerId);
  });

  it("attaches to the diver on file when the typed name matches theirs", async () => {
    const { db, shop, pkg } = await packageShop();
    const [existing] = await db
      .insert(peopleWithRemoved)
      .values({ shopId: shop.id, fullName: "Rory Regular", email: "rory@example.com" })
      .returning();
    if (!existing) throw new Error("person not inserted");
    await db.insert(personRoles).values({ personId: existing.id, role: "diver" });
    const result = await createDiverPackageOrder(
      db,
      {
        shopId: shop.id,
        packageId: pkg.id,
        fullName: "rory regular",
        email: "Rory@example.com",
        lineDescription: "Ten-dive card",
      },
      fakeInvoicing(),
    );
    if (!result.ok) throw new Error(`refused: ${result.reason}`);
    expect(result.order.personId).toBe(existing.id);
  });

  it("reads back as bought online, never as raised by the diver", async () => {
    const { db, shop, pkg } = await packageShop();
    const invoicing = fakeInvoicing();
    const result = await createDiverPackageOrder(
      db,
      {
        shopId: shop.id,
        packageId: pkg.id,
        fullName: "Odette Online",
        email: "odette@example.com",
        lineDescription: "Ten-dive card",
      },
      invoicing,
    );
    assert(result.ok && result.order.personId, "package buyer missing");
    expect((await getOrder(db, shop.id, result.order.id))?.boughtOnline).toBe(true);

    const staff = await seededStaffPersonId(db, shop.id, SEEDED_OWNER_EMAIL);
    const raised = await createOrder(
      db,
      {
        shopId: shop.id,
        personId: result.order.personId,
        createdByPersonId: staff,
        lineItems: [{ kind: "other", description: "Logbook", quantity: 1, unitAmountCents: 1_500 }],
      },
      invoicing,
    );
    if (!raised.ok) throw new Error(`staff order refused: ${raised.reason}`);
    expect((await getOrder(db, shop.id, raised.order.id))?.boughtOnline).toBe(false);
  });

  it("keeps a new record that carries the typed email when Stripe refuses the invoice", async () => {
    // Layer-7 final review: a second click may already have matched that
    // record by email and be raising its own order against it.
    const { db, shop, pkg } = await packageShop();
    const result = await createDiverPackageOrder(
      db,
      {
        shopId: shop.id,
        packageId: pkg.id,
        fullName: "Sid Stripefail",
        email: "sid.stripefail@example.com",
        lineDescription: "Ten-dive card",
      },
      fakeInvoicing({
        async createInvoice(): Promise<CreateInvoiceResult> {
          return { status: "failed" };
        },
      }),
    );
    expect(result).toEqual({ ok: false, reason: "stripe_failed" });
    const [person] = await db
      .select({ id: peopleWithRemoved.id })
      .from(peopleWithRemoved)
      .where(eq(peopleWithRemoved.email, "sid.stripefail@example.com"));
    expect(person).toBeDefined();
  });

  it("leaves an invoice Stripe never answered for a human, not closed as failed", async () => {
    const { db, shop, pkg } = await packageShop();
    const result = await createDiverPackageOrder(
      db,
      {
        shopId: shop.id,
        packageId: pkg.id,
        fullName: "Una Answered",
        email: "una@example.com",
        lineDescription: "Ten-dive card",
      },
      fakeInvoicing({
        async createInvoice(): Promise<CreateInvoiceResult> {
          return { status: "unanswered" };
        },
      }),
    );
    expect(result).toEqual({ ok: false, reason: "stripe_failed" });
    // The invoice may exist at Stripe: still `started`, so the stuck queue
    // shows it once it ages.
    const intents = await db
      .select()
      .from(paymentOperationIntents)
      .where(
        and(
          eq(paymentOperationIntents.shopId, shop.id),
          eq(paymentOperationIntents.kind, "invoice"),
        ),
      );
    expect(intents).toEqual([
      expect.objectContaining({ status: "started", errorMessage: "unanswered" }),
    ]);
  });

  it("takes back the emailless record it made when Stripe refuses the invoice", async () => {
    // Layer-7 re-review: a refusal after the buyer was resolved left a person
    // row. The emailless one no lookup can reach is this request's alone.
    const { db, shop, pkg } = await packageShop();
    await db
      .insert(peopleWithRemoved)
      .values({ shopId: shop.id, fullName: "Owner Of Address", email: "taken@example.com" });
    const before = await db
      .select({ id: peopleWithRemoved.id })
      .from(peopleWithRemoved)
      .where(eq(peopleWithRemoved.shopId, shop.id));
    const result = await createDiverPackageOrder(
      db,
      {
        shopId: shop.id,
        packageId: pkg.id,
        fullName: "Not The Owner",
        email: "taken@example.com",
        lineDescription: "Ten-dive card",
      },
      fakeInvoicing({
        async createInvoice(): Promise<CreateInvoiceResult> {
          return { status: "failed" };
        },
      }),
    );
    expect(result).toEqual({ ok: false, reason: "stripe_failed" });
    const after = await db
      .select({ id: peopleWithRemoved.id })
      .from(peopleWithRemoved)
      .where(eq(peopleWithRemoved.shopId, shop.id));
    expect(after).toHaveLength(before.length);
    const [stray] = await db
      .select({ id: peopleWithRemoved.id })
      .from(peopleWithRemoved)
      .where(
        and(eq(peopleWithRemoved.shopId, shop.id), eq(peopleWithRemoved.fullName, "Not The Owner")),
      );
    expect(stray).toBeUndefined();
  });

  it("leaves a diver already on file alone when Stripe refuses their invoice", async () => {
    const { db, shop, pkg } = await packageShop();
    const [existing] = await db
      .insert(peopleWithRemoved)
      .values({ shopId: shop.id, fullName: "Kept Kim", email: "kept.kim@example.com" })
      .returning();
    if (!existing) throw new Error("person not inserted");
    await db.insert(personRoles).values({ personId: existing.id, role: "diver" });
    const result = await createDiverPackageOrder(
      db,
      {
        shopId: shop.id,
        packageId: pkg.id,
        fullName: "Kept Kim",
        email: "kept.kim@example.com",
        lineDescription: "Ten-dive card",
      },
      fakeInvoicing({
        async createInvoice(): Promise<CreateInvoiceResult> {
          return { status: "failed" };
        },
      }),
    );
    expect(result.ok).toBe(false);
    const [still] = await db
      .select({ id: peopleWithRemoved.id })
      .from(peopleWithRemoved)
      .where(eq(peopleWithRemoved.id, existing.id));
    expect(still?.id).toBe(existing.id);
  });

  it("refuses a package priced past what an invoice line may carry before anyone is recorded", async () => {
    const { db, shop } = await packageShop();
    const [pricey] = await db
      .insert(divePackages)
      .values({
        shopId: shop.id,
        name: "Too dear",
        diveCount: 10,
        priceCents: maxLineItemUnitAmountCents("usd") + 1,
        scope: "all",
      })
      .returning();
    if (!pricey) throw new Error("package not inserted");
    const result = await createDiverPackageOrder(
      db,
      {
        shopId: shop.id,
        packageId: pricey.id,
        fullName: "Val Validation",
        email: "val.validation@example.com",
        lineDescription: "Too dear",
      },
      fakeInvoicing(),
    );
    expect(result).toEqual({ ok: false, reason: "invalid" });
    const [person] = await db
      .select({ id: peopleWithRemoved.id })
      .from(peopleWithRemoved)
      .where(eq(peopleWithRemoved.email, "val.validation@example.com"));
    expect(person).toBeUndefined();
  });

  it("keeps a staff order a staff order after its creator leaves the staff", async () => {
    // Layer-7 re-review: "bought online" was read from today's roles.
    const { db, shop, pkg } = await packageShop();
    const invoicing = fakeInvoicing();
    const bought = await createDiverPackageOrder(
      db,
      {
        shopId: shop.id,
        packageId: pkg.id,
        fullName: "Sal Selfserve",
        email: "sal.selfserve@example.com",
        lineDescription: "Ten-dive card",
      },
      invoicing,
    );
    if (!bought.ok) throw new Error(`refused: ${bought.reason}`);
    const staff = await seededStaffPersonId(db, shop.id, SEEDED_OWNER_EMAIL);
    const raised = await createOrder(
      db,
      {
        shopId: shop.id,
        personId: staff,
        createdByPersonId: staff,
        lineItems: [{ kind: "other", description: "Logbook", quantity: 1, unitAmountCents: 1_500 }],
      },
      invoicing,
    );
    if (!raised.ok) throw new Error(`staff order refused: ${raised.reason}`);
    await db.delete(personRoles).where(eq(personRoles.personId, staff));
    expect((await getOrder(db, shop.id, raised.order.id))?.boughtOnline).toBe(false);
    expect((await getOrder(db, shop.id, bought.order.id))?.boughtOnline).toBe(true);
  });

  it("keeps no details when the shop charges tax and has nowhere to work it out from", async () => {
    // Regression (layer-7 security review): a refused attempt left a person row.
    const { db, shop, pkg } = await packageShop();
    await setShopTaxEnabled(db, shop.id, true);
    await db.update(shops).set({ isDemo: false }).where(eq(shops.id, shop.id));
    const { requests, invoicing } = recordingInvoicing();
    const result = await createDiverPackageOrder(
      db,
      {
        shopId: shop.id,
        packageId: pkg.id,
        fullName: "Tia Taxless",
        email: "tia.taxless@example.com",
        lineDescription: "Ten-dive card",
      },
      invoicing,
    );
    expect(result).toEqual({ ok: false, reason: "tax_location_required" });
    expect(requests).toHaveLength(0);
    const [person] = await db
      .select({ id: peopleWithRemoved.id })
      .from(peopleWithRemoved)
      .where(eq(peopleWithRemoved.email, "tia.taxless@example.com"));
    expect(person).toBeUndefined();
  });
});
