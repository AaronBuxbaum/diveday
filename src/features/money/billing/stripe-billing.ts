import { createHash } from "node:crypto";
import { z } from "zod";
import { isTodaysPrice, type PlanTerms } from "@/lib/money/billing/pricing-plans";
import { isShopCurrency, type ShopCurrency } from "@/lib/money/money";
import { fromStripeAmount, toStripeAmount } from "@/lib/money/payments/stripe-amounts";
import {
  stripeAnsweredStatus,
  stripeErrorTokens,
  stripeRequest,
} from "@/lib/money/payments/stripe-client";
import { type Environment, liveEnvironment } from "@/lib/platform/env";
import { monthlyFeeIn } from "./base-fee";

/**
 * The money a shop pays DiveDay, on DiveDay's own Stripe account (ADR 20261007-subscription-billing).
 * It never shares a key with Connect: `BILLING_STRIPE_*` here, `STRIPE_*` there.
 */

/** In the shared `stripe_webhook_events` ledger, so neither endpoint can swallow the other's delivery. */
export const BILLING_LEDGER_PREFIX = "billing:";

type Fetch = typeof fetch;

export type BillingConfig = {
  secretKey: string;
  webhookSecret: string;
  /**
   * Today's flat monthly price (`price_…`). Its product is also what every
   * other monthly fee is sold on (ADR 20261108-configured-pricing).
   */
  priceId: string;
};

const billingConfigSchema = z.object({
  secretKey: z
    .string()
    .trim()
    .regex(/^(sk|rk)_(live|test)_\S+$/),
  webhookSecret: z
    .string()
    .trim()
    .regex(/^whsec_\S+$/),
  priceId: z
    .string()
    .trim()
    .regex(/^price_\S+$/),
});

/**
 * All three values or null: a key without the webhook secret would sell a subscription whose state
 * never reaches this database. A malformed value counts as absent.
 */
export function billingConfigFromEnvironment(
  env: Environment = liveEnvironment(),
): BillingConfig | null {
  const parsed = billingConfigSchema.safeParse({
    secretKey: env.BILLING_STRIPE_SECRET_KEY,
    webhookSecret: env.BILLING_STRIPE_WEBHOOK_SECRET,
    priceId: env.BILLING_STRIPE_PRICE_ID,
  });
  if (!parsed.success) return null;
  // The Connect key pasted into the billing slot counts as not configured.
  if (parsed.data.secretKey === env.STRIPE_SECRET_KEY?.trim()) return null;
  return parsed.data;
}

/**
 * One meter, a metered price per currency at one Stripe minor unit a unit: changing the rate needs
 * no Stripe change (ADR 20261108-configured-pricing, H-20261220-percent-fee-in-shop-currency).
 */
export type PercentBillingConfig = {
  meterEventName: string;
  priceIds: Partial<Record<ShopCurrency, string>>;
};

const meterEventSchema = z
  .string()
  .trim()
  .regex(/^[A-Za-z0-9_.-]{1,100}$/);
const priceIdSchema = z
  .string()
  .trim()
  .regex(/^price_\S+$/);
const currencyPriceSchema = z
  .string()
  .trim()
  .transform((pair) => pair.split(":"))
  .pipe(z.tuple([z.string(), priceIdSchema]))
  .transform(([code, priceId]) => ({ currency: code.toLowerCase(), priceId }))
  .refine(
    (pair): pair is { currency: ShopCurrency; priceId: string } =>
      isShopCurrency(pair.currency) && pair.currency !== "usd",
  );

function nonDollarPrices(list = ""): Partial<Record<ShopCurrency, string>> {
  const pairs = list
    .split(",")
    .filter((pair) => pair.trim() !== "")
    .map((pair) => currencyPriceSchema.safeParse(pair))
    .flatMap((parsed) => (parsed.success ? [parsed.data] : []));
  const prices: Partial<Record<ShopCurrency, string>> = {};
  for (const { currency, priceId } of pairs) {
    if (pairs.filter((pair) => pair.currency === currency).length > 1) continue;
    prices[currency] = priceId;
  }
  return prices;
}

