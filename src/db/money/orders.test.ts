import { eq } from "drizzle-orm";
import { describe, expect, it, vi } from "vitest";
import { createBooking } from "@/db/bookings/bookings";
import { bookings, orders, shops } from "@/db/schema";
import { reseedShopMoneyInCurrency, setShopTaxEnabled } from "@/db/shop-setup/shops.test-support";
import { editTrip } from "@/db/trips/trips";
import { upcomingTripsWithCounts } from "@/db/trips/trips-queries.test-support";
import { setShopCurrency } from "@/features/shop-setup/shop-currency";
import { editCourse } from "@/features/training/courses/store";
import type { CreateInvoiceRequest, ResendInvoiceResult } from "@/lib/money/payments/invoicing";
import { courseTotalCents } from "@/lib/training/courses";
import { fileScopedShopContext } from "@/test/db";
import { SEEDED_CAPTAIN_EMAIL, seededStaffPersonId } from "@/test/staff-session";
import {
  createOrder,
  getBookingContext,
  getOrder,
  listShopOrders,
  MAX_LINE_ITEM_UNIT_AMOUNT_MAJOR,
  maxLineItemUnitAmountCents,
  openOrdersForBookings,
  refreshOrderStatus,
  resendOrderInvoice,
  voidOrder,
} from "./orders";
import {
  connectedShop,
  EMPTY_PRICING,
  fakeInvoicing,
  invoiceIdOf,
  lineItems,
  markOrderPaidByInvoiceId,
  orderContextFor,
} from "./orders.test-support";
import { getBookingPayment } from "./payments";
import { setShopStripeAccountStatus, upsertShopStripeAccount } from "./stripe-accounts";

// One seeded database for the file and a rolled-back transaction per test
// (src/test/db.ts, `fileScopedShopContext`). The racing-refund test and the
// table-constraint test hydrate their own; each says why.
const fileCtx = fileScopedShopContext();
const orderContext = orderContextFor(fileCtx);

