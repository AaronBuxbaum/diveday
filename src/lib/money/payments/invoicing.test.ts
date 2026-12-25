import { describe, expect, it, vi } from "vitest";
import { invoicingProviderFromEnvironment } from "@/db/money/stripe-providers";
import { record } from "@/test/narrow";
import { stripeResponse } from "@/test/substrate-fixtures/lib/payments/__fixtures__/stripe-response";

/** The `stripe_api.request_threw` lines a case wrote, parsed. */
function threwLines(spy: { mock: { calls: unknown[][] } }): Array<Record<string, unknown>> {
  return spy.mock.calls
    .map((call) => record(JSON.parse(String(call[0]))))
    .filter((line) => line.event === "stripe_api.request_threw");
}

function providerWith(env: Record<string, string | undefined>, fetchImpl: typeof fetch) {
  return invoicingProviderFromEnvironment(env, fetchImpl);
}

const request = {
  stripeAccountId: "acct_123",
  customerEmail: "diver@example.com",
  customerName: "Dana Diver",
  currency: "usd",
  lineItems: [
    { description: "Two-tank charter", quantity: 1, unitAmountCents: 18_000 },
    { description: "Rental gear", quantity: 1, unitAmountCents: 4_000 },
  ],
  idempotencyKey: "intent-1",
};

function sequencedFetch(responses: unknown[]) {
  const fn = vi.fn();
  for (const response of responses) fn.mockResolvedValueOnce(response);
  return fn;
}

function ok(json: unknown) {
  return stripeResponse(json);
}