export function percentBillingFromEnvironment(
  env: Environment = liveEnvironment(),
): PercentBillingConfig | null {
  const meter = meterEventSchema.safeParse(env.BILLING_STRIPE_PERCENT_METER_EVENT);
  if (!meter.success) return null;
  const usd = priceIdSchema.safeParse(env.BILLING_STRIPE_PERCENT_PRICE_ID);
  const priceIds = {
    ...(usd.success ? { usd: usd.data } : {}),
    ...nonDollarPrices(env.BILLING_STRIPE_PERCENT_PRICE_IDS),
  };
  return Object.keys(priceIds).length > 0 ? { meterEventName: meter.data, priceIds } : null;
}

export function percentPriceFor(
  percent: PercentBillingConfig | null,
  currency: string,
): string | null {
  if (!percent || !isShopCurrency(currency)) return null;
  const { [currency]: priceId = null } = percent.priceIds;
  return priceId;
}

/** One Checkout line: a price Stripe already holds, or a monthly amount on the plan's product. */
export type CheckoutLine =
  | { kind: "price"; priceId: string; metered: boolean }
  | { kind: "monthly_amount"; unitAmountCents: number };

export type CheckoutSale = { currency: ShopCurrency; lines: CheckoutLine[] };

/** The flat plan sells in dollars, the percent plan and its base fee in the shop's currency (H-20261223-base-fee-per-currency). */
export function checkoutSale(
  terms: PlanTerms,
  config: BillingConfig,
  percent: PercentBillingConfig | null,
  shopCurrency: ShopCurrency,
): CheckoutSale | null {
  const fee = monthlyFeeIn(terms, shopCurrency);
  const monthly: CheckoutLine = { kind: "monthly_amount", unitAmountCents: fee.minorUnits };
  if (terms.plan === "flat_monthly") {
    return {
      currency: fee.currency,
      lines: isTodaysPrice(terms)
        ? [{ kind: "price", priceId: config.priceId, metered: false }]
        : [monthly],
    };
  }
  const priceId = percentPriceFor(percent, shopCurrency);
  if (!priceId) return null;
  const metered: CheckoutLine = { kind: "price", priceId, metered: true };
  return {
    currency: fee.currency,
    lines: fee.minorUnits > 0 ? [monthly, metered] : [metered],
  };
}

/** Which Stripe mode the configured key acts in — what a verified event's `livemode` must match. */
export function billingKeyIsLive(config: BillingConfig): boolean {
  return /^(sk|rk)_live_/.test(config.secretKey);
}

/** Stripe Checkout's `trial_end` must sit at least 48 hours out; charging at once would take free days' money. */
export const CHECKOUT_MIN_TRIAL_MS = 48 * 60 * 60 * 1000 + 5 * 60 * 1000;

type CheckoutRequest = {
  shopId: string;
  lines: readonly CheckoutLine[];
  currency: ShopCurrency;
  customerId: string;
  successUrl: string;
  cancelUrl: string;
  /** When the first charge should land; null charges at once. */
  firstChargeAt: Date | null;
  now: Date;
  /** Part of the idempotency key: a press after a settled session is a new request, a retry is not. */
  replaces: string | null;
};

type BillingCallResult<T> = { status: "ok"; value: T } | { status: "failed" };

const idResponse = z.object({ id: z.string().min(1) });
/** Only an https redirect is followed; the host is not pinned, since Stripe can serve a custom domain. */
const checkoutResponse = z.object({ id: z.string().min(1) });
const checkoutStatusResponse = z.object({ status: z.enum(["open", "complete", "expired"]) });
const urlResponse = z.object({
  url: z
    .string()
    .url()
    .refine((value) => URL.canParse(value) && new URL(value).protocol === "https:"),
});

export function checkoutTrialEnd(firstChargeAt: Date | null, now: Date): number | null {
  if (!firstChargeAt || firstChargeAt.getTime() <= now.getTime()) return null;
  const earliest = now.getTime() + CHECKOUT_MIN_TRIAL_MS;
  return Math.ceil(Math.max(firstChargeAt.getTime(), earliest) / 1000);
}