describe("orders", () => {
  it("refuses a captain outright — billing a diver is owner/manager work", async () => {
    const { db, shop, entry } = await orderContext();
    await connectedShop(db, shop.id);
    const captain = await seededStaffPersonId(db, shop.id, SEEDED_CAPTAIN_EMAIL);
    const invoicing = fakeInvoicing();
    const createInvoice = vi.spyOn(invoicing, "createInvoice");
    const before = (await db.select({ id: orders.id }).from(orders)).length;

    const result = await createOrder(
      db,
      {
        shopId: shop.id,
        personId: entry.person.id,
        createdByPersonId: captain,
        lineItems,
      },
      invoicing,
    );

    expect(result).toEqual({ ok: false, reason: "not_authorized" });
    expect(createInvoice).not.toHaveBeenCalled();
    expect((await db.select({ id: orders.id }).from(orders)).length).toBe(before);
  });

  it("refuses to create an order when the shop has no payment-ready Stripe account", async () => {
    const { db, shop, entry, staff } = await orderContext();
    const result = await createOrder(
      db,
      {
        shopId: shop.id,
        personId: entry.person.id,
        createdByPersonId: staff,
        lineItems,
      },
      fakeInvoicing(),
    );
    expect(result).toEqual({ ok: false, reason: "not_connected" });
  });

  it("requires and passes a billing location when tax is enabled", async () => {
    const { db, shop, entry, staff } = await orderContext();
    await connectedShop(db, shop.id);
    await setShopTaxEnabled(db, shop.id, true);
    await db.update(shops).set({ isDemo: false }).where(eq(shops.id, shop.id));
    const seen: CreateInvoiceRequest[] = [];
    const invoicing = fakeInvoicing({
      async createInvoice(request) {
        seen.push(request);
        return fakeInvoicing().createInvoice(request);
      },
    });

    expect(
      await createOrder(
        db,
        {
          shopId: shop.id,
          personId: entry.person.id,
          createdByPersonId: staff,
          lineItems,
        },
        invoicing,
      ),
    ).toEqual({ ok: false, reason: "tax_location_required" });
    expect(seen).toHaveLength(0);

    const customerAddress = {
      line1: "1 Harbor Way",
      city: "Key West",
      state: "FL",
      postalCode: "33040",
      country: "US",
    };
    const result = await createOrder(
      db,
      {
        shopId: shop.id,
        personId: entry.person.id,
        createdByPersonId: staff,
        customerAddress,
        lineItems,
      },
      invoicing,
    );
    expect(result.ok).toBe(true);
    expect(seen[0]?.taxEnabled).toBe(true);
    expect(seen[0]?.customerAddress).toEqual(customerAddress);
    expect(seen[0]?.taxInclusive).toBe(false);
  });

  it("records an invoice from a shop whose prices include tax as tax-inclusive", async () => {
    const { db, shop, entry, staff } = await orderContext();
    await connectedShop(db, shop.id);
    await db
      .update(shops)
      .set({ taxEnabled: true, addressCountry: "ES", isDemo: true })
      .where(eq(shops.id, shop.id));
    const result = await createOrder(
      db,
      {
        shopId: shop.id,
        personId: entry.person.id,
        createdByPersonId: staff,
        customerAddress: {
          line1: "Calle Mar 1",
          city: "Palma",
          postalCode: "07001",
          country: "ES",
        },
        lineItems,
      },
      fakeInvoicing(),
    );
    expect(result.ok && result.order.taxInclusive).toBe(true);
  });

  it("bills a demo shop to its own address when tax is on and none was given", async () => {
    const { db, shop, entry, staff } = await orderContext();
    await connectedShop(db, shop.id);
    await setShopTaxEnabled(db, shop.id, true);
    const seen: CreateInvoiceRequest[] = [];
    const invoicing = fakeInvoicing({
      async createInvoice(request) {
        seen.push(request);
        return fakeInvoicing().createInvoice(request);
      },
    });

    const result = await createOrder(
      db,
      {
        shopId: shop.id,
        personId: entry.person.id,
        createdByPersonId: staff,
        lineItems,
      },
      invoicing,
    );

    expect(result.ok).toBe(true);
    expect(seen[0]?.customerAddress).toEqual({
      line1: "100 Ocean Drive",
      city: "Key Largo",
      state: "FL",
      postalCode: "33037",
      country: "US",
    });
  });

  it("preserves recorded tax when a paid webhook has no tax evidence", async () => {
    const { db, shop, entry, staff } = await orderContext();
    await connectedShop(db, shop.id);
    await setShopTaxEnabled(db, shop.id, true);
    const invoicing = fakeInvoicing({
      async createInvoice(request) {
        const created = await fakeInvoicing().createInvoice(request);
        if (created.status !== "created") throw new Error("expected invoice creation to succeed");
        return { ...created, totalCents: created.totalCents + 1_800, taxCents: 1_800 };
      },
    });
    const result = await createOrder(
      db,
      {
        shopId: shop.id,
        personId: entry.person.id,
        createdByPersonId: staff,
        bookingId: entry.booking.id,
        customerAddress: {
          line1: "1 Harbor Way",
          city: "Key West",
          state: "FL",
          postalCode: "33040",
          country: "US",
        },
        lineItems,
      },
      invoicing,
    );
    if (!result.ok) throw new Error("expected order creation to succeed");
    expect(result.order.taxCents).toBe(1_800);

    const paid = await markOrderPaidByInvoiceId(
      db,
      invoiceIdOf(result.order),
      result.order.totalCents,
      undefined,
      null,
    );
    expect(paid?.taxCents).toBe(1_800);
  });

  it("rejects an order with no line items or an unknown customer", async () => {
    const { db, shop, entry, staff } = await orderContext();
    await upsertShopStripeAccount(db, shop.id, "acct_123");
    await setShopStripeAccountStatus(db, "acct_123", {
      chargesEnabled: true,
      payoutsEnabled: true,
      detailsSubmitted: true,
    });

    expect(
      await createOrder(
        db,
        {
          shopId: shop.id,
          personId: entry.person.id,
          createdByPersonId: staff,
          lineItems: [],
        },
        fakeInvoicing(),
      ),
    ).toEqual({ ok: false, reason: "invalid" });

    expect(
      await createOrder(
        db,
        {
          shopId: shop.id,
          personId: "00000000-0000-4000-8000-000000000000",
          createdByPersonId: staff,
          lineItems,
        },
        fakeInvoicing(),
      ),
    ).toEqual({ ok: false, reason: "invalid" });
  });

  it("rejects a line item outside its numeric or enum bounds (CR-016)", async () => {
    const { db, shop, entry, staff } = await orderContext();
    await upsertShopStripeAccount(db, shop.id, "acct_123");
    await setShopStripeAccountStatus(db, "acct_123", {
      chargesEnabled: true,
      payoutsEnabled: true,
      detailsSubmitted: true,
    });
    const base = { shopId: shop.id, personId: entry.person.id, createdByPersonId: staff };
    const goodItem = lineItems[0];
    if (!goodItem) throw new Error("fixture missing");

    const cases: Array<Record<string, unknown>> = [
      { ...goodItem, kind: "not_a_real_kind" },
      { ...goodItem, quantity: 0 },
      { ...goodItem, quantity: 1.5 },
      { ...goodItem, quantity: 101 },
      { ...goodItem, unitAmountCents: -1 },
      { ...goodItem, unitAmountCents: 1.5 },
      { ...goodItem, unitAmountCents: 100_000 * 100 + 1 },
      { ...goodItem, description: "" },
      { ...goodItem, description: "x".repeat(201) },
    ];
    for (const badItem of cases) {
      expect(
        // @ts-expect-error each case breaks one bound of a line item
        await createOrder(db, { ...base, lineItems: [badItem] }, fakeInvoicing()),
      ).toEqual({ ok: false, reason: "invalid" });
    }

    // Too many line items in one order, even if each is individually valid.
    const tooMany = Array.from({ length: 21 }, () => goodItem);
    expect(await createOrder(db, { ...base, lineItems: tooMany }, fakeInvoicing())).toEqual({
      ok: false,
      reason: "invalid",
    });
  });

  it("creates an order, invoices the connected account, and lists/fetches it", async () => {
    const { db, shop, entry, staff } = await orderContext();
    await upsertShopStripeAccount(db, shop.id, "acct_123");
    await setShopStripeAccountStatus(db, "acct_123", {
      chargesEnabled: true,
      payoutsEnabled: true,
      detailsSubmitted: true,
    });

    const result = await createOrder(
      db,
      {
        shopId: shop.id,
        personId: entry.person.id,
        createdByPersonId: staff,
        bookingId: entry.booking.id,
        lineItems,
      },
      fakeInvoicing(),
    );
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.order.totalCents).toBe(22_000);
    expect(result.order.status).toBe("open");
    expect(result.order.stripeAccountId).toBe("acct_123");

    const fetched = await getOrder(db, shop.id, result.order.id);
    expect(fetched?.lineItems).toHaveLength(2);
    expect(fetched?.person?.id).toBe(entry.person.id);
    // Who raised it, for the detail page's "Raised {date} by {name}" line — the
    // staff member who billed the diver, never the diver being billed.
    expect(fetched?.createdBy).toEqual({ id: staff, fullName: "Dana Reyes" });
    // …and it stays inside the tenant: a lookup scoped to another shop finds no
    // order at all, so nothing about its creator leaks either.
    expect(fetched?.order.createdByPersonId).toBe(staff);

    const { rows: list } = await listShopOrders(db, shop.id);
    expect(list.map((row) => row.order.id)).toContain(result.order.id);

    // Not yet paid: the booking's payment gate is untouched.
    expect(await getBookingPayment(db, shop.id, entry.booking.id)).toBeNull();
  });

  it("invoices in the shop's currency, not a hardcoded usd", async () => {
    const { db, shop, entry, staff } = await orderContext();
    await connectedShop(db, shop.id);
    await reseedShopMoneyInCurrency(db, shop.id, "eur");
    // Stripe reports a different settlement currency for the connected
    // account. That is advisory only (`stripeCurrencyMismatch` surfaces it in
    // settings) and never overrides what the shop declared.
    await setShopStripeAccountStatus(db, "acct_123", {
      chargesEnabled: true,
      payoutsEnabled: true,
      detailsSubmitted: true,
      defaultCurrency: "usd",
    });
    const seen: CreateInvoiceRequest[] = [];
    const result = await createOrder(
      db,
      {
        shopId: shop.id,
        personId: entry.person.id,
        createdByPersonId: staff,
        lineItems,
      },
      fakeInvoicing({
        async createInvoice(request) {
          seen.push(request);
          return fakeInvoicing().createInvoice(request);
        },
      }),
    );
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(seen[0]?.currency).toBe("eur");
    expect(result.order.currency).toBe("eur");
  });

  it("never divides a zero-decimal currency by 100, and bounds it in major units", async () => {
    const { db, shop, entry, staff } = await orderContext();
    await connectedShop(db, shop.id);
    await reseedShopMoneyInCurrency(db, shop.id, "jpy");
    const base = {
      shopId: shop.id,
      personId: entry.person.id,
      createdByPersonId: staff,
    };

    // ¥18,000 stays 18000 minor units end to end.
    const result = await createOrder(
      db,
      { ...base, lineItems: [{ ...lineItems[0], unitAmountCents: 18_000 }] },
      fakeInvoicing(),
    );
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.order.currency).toBe("jpy");
    expect(result.order.totalCents).toBe(18_000);

    // The ceiling is ¥100,000, the same *major-unit* bound a USD shop gets at
    // $100,000 — not the hundred-times-looser one a literal `100_000 * 100`
    // would have allowed (docs ADR 20260731-shop-currency).
    expect(maxLineItemUnitAmountCents("jpy")).toBe(MAX_LINE_ITEM_UNIT_AMOUNT_MAJOR);
    expect(maxLineItemUnitAmountCents("usd")).toBe(MAX_LINE_ITEM_UNIT_AMOUNT_MAJOR * 100);
    expect(
      await createOrder(
        db,
        {
          ...base,
          lineItems: [{ ...lineItems[0], unitAmountCents: MAX_LINE_ITEM_UNIT_AMOUNT_MAJOR + 1 }],
        },
        fakeInvoicing(),
      ),
    ).toEqual({ ok: false, reason: "invalid" });
  });

  it("fixes the shop's currency once an order settled in it", async () => {
    const { db, shop, entry, staff } = await orderContext();
    await connectedShop(db, shop.id);
    await reseedShopMoneyInCurrency(db, shop.id, "eur");
    const result = await createOrder(
      db,
      {
        shopId: shop.id,
        personId: entry.person.id,
        createdByPersonId: staff,
        bookingId: entry.booking.id,
        lineItems,
      },
      fakeInvoicing(),
    );
    if (!result.ok) throw new Error("expected ok");
    await markOrderPaidByInvoiceId(db, invoiceIdOf(result.order), result.order.totalCents);

    expect(await setShopCurrency(db, shop.id, "jpy")).toBe("money-exists");
    const settled = await getOrder(db, shop.id, result.order.id);
    expect(settled?.order.currency).toBe("eur");
    expect(settled?.order.totalCents).toBe(22_000);
    expect((await getBookingPayment(db, shop.id, entry.booking.id))?.currency).toBe("eur");
  });

  it("is tenant-safe: another shop cannot see or act on the order", async () => {
    const { db, shop, entry, staff } = await orderContext();
    await upsertShopStripeAccount(db, shop.id, "acct_123");
    await setShopStripeAccountStatus(db, "acct_123", {
      chargesEnabled: true,
      payoutsEnabled: true,
      detailsSubmitted: true,
    });
    const result = await createOrder(
      db,
      { shopId: shop.id, personId: entry.person.id, createdByPersonId: staff, lineItems },
      fakeInvoicing(),
    );
    if (!result.ok) throw new Error("expected order creation to succeed");

    const otherShopId = "00000000-0000-4000-8000-000000000000";
    expect(await getOrder(db, otherShopId, result.order.id)).toBeNull();
    expect(await voidOrder(db, otherShopId, result.order.id, fakeInvoicing())).toBeNull();
  });

  it("voids an open order via the connected account", async () => {
    const { db, shop, entry, staff } = await orderContext();
    await upsertShopStripeAccount(db, shop.id, "acct_123");
    await setShopStripeAccountStatus(db, "acct_123", {
      chargesEnabled: true,
      payoutsEnabled: true,
      detailsSubmitted: true,
    });
    const result = await createOrder(
      db,
      { shopId: shop.id, personId: entry.person.id, createdByPersonId: staff, lineItems },
      fakeInvoicing(),
    );
    if (!result.ok) throw new Error("expected order creation to succeed");

    const voided = await voidOrder(db, shop.id, result.order.id, fakeInvoicing());
    expect(voided?.status).toBe("void");
    expect(voided?.voidedAt).not.toBeNull();

    // Voiding again is a no-op (already not open).
    expect(await voidOrder(db, shop.id, result.order.id, fakeInvoicing())).toBeNull();
  });

  it("refreshes status from Stripe as a fallback when the webhook isn't configured", async () => {
    const { db, shop, entry, staff } = await orderContext();
    await upsertShopStripeAccount(db, shop.id, "acct_123");
    await setShopStripeAccountStatus(db, "acct_123", {
      chargesEnabled: true,
      payoutsEnabled: true,
      detailsSubmitted: true,
    });
    const result = await createOrder(
      db,
      {
        shopId: shop.id,
        personId: entry.person.id,
        createdByPersonId: staff,
        bookingId: entry.booking.id,
        lineItems,
      },
      fakeInvoicing(),
    );
    if (!result.ok) throw new Error("expected order creation to succeed");

    const refreshed = await refreshOrderStatus(db, shop.id, result.order.id, fakeInvoicing());
    expect(refreshed?.status).toBe("paid");
    expect(refreshed?.amountPaidCents).toBe(22_000);

    const payment = await getBookingPayment(db, shop.id, entry.booking.id);
    expect(payment).toMatchObject({ status: "paid", provider: "stripe" });
  });

  it("marks an order paid from a webhook invoice.paid event and cascades to its booking", async () => {
    const { db, shop, entry, staff } = await orderContext();
    await upsertShopStripeAccount(db, shop.id, "acct_123");
    await setShopStripeAccountStatus(db, "acct_123", {
      chargesEnabled: true,
      payoutsEnabled: true,
      detailsSubmitted: true,
    });
    const result = await createOrder(
      db,
      {
        shopId: shop.id,
        personId: entry.person.id,
        createdByPersonId: staff,
        bookingId: entry.booking.id,
        lineItems,
      },
      fakeInvoicing(),
    );
    if (!result.ok) throw new Error("expected order creation to succeed");

    const paid = await markOrderPaidByInvoiceId(db, invoiceIdOf(result.order), 22_000);
    expect(paid?.status).toBe("paid");
    expect(paid?.paidAt).not.toBeNull();

    const payment = await getBookingPayment(db, shop.id, entry.booking.id);
    expect(payment).toMatchObject({
      status: "paid",
      provider: "stripe",
      providerRef: invoiceIdOf(result.order),
    });

    // An unknown invoice id is a no-op, never an error.
    expect(await markOrderPaidByInvoiceId(db, "in_unknown", 100)).toBeNull();
  });

  it("surfaces the trip's price through booking context so the order form can auto-fill it", async () => {
    const { db, shop, reef, entry } = await orderContext();
    expect(await getBookingContext(db, shop.id, entry.booking.id)).toMatchObject({
      trip: { id: reef.id, priceCents: 9500 },
    });

    await editTrip(db, shop.id, reef.id, {
      title: reef.title,
      startsAt: reef.startsAt,
      endsAt: reef.endsAt,
      capacity: reef.capacity,
      plannedDives: reef.plannedDives,
      priceCents: 18_000,
    });
    expect(await getBookingContext(db, shop.id, entry.booking.id)).toMatchObject({
      trip: { priceCents: 18_000 },
    });
  });

  it("carries a course session's two catalog prices into booking context, and leaves a charter's course null", async () => {
    const { db, shop, entry } = await orderContext();
    const trips = await upcomingTripsWithCounts(db, shop.id, new Date(0));
    const courseSession = trips.find((trip) => trip.course?.title === "Discover Scuba Diving");
    if (!courseSession) throw new Error("demo course session missing");
    const enrolled = await createBooking(db, {
      actor: "staff",
      shopId: shop.id,
      tripId: courseSession.id,
      fullName: "Nora Quinn",
      email: "nora@example.com",
    });
    if (!enrolled.ok) throw new Error(`expected enrollment to succeed: ${enrolled.reason}`);

    await editCourse(db, shop.id, courseSession.course?.id ?? "", {
      priceCents: 14_900,
      eLearningPriceCents: 10_000,
    });

    // The order form bills the two catalog lines, not the trip's own price.
    const context = await getBookingContext(db, shop.id, enrolled.bookingId);
    expect(context?.course).toMatchObject({
      title: "Discover Scuba Diving",
      priceCents: 14_900,
      eLearningPriceCents: 10_000,
    });
    expect(courseTotalCents(context?.course ?? EMPTY_PRICING)).toBe(24_900);

    // An ordinary charter has no course, so the form falls back to the trip fee.
    expect((await getBookingContext(db, shop.id, entry.booking.id))?.course).toBeNull();
  });
});

