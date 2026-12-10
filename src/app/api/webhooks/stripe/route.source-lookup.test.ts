import { createHmac } from "node:crypto";
import { eq } from "drizzle-orm";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { AppDb } from "@/db/client";
import { nowMs } from "@/lib/time/clock";
import { fileScopedShopContext } from "@/test/db";

const ctx = fileScopedShopContext();

vi.mock("@/db/client", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/db/client")>();
  return { ...actual, getDb: vi.fn() };
});
vi.mock("@/features/platform/sentry-dsn", () => ({
  SENTRY_DSN: "https://key@sentry.invalid/1",
}));
vi.mock("@sentry/nextjs", () => ({ captureException: vi.fn() }));

const { getDb } = await import("@/db/client");
const { stripeWebhookEvents } = await import("@/db/schema");
const { POST } = await import("./route");

const secret = "whsec_lookup";
const ACCOUNT = "acct_lookup";

/** The route's database, noting whether a transaction is open whenever Stripe is asked. */
function watchedDb() {
  const { db } = ctx;
  let open = false;
  const watched = new Proxy(db, {
    get(target, prop) {
      if (prop === "transaction") {
        return (run: (tx: AppDb) => Promise<unknown>) =>
          target.transaction(async (tx) => {
            open = true;
            try {
              return await run(tx as never);
            } finally {
              open = false;
            }
          });
      }
      const value = Reflect.get(target, prop, target);
      return typeof value === "function" ? value.bind(target) : value;
    },
  });
  vi.mocked(getDb).mockResolvedValue(watched as never);
  const askedInTransaction: boolean[] = [];
  const stripe = (answer: () => Response) =>
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => {
        askedInTransaction.push(open);
        return answer();
      }),
    );
  return { db, askedInTransaction, stripe };
}

function deliverRefund(id: string) {
  vi.stubEnv("STRIPE_WEBHOOK_SECRET", secret);
  vi.stubEnv("STRIPE_TEST_WEBHOOK_SECRET", "");
  vi.stubEnv("STRIPE_SECRET_KEY", "sk_live_lookup");
  const payload = JSON.stringify({
    id,
    type: "charge.refunded",
    livemode: true,
    account: ACCOUNT,
    data: {
      object: { id: "ch_lookup", amount_refunded: 500, currency: "usd", payment_intent: "pi_far" },
    },
  });
  const timestamp = Math.floor(nowMs() / 1000);
  const signature = createHmac("sha256", secret).update(`${timestamp}.${payload}`).digest("hex");
  return POST(
    new Request("http://localhost/api/webhooks/stripe", {
      method: "POST",
      headers: { "stripe-signature": `t=${timestamp},v1=${signature}` },
      body: payload,
    }),
  );
}

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

describe("a refund whose payment Stripe must be asked about", () => {
  it("asks Stripe before the claim's transaction opens, never inside it", async () => {
    const { askedInTransaction, stripe } = watchedDb();
    stripe(() => new Response(JSON.stringify({ data: [] })));
    expect((await deliverRefund("evt_lookup_ok")).status).toBe(200);
    expect(askedInTransaction).toEqual([false, false]);
  });

  it("answers 5xx and leaves no claim behind when Stripe cannot answer", async () => {
    const { db, askedInTransaction, stripe } = watchedDb();
    stripe(() => new Response(JSON.stringify({ error: { type: "api_error" } }), { status: 500 }));
    expect((await deliverRefund("evt_lookup_down")).status).toBe(500);
    expect(askedInTransaction).not.toHaveLength(0);
    expect(askedInTransaction).not.toContain(true);
    const claims = await db
      .select({ claimedAt: stripeWebhookEvents.claimedAt })
      .from(stripeWebhookEvents)
      .where(eq(stripeWebhookEvents.id, "evt_lookup_down"));
    expect(claims).toEqual([{ claimedAt: null }]);
  });
});