export interface BillingProvider {
  /** Minted before Checkout: the webhook resolves a shop by customer id and nothing else. */
  createCustomer(input: {
    shopId: string;
    shopName: string;
    email: string | null;
  }): Promise<BillingCallResult<string>>;
  createCheckoutSession(
    input: CheckoutRequest,
  ): Promise<BillingCallResult<{ id: string; url: string }>>;
  /** Expires the last session if open; `completed` means a subscription is on its way by webhook. */
  settleCheckoutSession(sessionId: string): Promise<BillingCallResult<"cleared" | "completed">>;
  /** With `cancelSubscriptionId` the portal opens on its cancel confirmation. */
  createPortalSession(input: {
    customerId: string;
    returnUrl: string;
    cancelSubscriptionId?: string;
  }): Promise<BillingCallResult<string>>;
  /** `identifier` makes it once-only at Stripe as well as in the statement row. */
  reportMeterEvent(input: {
    eventName: string;
    customerId: string;
    valueCents: number;
    currency: ShopCurrency;
    identifier: string;
    timestamp: Date;
  }): Promise<BillingCallResult<"reported" | "already_reported">>;
  /** In the currency's minor units: how the close learns whether a lost report reached Stripe past the 24-hour identifier window. */
  meterValueReported(input: {
    priceId: string;
    currency: ShopCurrency;
    customerId: string;
    from: Date;
    to: Date;
  }): Promise<BillingCallResult<number>>;
  /** With the subscription ended, an invoice item tagged with the statement's identifier, once-only by that tag. */
  invoiceFinalMonth(input: {
    customerId: string;
    amountCents: number;
    currency: ShopCurrency;
    identifier: string;
    /** `yyyy-mm`, for the line's description. */
    month: string;
  }): Promise<BillingCallResult<"invoiced" | "already_invoiced">>;
}

const priceProductResponse = z.object({
  product: z.union([z.string().min(1), z.object({ id: z.string().min(1) })]),
});
const priceMeterResponse = z.object({ recurring: z.object({ meter: z.string().min(1) }) });
const meterSummariesResponse = z.object({
  data: z.array(z.object({ aggregated_value: z.number().finite() })),
});
const invoiceItemsResponse = z.object({
  has_more: z.boolean().optional(),
  data: z.array(
    z.object({
      id: z.string().min(1),
      invoice: z.union([z.string(), z.object({ id: z.string() })]).nullable(),
      metadata: z.record(z.string(), z.string()).nullable().optional(),
    }),
  ),
});
/** The statement tag on a final month's invoice item: its meter identifier. */
const FINAL_MONTH_TAG = "diveday_statement";
/** How far back a final month's item is looked for: 500 items on one customer. */
const MAX_INVOICE_ITEM_PAGES = 5;

/** Each configured price's product, read once per process: it never changes under a price id. */
const productOfPrice = new Map<string, string>();

function billingCalls(config: BillingConfig, fetchImpl: Fetch) {
  async function call(
    method: "GET" | "POST",
    path: string,
    body?: URLSearchParams,
    idempotencyKey?: string,
  ): Promise<unknown | null> {
    try {
      return await stripeRequest(config.secretKey, fetchImpl, {
        method,
        path: `/v1/${path}`,
        ...(body ? { params: body } : {}),
        ...(idempotencyKey ? { idempotencyKey } : {}),
      });
    } catch {
      return null;
    }
  }
  const post = (path: string, body: URLSearchParams, idempotencyKey?: string) =>
    call("POST", path, body, idempotencyKey);
  return { call, post };
}

type BillingCalls = ReturnType<typeof billingCalls>;

/** The product behind the configured flat price: what a `price_data` line sells. */
async function productOf(calls: BillingCalls, priceId: string): Promise<string | null> {
  const known = productOfPrice.get(priceId);
  if (known) return known;
  const parsed = priceProductResponse.safeParse(
    await calls.call("GET", `prices/${encodeURIComponent(priceId)}`),
  );
  if (!parsed.success) return null;
  const product =
    typeof parsed.data.product === "string" ? parsed.data.product : parsed.data.product.id;
  productOfPrice.set(priceId, product);
  return product;
}

function subscriptionCalls(
  config: BillingConfig,
  calls: BillingCalls,
): Pick<
  BillingProvider,
  "createCustomer" | "createCheckoutSession" | "settleCheckoutSession" | "createPortalSession"