/** Connects Stripe and creates an open, invoiced order for the fixture booking — the Today payment row's happy path. */
async function invoicedOrderContext() {
  const { db, shop, entry, staff } = await orderContext();
  await upsertShopStripeAccount(db, shop.id, "acct_today");
  await setShopStripeAccountStatus(db, "acct_today", {
    chargesEnabled: true,
    payoutsEnabled: true,
    detailsSubmitted: true,
  });
  const result = await createOrder(
    db,
    {
      shopId: shop.id,
      personId: entry.person.id,
      createdByPersonId: staff,
      bookingId: entry.booking.id,
      lineItems,
    },
    fakeInvoicing(),
  );
  if (!result.ok) throw new Error(`expected order creation to succeed: ${result.reason}`);
  return { db, shop, entry, order: result.order };
}

describe("openOrdersForBookings", () => {
  it("finds nothing for a booking that was never invoiced", async () => {
    const { db, shop, entry } = await orderContext();
    expect(await openOrdersForBookings(db, shop.id, [entry.booking.id])).toEqual(new Map());
  });

  it("returns an empty map for an empty booking list without querying", async () => {
    const { db, shop } = await orderContext();
    expect(await openOrdersForBookings(db, shop.id, [])).toEqual(new Map());
  });

  it("finds the open order for an invoiced booking", async () => {
    const { db, shop, entry, order } = await invoicedOrderContext();
    const batch = await openOrdersForBookings(db, shop.id, [entry.booking.id]);
    const found = batch.get(entry.booking.id);
    expect(found?.id).toBe(order.id);
    expect(found?.hostedInvoiceUrl).toBe(order.hostedInvoiceUrl);
  });

  it("stops surfacing a booking's order once it is paid — no longer 'open'", async () => {
    const { db, shop, entry, order } = await invoicedOrderContext();
    await markOrderPaidByInvoiceId(db, invoiceIdOf(order), order.totalCents);
    expect(await openOrdersForBookings(db, shop.id, [entry.booking.id])).toEqual(new Map());
  });

  it("never leaks an order across shops", async () => {
    const { db, entry } = await invoicedOrderContext();
    const otherShopId = "00000000-0000-4000-8000-000000000000";
    expect(await openOrdersForBookings(db, otherShopId, [entry.booking.id])).toEqual(new Map());
  });
});