describe("stripe invoicing provider", () => {
  it("is not_configured without a Stripe key", async () => {
    const provider = providerWith({}, vi.fn());
    expect(await provider.createInvoice(request)).toEqual({ status: "not_configured" });
    expect(await provider.voidInvoice("acct_123", "in_1")).toEqual({ status: "not_configured" });
    expect(await provider.refundInvoice("acct_123", "in_1", "intent-1")).toEqual({
      status: "not_configured",
    });
    expect(await provider.retrieveInvoice("acct_123", "in_1")).toEqual({
      status: "not_configured",
    });
  });

  it("returns the created invoice's hosted URL, PDF, and total", async () => {
    const fetchImpl = sequencedFetch([
      ok({ id: "cus_1" }),
      ok({ id: "ii_1" }),
      ok({ id: "ii_2" }),
      ok({ id: "in_1", status: "draft", total: 22_000 }),
      ok({
        id: "in_1",
        status: "open",
        hosted_invoice_url: "https://invoice.stripe.com/i/acct_123/in_1",
        invoice_pdf: "https://invoice.stripe.com/i/acct_123/in_1/pdf",
        total: 22_000,
      }),
      ok({ id: "in_1", status: "open", total: 22_000 }),
    ]);
    const provider = providerWith({ STRIPE_SECRET_KEY: "sk_test" }, fetchImpl);
    const result = await provider.createInvoice(request);
    expect(result).toEqual({
      status: "created",
      stripeCustomerId: "cus_1",
      stripeInvoiceId: "in_1",
      stripeStatus: "open",
      hostedInvoiceUrl: "https://invoice.stripe.com/i/acct_123/in_1",
      invoicePdfUrl: "https://invoice.stripe.com/i/acct_123/in_1/pdf",
      totalCents: 22_000,
      taxCents: 0,
    });

    // Every call to Stripe carried the connected account header, not the platform.
    for (const call of fetchImpl.mock.calls) {
      expect(call[1].headers).toMatchObject({
        Authorization: "Bearer sk_test",
        "Content-Type": "application/x-www-form-urlencoded",
        "Stripe-Account": "acct_123",
      });
    }
    expect(fetchImpl.mock.calls[0][0]).toBe("https://api.stripe.com/v1/customers");
    expect(fetchImpl.mock.calls[1][0]).toBe("https://api.stripe.com/v1/invoiceitems");
    expect(String(fetchImpl.mock.calls[1][1].body)).not.toContain("tax_behavior");
    expect(fetchImpl.mock.calls[3][0]).toBe("https://api.stripe.com/v1/invoices");
    expect(fetchImpl.mock.calls[4][0]).toBe("https://api.stripe.com/v1/invoices/in_1/finalize");
    expect(fetchImpl.mock.calls[5][0]).toBe("https://api.stripe.com/v1/invoices/in_1/send");

    // Each step of the chain gets its own deterministic, step-scoped key
    // derived from the request's idempotencyKey — a retry of this same
    // attempt replays each step against the object it created the first
    // time, never a second customer/item/invoice (CR-005).
    expect(fetchImpl.mock.calls[0][1].headers["Idempotency-Key"]).toBe("intent-1:customer");
    expect(fetchImpl.mock.calls[1][1].headers["Idempotency-Key"]).toBe("intent-1:item:0");
    expect(fetchImpl.mock.calls[2][1].headers["Idempotency-Key"]).toBe("intent-1:item:1");
    expect(fetchImpl.mock.calls[3][1].headers["Idempotency-Key"]).toBe("intent-1:invoice");
    expect(fetchImpl.mock.calls[4][1].headers["Idempotency-Key"]).toBe("intent-1:finalize");
    expect(fetchImpl.mock.calls[5][1].headers["Idempotency-Key"]).toBe("intent-1:send");
  });

  it("finalizes without asking Stripe to email when the caller says not to", async () => {
    // A diver buying a package online is already on the hosted page; the
    // address came from a public form, so Stripe must not write to it.
    const fetchImpl = sequencedFetch([
      ok({ id: "cus_1" }),
      ok({ id: "ii_1" }),
      ok({ id: "ii_2" }),
      ok({ id: "in_1", status: "draft", total: 22_000 }),
      ok({ id: "in_1", status: "open", hosted_invoice_url: "https://x/in_1", total: 22_000 }),
    ]);
    const provider = providerWith({ STRIPE_SECRET_KEY: "sk_test" }, fetchImpl);
    const result = await provider.createInvoice({ ...request, sendEmail: false });
    expect(result.status).toBe("created");
    expect(fetchImpl).toHaveBeenCalledTimes(5);
    for (const call of fetchImpl.mock.calls) expect(String(call[0])).not.toMatch(/\/send$/);
  });

  it.each([
    [false, "exclusive"],
    [true, "inclusive"],
  ])("sends taxInclusive %s as %s on every invoice item", async (taxInclusive, behavior) => {
    const fetchImpl = sequencedFetch([
      ok({ id: "cus_taxed" }),
      ok({ id: "ii_taxed" }),
      ok({ id: "ii_taxed_2" }),
      ok({ id: "in_taxed", status: "draft", total: 22_000 }),
      ok({
        id: "in_taxed",
        status: "open",
        total: 24_200,
        total_tax_amounts: [{ amount: 2_200 }],
      }),
      ok({ id: "in_taxed", status: "open", total: 24_200 }),
    ]);
    const provider = providerWith({ STRIPE_SECRET_KEY: "sk_test" }, fetchImpl);
    const result = await provider.createInvoice({
      ...request,
      taxEnabled: true,
      taxInclusive,
      customerAddress: {
        line1: "1 Harbor Way",
        city: "Key West",
        state: "FL",
        postalCode: "33040",
        country: "US",
      },
    });

    expect(result).toMatchObject({ status: "created", totalCents: 24_200, taxCents: 2_200 });
    const customerForm = new URLSearchParams(fetchImpl.mock.calls[0][1].body);
    expect(customerForm.get("address[line1]")).toBe("1 Harbor Way");
    expect(customerForm.get("address[city]")).toBe("Key West");
    expect(customerForm.get("address[state]")).toBe("FL");
    expect(customerForm.get("address[postal_code]")).toBe("33040");
    expect(customerForm.get("address[country]")).toBe("US");
    expect(customerForm.get("tax[validate_location]")).toBe("immediately");
    const firstItemForm = new URLSearchParams(fetchImpl.mock.calls[1][1].body);
    const secondItemForm = new URLSearchParams(fetchImpl.mock.calls[2][1].body);
    expect(firstItemForm.get("tax_behavior")).toBe(behavior);
    expect(secondItemForm.get("tax_behavior")).toBe(behavior);
    const invoiceForm = new URLSearchParams(fetchImpl.mock.calls[3][1].body);
    expect(invoiceForm.get("automatic_tax[enabled]")).toBe("true");
  });

  it("refuses tax-enabled invoices without a customer location before calling Stripe", async () => {
    const fetchImpl = vi.fn();
    const provider = providerWith({ STRIPE_SECRET_KEY: "sk_test" }, fetchImpl);

    expect(await provider.createInvoice({ ...request, taxEnabled: true })).toEqual({
      status: "failed",
    });
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it("fails if any step in the chain is not ok", async () => {
    const fetchImpl = sequencedFetch([ok({ id: "cus_1" }), stripeResponse({}, 400)]);
    const provider = providerWith({ STRIPE_SECRET_KEY: "sk_test" }, fetchImpl);
    expect(await provider.createInvoice(request)).toEqual({ status: "failed" });
  });

  it("fails on a network error, and logs the throw", async () => {
    const warned = vi.spyOn(console, "warn").mockImplementation(() => {});
    const fetchImpl = vi.fn().mockRejectedValue(new Error("network"));
    const provider = providerWith({ STRIPE_SECRET_KEY: "sk_test" }, fetchImpl);
    expect(await provider.createInvoice(request)).toEqual({ status: "failed" });
    expect(threwLines(warned)).toEqual([
      expect.objectContaining({ operation: "create_invoice", errorCode: "Error" }),
    ]);
    warned.mockRestore();
  });

  it("is unanswered once the invoice went out, unless Stripe itself refused it", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    const refusal = { error: { type: "invalid_request_error", code: "parameter_invalid" } };
    const cases: Array<[unknown, string]> = [
      [stripeResponse(refusal, 400), "failed"],
      [stripeResponse({}, 502), "unanswered"],
    ];
    for (const [response, status] of cases) {
      const fetchImpl = sequencedFetch([
        ok({ id: "cus_1" }),
        ok({ id: "ii_1" }),
        ok({ id: "ii_2" }),
        response,
      ]);
      const provider = providerWith({ STRIPE_SECRET_KEY: "sk_test" }, fetchImpl);
      expect(await provider.createInvoice(request)).toEqual({ status });
      expect(fetchImpl.mock.calls[3][0]).toBe("https://api.stripe.com/v1/invoices");
    }
    vi.restoreAllMocks();
  });

  it("sends the amount as stored when the invoice names no currency", async () => {
    const fetchImpl = sequencedFetch([
      ok({ id: "in_1", status: "paid", total: 22_000, payment_intent: "pi_1" }),
      ok({ id: "re_1" }),
    ]);
    const provider = providerWith({ STRIPE_SECRET_KEY: "sk_test" }, fetchImpl);
    expect(await provider.refundInvoice("acct_123", "in_1", "intent-4", 5_000)).toMatchObject({
      status: "refunded",
    });
    expect(new URLSearchParams(fetchImpl.mock.calls[1][1].body).get("amount")).toBe("5000");
  });

  it("marks an invoice paid out of band with one key per order and a timeout", async () => {
    const fetchImpl = vi.fn().mockResolvedValue(ok({ id: "in_1", status: "paid" }));
    const provider = providerWith({ STRIPE_SECRET_KEY: "sk_test" }, fetchImpl);
    expect(
      await provider.markInvoicePaidOutOfBand("acct_123", "in_1", "order:o1:paid_out_of_band"),
    ).toEqual({ status: "paid" });
    const [url, init] = fetchImpl.mock.calls[0];
    expect(url).toBe("https://api.stripe.com/v1/invoices/in_1/pay");
    expect(init.body).toBe("paid_out_of_band=true");
    expect(init.headers["Idempotency-Key"]).toBe("order:o1:paid_out_of_band");
    expect(init.headers).toMatchObject({
      Authorization: "Bearer sk_test",
      "Content-Type": "application/x-www-form-urlencoded",
      "Stripe-Account": "acct_123",
    });
    expect(init.signal).toBeInstanceOf(AbortSignal);
  });

  it("tells a refusal Stripe answered from a mark it may have made", async () => {
    const stripeError = { error: { type: "invalid_request_error", code: "invoice_not_open" } };
    const cases: Array<[unknown, string]> = [
      [stripeResponse(stripeError, 400), "refused"],
      [stripeResponse({}, 400), "unknown"],
      [stripeResponse(stripeError, 409), "unknown"],
      [stripeResponse(stripeError, 502), "unknown"],
      [new Response("<html>not json</html>", { status: 400 }), "unknown"],
    ];
    for (const [response, status] of cases) {
      const provider = providerWith(
        { STRIPE_SECRET_KEY: "sk_test" },
        vi.fn().mockResolvedValue(response),
      );
      expect(await provider.markInvoicePaidOutOfBand("acct_123", "in_1", "k")).toEqual({ status });
    }
    const timedOut = providerWith(
      { STRIPE_SECRET_KEY: "sk_test" },
      vi.fn().mockRejectedValue(new DOMException("timed out", "TimeoutError")),
    );
    expect(await timedOut.markInvoicePaidOutOfBand("acct_123", "in_1", "k")).toEqual({
      status: "unknown",
    });
  });

  it("voids an invoice on the connected account", async () => {
    const fetchImpl = vi.fn().mockResolvedValue(ok({ id: "in_1", status: "void" }));
    const provider = providerWith({ STRIPE_SECRET_KEY: "sk_test" }, fetchImpl);
    expect(await provider.voidInvoice("acct_123", "in_1")).toEqual({ status: "voided" });
    expect(fetchImpl.mock.calls[0][0]).toBe("https://api.stripe.com/v1/invoices/in_1/void");
  });

  it("counts an IDR invoice in Stripe's hundredths both ways", async () => {
    const fetchImpl = sequencedFetch([
      ok({ id: "cus_1" }),
      ok({ id: "ii_1" }),
      ok({ id: "in_1", status: "draft", total: 150_000_000, currency: "idr" }),
      ok({ id: "in_1", status: "open", total: 150_000_000, currency: "idr" }),
      ok({ id: "in_1", status: "open", total: 150_000_000, currency: "idr" }),
      ok({
        id: "in_1",
        status: "paid",
        total: 150_000_000,
        currency: "idr",
        payment_intent: "pi_1",
      }),
      ok({ id: "re_1", amount: 50_000_000, currency: "idr" }),
    ]);
    const provider = providerWith({ STRIPE_SECRET_KEY: "sk_test" }, fetchImpl);
    const created = await provider.createInvoice({
      ...request,
      currency: "idr",
      lineItems: [{ description: "Open water course", quantity: 1, unitAmountCents: 1_500_000 }],
    });
    expect(new URLSearchParams(fetchImpl.mock.calls[1][1].body).get("unit_amount")).toBe(
      "150000000",
    );
    expect(created).toMatchObject({ status: "created", totalCents: 1_500_000 });
    expect(await provider.refundInvoice("acct_123", "in_1", "intent-3", 500_000)).toMatchObject({
      status: "refunded",
      amountCents: 500_000,
    });
    expect(new URLSearchParams(fetchImpl.mock.calls[6][1].body).get("amount")).toBe("50000000");
  });

  it("refunds a paid invoice's payment intent on the connected account", async () => {
    const fetchImpl = sequencedFetch([
      ok({ id: "in_1", status: "paid", total: 22_000, payment_intent: "pi_1" }),
      ok({ id: "re_1" }),
    ]);
    const provider = providerWith({ STRIPE_SECRET_KEY: "sk_test" }, fetchImpl);
    expect(await provider.refundInvoice("acct_123", "in_1", "intent-2")).toEqual({
      status: "refunded",
      refundId: "re_1",
    });
    // Deliberately no `expand[]=payment_intent`: Stripe rejects that whole
    // request with `parameter_unknown` on a current account, so asking for it
    // turned every invoiced refund into a bare `failed`.
    expect(fetchImpl.mock.calls[0][0]).toBe("https://api.stripe.com/v1/invoices/in_1");
    expect(fetchImpl.mock.calls[0][1].headers).toMatchObject({
      Authorization: "Bearer sk_test",
      "Content-Type": "application/x-www-form-urlencoded",
      "Stripe-Account": "acct_123",
    });
    expect(fetchImpl.mock.calls[0][1].headers).not.toHaveProperty("Idempotency-Key");
    expect(fetchImpl.mock.calls[1][0]).toBe("https://api.stripe.com/v1/refunds");
    expect(fetchImpl.mock.calls[1][1].body).toContain("payment_intent=pi_1");
    expect(fetchImpl.mock.calls[1][1].headers["Idempotency-Key"]).toBe("intent-2");
  });

  /**
   * The shape a current Stripe account actually returns: the payment moved off
   * the Invoice object into an `invoice_payment` list, and the flat
   * `payment_intent` field is gone. Every hand-written payload in this file
   * predates that move, which is why the suite stayed green while a real
   * invoiced refund answered `not_refundable` and moved no money — the gap
   * TEST-M2's contract fixtures exist to close.
   */
  it("refunds from the invoice-payments list when the flat field is absent", async () => {
    const fetchImpl = sequencedFetch([
      ok({
        id: "in_1",
        status: "paid",
        total: 22_000,
        payments: {
          data: [{ is_default: true, status: "paid", payment: { payment_intent: "pi_9" } }],
        },
      }),
      ok({ id: "re_9" }),
    ]);
    const provider = providerWith({ STRIPE_SECRET_KEY: "sk_test" }, fetchImpl);
    expect(await provider.refundInvoice("acct_123", "in_1", "intent-9")).toEqual({
      status: "refunded",
      refundId: "re_9",
    });
    expect(fetchImpl.mock.calls[1][1].body).toContain("payment_intent=pi_9");
  });

  it("refunds the settled payment, never a failed attempt on the same invoice", async () => {
    const fetchImpl = sequencedFetch([
      ok({
        id: "in_1",
        status: "paid",
        total: 22_000,
        payments: {
          data: [
            { status: "canceled", payment: { payment_intent: "pi_failed" } },
            { status: "paid", payment: { payment_intent: "pi_settled" } },
          ],
        },
      }),
      ok({ id: "re_10" }),
    ]);
    const provider = providerWith({ STRIPE_SECRET_KEY: "sk_test" }, fetchImpl);
    expect(await provider.refundInvoice("acct_123", "in_1", "intent-10")).toEqual({
      status: "refunded",
      refundId: "re_10",
    });
    expect(fetchImpl.mock.calls[1][1].body).toContain("payment_intent=pi_settled");
  });

  it("refunds the paid payment even when the default attempt never settled", async () => {
    const fetchImpl = sequencedFetch([
      ok({
        id: "in_1",
        status: "paid",
        total: 22_000,
        payments: {
          data: [
            { is_default: true, status: "open", payment: { payment_intent: "pi_open_default" } },
            { status: "paid", payment: { payment_intent: "pi_settled" } },
          ],
        },
      }),
      ok({ id: "re_13" }),
    ]);
    const provider = providerWith({ STRIPE_SECRET_KEY: "sk_test" }, fetchImpl);
    await provider.refundInvoice("acct_123", "in_1", "intent-13");
    expect(fetchImpl.mock.calls[1][1].body).toContain("payment_intent=pi_settled");
  });

  it("still refunds an account pinned to the older flat-field shape", async () => {
    const fetchImpl = sequencedFetch([
      ok({ id: "in_1", status: "paid", total: 22_000, payment_intent: { id: "pi_legacy" } }),
      ok({ id: "re_11" }),
    ]);
    const provider = providerWith({ STRIPE_SECRET_KEY: "sk_test" }, fetchImpl);
    expect(await provider.refundInvoice("acct_123", "in_1", "intent-11")).toEqual({
      status: "refunded",
      refundId: "re_11",
    });
    expect(fetchImpl.mock.calls[1][1].body).toContain("payment_intent=pi_legacy");
  });

  // The schemas ask for a non-empty id, not a Stripe-shaped one: the floor is
  // one character, on the invoice, its payment intent bare or expanded, and the refund.
  it.each([
    ["bare", "p"],
    ["expanded", { id: "p" }],
  ])("refunds with one-character ids and a %s payment intent", async (_shape, paymentIntent) => {
    const fetchImpl = sequencedFetch([
      ok({ id: "i", status: "paid", total: 22_000, payment_intent: paymentIntent }),
      ok({ id: "r" }),
    ]);
    const provider = providerWith({ STRIPE_SECRET_KEY: "sk_test" }, fetchImpl);
    expect(await provider.refundInvoice("acct_123", "i", "intent-14")).toEqual({
      status: "refunded",
      refundId: "r",
    });
    expect(fetchImpl.mock.calls[1][1].body).toContain("payment_intent=p");
  });

  // A full refund converts no amount, so the schema alone refuses a currency
  // that is not three letters, before any money moves.
  it.each(["", "us", "usdx"])(
    "refuses an invoice whose currency %j is not three letters",
    async (currency) => {
      const fetchImpl = sequencedFetch([
        ok({ id: "in_1", status: "paid", total: 22_000, currency, payment_intent: "pi_1" }),
        ok({ id: "re_1" }),
      ]);
      const provider = providerWith({ STRIPE_SECRET_KEY: "sk_test" }, fetchImpl);
      expect(await provider.refundInvoice("acct_123", "in_1", "intent-15")).toEqual({
        status: "failed",
      });
      expect(fetchImpl.mock.calls).toHaveLength(1);
    },
  );

  it.each(["", "us", "usdx"])(
    "fails a refund answer whose currency %j is not three letters",
    async (currency) => {
      const fetchImpl = sequencedFetch([
        ok({ id: "in_1", status: "paid", total: 22_000, payment_intent: "pi_1" }),
        ok({ id: "re_1", currency }),
      ]);
      const provider = providerWith({ STRIPE_SECRET_KEY: "sk_test" }, fetchImpl);
      expect(await provider.refundInvoice("acct_123", "in_1", "intent-16")).toEqual({
        status: "failed",
      });
    },
  );

  it("reports not_refundable only when the invoice genuinely carries no payment", async () => {
    const fetchImpl = sequencedFetch([
      ok({ id: "in_1", status: "open", total: 22_000, payments: { data: [] } }),
    ]);
    const provider = providerWith({ STRIPE_SECRET_KEY: "sk_test" }, fetchImpl);
    expect(await provider.refundInvoice("acct_123", "in_1", "intent-12")).toEqual({
      status: "not_refundable",
    });
    expect(fetchImpl.mock.calls).toHaveLength(1);
  });

  it("retrieves current invoice status", async () => {
    const fetchImpl = vi.fn().mockResolvedValue(
      ok({
        id: "in_1",
        status: "paid",
        hosted_invoice_url: "https://invoice.stripe.com/i/acct_123/in_1",
        invoice_pdf: null,
        total: 22_000,
        amount_paid: 22_000,
      }),
    );
    const provider = providerWith({ STRIPE_SECRET_KEY: "sk_test" }, fetchImpl);
    const result = await provider.retrieveInvoice("acct_123", "in_1");
    expect(result).toEqual({
      status: "ok",
      invoice: {
        status: "paid",
        hostedInvoiceUrl: "https://invoice.stripe.com/i/acct_123/in_1",
        invoicePdfUrl: null,
        amountPaidCents: 22_000,
        totalCents: 22_000,
        taxCents: 0,
      },
    });
  });

  it("fails a retrieved invoice that does not say what was paid, rather than reading nothing paid", async () => {
    const fetchImpl = vi
      .fn()
      .mockResolvedValue(ok({ id: "in_1", status: "paid", invoice_pdf: null, total: 22_000 }));
    const provider = providerWith({ STRIPE_SECRET_KEY: "sk_test" }, fetchImpl);
    expect(await provider.retrieveInvoice("acct_123", "in_1")).toEqual({ status: "failed" });
  });
});