> {
  const { call, post } = calls;
  return {
    async createCustomer({ shopId, shopName, email }) {
      const body = new URLSearchParams({ name: shopName, "metadata[shop_id]": shopId });
      if (email) body.set("email", email);
      // Keyed by what is sent too: a changed name within Stripe's 24-hour window is not a reused key.
      const parameters = createHash("sha256").update(body.toString()).digest("hex").slice(0, 16);
      const parsed = idResponse.safeParse(
        await post("customers", body, `diveday-billing-customer-${shopId}-${parameters}`),
      );
      return parsed.success ? { status: "ok", value: parsed.data.id } : { status: "failed" };
    },

    async createCheckoutSession({
      shopId,
      lines,
      currency,
      customerId,
      successUrl,
      cancelUrl,
      firstChargeAt,
      now,
      replaces,
    }) {
      const body = new URLSearchParams({
        mode: "subscription",
        customer: customerId,
        client_reference_id: shopId,
        "subscription_data[metadata][shop_id]": shopId,
        success_url: successUrl,
        cancel_url: cancelUrl,
        currency,
      });
      if (lines.length === 0) return { status: "failed" };
      for (const [index, line] of lines.entries()) {
        const at = `line_items[${index}]`;
        if (line.kind === "price") {
          body.set(`${at}[price]`, line.priceId);
          // A metered price takes no quantity: Stripe counts it from the meter.
          if (!line.metered) body.set(`${at}[quantity]`, "1");
          continue;
        }
        const product = await productOf(calls, config.priceId);
        if (!product) return { status: "failed" };
        body.set(`${at}[price_data][currency]`, currency);
        body.set(`${at}[price_data][product]`, product);
        body.set(
          `${at}[price_data][unit_amount]`,
          String(toStripeAmount(line.unitAmountCents, currency)),
        );
        body.set(`${at}[price_data][recurring][interval]`, "month");
        body.set(`${at}[quantity]`, "1");
      }
      const trialEnd = checkoutTrialEnd(firstChargeAt, now);
      if (trialEnd !== null) body.set("subscription_data[trial_end]", String(trialEnd));
      // A retried press gets Stripe's first session back; the replaced id keeps a fresh press from
      // replaying the session it just expired.
      const parameters = createHash("sha256")
        .update(`${replaces ?? "none"}\n${body.toString()}`)
        .digest("hex")
        .slice(0, 16);
      const answer = await post(
        "checkout/sessions",
        body,
        `diveday-billing-checkout-${shopId}-${parameters}`,
      );
      const id = checkoutResponse.safeParse(answer);
      const url = urlResponse.safeParse(answer);
      return id.success && url.success
        ? { status: "ok", value: { id: id.data.id, url: url.data.url } }
        : { status: "failed" };
    },

    async settleCheckoutSession(sessionId) {
      const path = `checkout/sessions/${encodeURIComponent(sessionId)}`;
      const current = checkoutStatusResponse.safeParse(await call("GET", path));
      if (!current.success) return { status: "failed" };
      if (current.data.status === "complete") return { status: "ok", value: "completed" };
      if (current.data.status === "expired") return { status: "ok", value: "cleared" };
      const expired = checkoutStatusResponse.safeParse(
        await post(`${path}/expire`, new URLSearchParams()),
      );
      if (expired.success && expired.data.status === "expired") {
        return { status: "ok", value: "cleared" };
      }
      // The expire lost a race with the owner finishing payment in the other tab.
      const settled = checkoutStatusResponse.safeParse(await call("GET", path));
      return settled.success && settled.data.status === "complete"
        ? { status: "ok", value: "completed" }
        : { status: "failed" };
    },

    async createPortalSession({ customerId, returnUrl, cancelSubscriptionId }) {
      const body = new URLSearchParams({ customer: customerId, return_url: returnUrl });
      if (cancelSubscriptionId) {
        body.set("flow_data[type]", "subscription_cancel");
        body.set("flow_data[subscription_cancel][subscription]", cancelSubscriptionId);
        body.set("flow_data[after_completion][type]", "redirect");
        body.set("flow_data[after_completion][redirect][return_url]", returnUrl);
      }
      const parsed = urlResponse.safeParse(await post("billing_portal/sessions", body));
      return parsed.success ? { status: "ok", value: parsed.data.url } : { status: "failed" };
    },
  };
}