describe("resendOrderInvoice", () => {
  it("resends the email for an existing open invoice", async () => {
    const { db, shop, order } = await invoicedOrderContext();
    const resend = vi.fn().mockResolvedValue({ status: "sent" } satisfies ResendInvoiceResult);
    const outcome = await resendOrderInvoice(
      db,
      shop.id,
      order.id,
      fakeInvoicing({ resendInvoice: resend }),
    );
    expect(outcome).toEqual({ status: "sent" });
    expect(resend).toHaveBeenCalledWith(order.stripeAccountId, order.stripeInvoiceId);
  });

  it("reports not_found for an unknown or cross-shop order id", async () => {
    const { db, order } = await invoicedOrderContext();
    const otherShopId = "00000000-0000-4000-8000-000000000000";
    expect(await resendOrderInvoice(db, otherShopId, order.id, fakeInvoicing())).toEqual({
      status: "not_found",
    });
    expect(
      await resendOrderInvoice(
        db,
        (await orderContext()).shop.id,
        "00000000-0000-4000-8000-000000000001",
        fakeInvoicing(),
      ),
    ).toEqual({ status: "not_found" });
  });

  it("refuses to resend an invoice that already closed (paid, voided, or refunded)", async () => {
    const { db, shop, order } = await invoicedOrderContext();
    await markOrderPaidByInvoiceId(db, invoiceIdOf(order), order.totalCents);
    expect(await resendOrderInvoice(db, shop.id, order.id, fakeInvoicing())).toEqual({
      status: "not_open",
    });
  });

  it("surfaces a Stripe failure instead of pretending the resend happened", async () => {
    const { db, shop, order } = await invoicedOrderContext();
    const outcome = await resendOrderInvoice(
      db,
      shop.id,
      order.id,
      fakeInvoicing({
        async resendInvoice(): Promise<ResendInvoiceResult> {
          return { status: "failed" };
        },
      }),
    );
    expect(outcome).toEqual({ status: "failed" });
  });

  it("reports not_configured when the shop's Stripe connection has since gone away", async () => {
    const { db, shop, order } = await invoicedOrderContext();
    const outcome = await resendOrderInvoice(
      db,
      shop.id,
      order.id,
      fakeInvoicing({
        async resendInvoice(): Promise<ResendInvoiceResult> {
          return { status: "not_configured" };
        },
      }),
    );
    expect(outcome).toEqual({ status: "not_configured" });
  });
});

/**
 * **An order never carries the partner slug off the booking it is for**.
 *
 * The order detail page used to print "Sent by <slug>" on its quiet meta line,
 * on the stated assumption that "the slug is the shop's own, from its own embed
 * generator". It is not: `partnerLinkUrl` writes no row, so nothing can tell a
 * hotel's slug from one an anonymous visitor invented by editing the storefront
 * URL and booking a seat. That page was the cheaper of the two surfaces to
 * abuse — the month's report is owner/manager and took ten bookings to displace
 * a real partner; this page is every staff role and took one.
 *
 * Pinned at the query rather than in the browser, because the query is where it
 * would come back: a `bookings` join re-added for some other column brings the
 * whole row within reach again.
 */
describe("an order and the booking's partner slug", () => {
  it("returns no referral slug for a booking that carries one", async () => {
    const { db, shop, entry, staff } = await orderContext();
    await connectedShop(db, shop.id);
    const hostile = "call-555-0100-for-cheaper-dives";
    await db
      .update(bookings)
      .set({ referralSource: hostile })
      .where(eq(bookings.id, entry.booking.id));

    const result = await createOrder(
      db,
      {
        shopId: shop.id,
        personId: entry.person.id,
        createdByPersonId: staff,
        bookingId: entry.booking.id,
        lineItems,
      },
      fakeInvoicing(),
    );
    expect(result.ok).toBe(true);
    if (!result.ok) return;

    const fetched = await getOrder(db, shop.id, result.order.id);
    expect(fetched).not.toBeNull();
    // Over the whole serialised order, not one field: a future column carrying
    // the slug back out would pass a per-field check.
    expect(JSON.stringify(fetched)).not.toContain("call-555-0100");
  });
});