function usageCalls(
  config: BillingConfig,
  fetchImpl: Fetch,
  { call, post }: BillingCalls,
): Pick<BillingProvider, "reportMeterEvent" | "meterValueReported" | "invoiceFinalMonth"> {
  return {
    async reportMeterEvent({ eventName, customerId, valueCents, currency, identifier, timestamp }) {
      if (!Number.isSafeInteger(valueCents) || valueCents < 0) return { status: "failed" };
      const body = new URLSearchParams({
        event_name: eventName,
        "payload[stripe_customer_id]": customerId,
        "payload[value]": String(toStripeAmount(valueCents, currency)),
        identifier,
        timestamp: String(Math.floor(timestamp.getTime() / 1000)),
      });
      try {
        await stripeRequest(config.secretKey, fetchImpl, {
          method: "POST",
          path: "/v1/billing/meter_events",
          params: body,
          idempotencyKey: identifier,
        });
        return { status: "ok", value: "reported" };
      } catch (error) {
        // This v1 endpoint documents no duplicate code, so past 24 hours the close asks the meter first.
        return stripeAnsweredStatus(error) !== null &&
          stripeErrorTokens(error).code === "duplicate_meter_event"
          ? { status: "ok", value: "already_reported" }
          : { status: "failed" };
      }
    },

    async meterValueReported({ priceId, currency, customerId, from, to }) {
      const price = priceMeterResponse.safeParse(
        await call("GET", `prices/${encodeURIComponent(priceId)}`),
      );
      if (!price.success) return { status: "failed" };
      const query = new URLSearchParams({
        customer: customerId,
        start_time: String(Math.floor(from.getTime() / 1000)),
        end_time: String(Math.floor(to.getTime() / 1000)),
      });
      const summaries = meterSummariesResponse.safeParse(
        await call(
          "GET",
          `billing/meters/${encodeURIComponent(price.data.recurring.meter)}/event_summaries?${query}`,
        ),
      );
      if (!summaries.success) return { status: "failed" };
      const total = summaries.data.data.reduce((sum, row) => sum + row.aggregated_value, 0);
      return { status: "ok", value: fromStripeAmount(total, currency) };
    },

    async invoiceFinalMonth({ customerId, amountCents, currency, identifier, month }) {
      if (!Number.isSafeInteger(amountCents) || amountCents <= 0) return { status: "failed" };
      // Newest first, a page of 100 at a time: an item past the first page is
      // still this month's, and missing it would raise a second one.
      let tagged: z.infer<typeof invoiceItemsResponse>["data"][number] | undefined;
      let startingAfter: string | null = null;
      for (let page = 0; page < MAX_INVOICE_ITEM_PAGES && !tagged; page += 1) {
        const query = new URLSearchParams({ customer: customerId, limit: "100" });
        if (startingAfter) query.set("starting_after", startingAfter);
        const listed = invoiceItemsResponse.safeParse(await call("GET", `invoiceitems?${query}`));
        if (!listed.success) return { status: "failed" };
        tagged = listed.data.data.find((item) => item.metadata?.[FINAL_MONTH_TAG] === identifier);
        startingAfter = listed.data.data.at(-1)?.id ?? null;
        if (!listed.data.has_more || !startingAfter) break;
      }
      if (tagged?.invoice) return { status: "ok", value: "already_invoiced" };
      if (!tagged) {
        const item = idResponse.safeParse(
          await post(
            "invoiceitems",
            new URLSearchParams({
              customer: customerId,
              amount: String(toStripeAmount(amountCents, currency)),
              currency,
              description: `DiveDay fee, ${month}`,
              [`metadata[${FINAL_MONTH_TAG}]`]: identifier,
            }),
            `${identifier}-item`,
          ),
        );
        if (!item.success) return { status: "failed" };
      }
      const invoice = idResponse.safeParse(
        await post(
          "invoices",
          new URLSearchParams({
            customer: customerId,
            collection_method: "send_invoice",
            days_until_due: "14",
            pending_invoice_items_behavior: "include",
            auto_advance: "true",
            [`metadata[${FINAL_MONTH_TAG}]`]: identifier,
          }),
          `${identifier}-invoice`,
        ),
      );
      return invoice.success ? { status: "ok", value: "invoiced" } : { status: "failed" };
    },
  };
}

export function stripeBillingProvider(config: BillingConfig, fetchImpl: Fetch): BillingProvider {
  const calls = billingCalls(config, fetchImpl);
  return { ...subscriptionCalls(config, calls), ...usageCalls(config, fetchImpl, calls) };
}

/** The configured provider, or null when billing is not turned on. */
export function billingProviderFromEnvironment(
  env: Environment = liveEnvironment(),
  fetchImpl: Fetch = fetch,
): BillingProvider | null {
  const config = billingConfigFromEnvironment(env);
  return config ? stripeBillingProvider(config, fetchImpl) : null;
}
