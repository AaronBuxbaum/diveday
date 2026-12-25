// @vitest-environment node
import { and, eq } from "drizzle-orm";
import { describe, expect, it, onTestFinished, vi } from "vitest";
import type { AppDb } from "@/db/client";
import { upsertShopStripeAccount } from "@/db/money/stripe-accounts";
import { listUnfinished } from "@/db/platform/unfinished";
import {
  peopleWithRemoved,
  processorErasureObligations,
  shopStripeAccounts,
} from "@/db/schema/index";
import type { CustomerProvider, DeleteCustomerResult } from "@/lib/money/payments/customers";
import { setLogSink } from "@/lib/platform/log";
import { fileScopedShopContext } from "@/test/db";
import { insertPerson, insertShop } from "@/test/rows";
import {
  attemptProcessorErasure,
  attemptProcessorErasures,
  dischargeProcessorErasure,
  MAX_AUTOMATIC_DELETE_ATTEMPTS,
  recordProcessorErasureObligations,
  retryPendingProcessorErasures,
  retryProcessorErasure,
} from "./processor-erasure";

const ctx = fileScopedShopContext();

function providerReturning(result: DeleteCustomerResult): CustomerProvider & {
  deleteCustomer: ReturnType<typeof vi.fn>;
} {
  return { deleteCustomer: vi.fn().mockResolvedValue(result) };
}

const CUSTOMER = (externalId: string, stripeAccountId = "acct_test") => ({
  target: "stripe_customer" as const,
  externalId,
  stripeAccountId,
});
const INVOICE = (externalId: string, stripeAccountId = "acct_test") => ({
  target: "stripe_invoice_snapshot" as const,
  externalId,
  stripeAccountId,
});
const SESSION = (externalId: string, stripeAccountId = "acct_test") => ({
  target: "stripe_checkout_session_snapshot" as const,
  externalId,
  stripeAccountId,
});

async function personIdByName(db: AppDb, shopId: string, fullName: string) {
  const [row] = await db
    .select({ id: peopleWithRemoved.id })
    .from(peopleWithRemoved)
    .where(and(eq(peopleWithRemoved.shopId, shopId), eq(peopleWithRemoved.fullName, fullName)));
  if (!row) throw new Error(`seed person missing: ${fullName}`);
  return row.id;
}

/** Two shops, each on its own Stripe account: a delete goes only to an account still mapped to the obligation's shop. */
async function twoShops() {
  const { db, shop } = ctx;
  const ownerId = await personIdByName(db, shop.id, "Dana Reyes");
  await upsertShopStripeAccount(db, shop.id, "acct_test");
  const otherShop = await insertShop(db, {
    name: "Other Shop",
    slug: "other-shop-processor-erasure",
    timezone: "UTC",
  });
  const otherPerson = await insertPerson(db, otherShop.id, { fullName: "Other Diver" });
  await upsertShopStripeAccount(db, otherShop.id, "acct_other");
  return { db, shop, ownerId, otherShop, otherPerson };
}

async function rowById(db: AppDb, id: string) {
  const [row] = await db
    .select()
    .from(processorErasureObligations)
    .where(eq(processorErasureObligations.id, id));
  return row;
}

describe("recording processor erasure obligations", () => {
  it("raises one row per distinct target and ignores blanks", async () => {
    const { db, shop, ownerId } = await twoShops();
    const raised = await recordProcessorErasureObligations(db, {
      shopId: shop.id,
      personId: ownerId,
      targets: [
        CUSTOMER("cus_a"),
        CUSTOMER("cus_b"),
        CUSTOMER("cus_a"),
        CUSTOMER("  "),
        INVOICE("in_a"),
        // Missing account id: a row with nowhere to send the delete is worse
        // than no row, because it can never be discharged by anything.
        { target: "stripe_customer" as const, externalId: "cus_c", stripeAccountId: "" },
      ],
    });
    expect(raised.map((row) => row.externalId).sort()).toEqual(["cus_a", "cus_b", "in_a"]);
    const owed = await listUnfinished(db, shop.id, "processor_erasure");
    expect(owed.every((row) => row.status === "owed" && row.attempts === 0)).toBe(true);
    // Owed at any age: a cutoff a caller passes cannot hide an erasure promise.
    const anyAge = await listUnfinished(db, shop.id, "processor_erasure", {
      olderThan: new Date(0),
    });
    expect(anyAge).toHaveLength(owed.length);
  });

  it("records nothing when the diver's orders name nothing at all", async () => {
    const { db, shop, ownerId } = await twoShops();
    expect(
      await recordProcessorErasureObligations(db, {
        shopId: shop.id,
        personId: ownerId,
        targets: [],
      }),
    ).toEqual([]);
    expect(await listUnfinished(db, shop.id, "processor_erasure")).toEqual([]);
  });

  it("folds a repeat obligation onto the existing row instead of duplicating the work", async () => {
    const { db, shop, ownerId } = await twoShops();
    await recordProcessorErasureObligations(db, {
      shopId: shop.id,
      personId: ownerId,
      targets: [CUSTOMER("cus_shared")],
    });
    expect(
      await recordProcessorErasureObligations(db, {
        shopId: shop.id,
        personId: ownerId,
        targets: [CUSTOMER("cus_shared")],
      }),
    ).toEqual([]);
    expect(await listUnfinished(db, shop.id, "processor_erasure")).toHaveLength(1);
  });

  // A dropped entry is an erasure Stripe still holds, so the drop is logged: ids, never the handle.
  it("says so when it drops an entry that names no account", async () => {
    const { db, shop, ownerId } = await twoShops();
    const lines: string[] = [];
    setLogSink((line) => lines.push(line));
    try {
      expect(
        await recordProcessorErasureObligations(db, {
          shopId: shop.id,
          personId: ownerId,
          targets: [CUSTOMER("cus_nowhere", " ")],
        }),
      ).toEqual([]);
    } finally {
      setLogSink(null);
    }
    const warned = lines.find((line) => line.includes("processor_erasure_target_dropped"));
    expect(warned).toBeDefined();
    expect(warned).toContain(shop.id);
    expect(warned).toContain(ownerId);
    expect(warned).toContain("stripe_customer");
    expect(warned).not.toContain("cus_nowhere");
  });

  it("keeps one shop's obligations out of another's, even on the same handle", async () => {
    const { db, shop, ownerId, otherShop, otherPerson } = await twoShops();
    await recordProcessorErasureObligations(db, {
      shopId: shop.id,
      personId: ownerId,
      targets: [CUSTOMER("cus_same")],
    });
    await recordProcessorErasureObligations(db, {
      shopId: otherShop.id,
      personId: otherPerson.id,
      targets: [CUSTOMER("cus_same")],
    });

    const mine = await listUnfinished(db, shop.id, "processor_erasure");
    const theirs = await listUnfinished(db, otherShop.id, "processor_erasure");
    expect(mine).toHaveLength(1);
    expect(theirs).toHaveLength(1);
    expect(mine[0]?.id).not.toBe(theirs[0]?.id);
    expect(mine[0]?.shopId).toBe(shop.id);
    expect(theirs[0]?.shopId).toBe(otherShop.id);
  });
});

describe("attempting the Stripe customer delete", () => {
  it("deletes on the order's own connected account and discharges the row", async () => {
    const { db, shop, ownerId } = await twoShops();
    const [obligation] = await recordProcessorErasureObligations(db, {
      shopId: shop.id,
      personId: ownerId,
      targets: [CUSTOMER("cus_1")],
    });
    if (!obligation) throw new Error("obligation missing");
    const provider = providerReturning({ status: "deleted" });

    expect(await attemptProcessorErasure(db, obligation, provider)).toEqual({
      status: "discharged",
    });
    expect(provider.deleteCustomer).toHaveBeenCalledWith(
      "acct_test",
      "cus_1",
      // The row's own id, the step, and the attempt ordinal.
      `${obligation.id}:customer-delete-1`,
    );
    expect(await rowById(db, obligation.id)).toMatchObject({
      status: "discharged",
      attempts: 1,
      lastError: null,
      // Nobody attested this — DiveDay did it.
      dischargedByPersonId: null,
    });
    expect(await listUnfinished(db, shop.id, "processor_erasure")).toEqual([]);
  });

  it("treats an already-deleted customer as discharged", async () => {
    const { db, shop, ownerId } = await twoShops();
    const [obligation] = await recordProcessorErasureObligations(db, {
      shopId: shop.id,
      personId: ownerId,
      targets: [CUSTOMER("cus_gone")],
    });
    if (!obligation) throw new Error("obligation missing");

    expect(
      await attemptProcessorErasure(
        db,
        obligation,
        providerReturning({ status: "already_deleted" }),
      ),
    ).toEqual({ status: "discharged" });
    expect(await rowById(db, obligation.id)).toMatchObject({ status: "discharged" });
  });

  it("leaves a failed delete owed, with the reason on the row", async () => {
    const { db, shop, ownerId } = await twoShops();
    const [obligation] = await recordProcessorErasureObligations(db, {
      shopId: shop.id,
      personId: ownerId,
      targets: [CUSTOMER("cus_broken")],
    });
    if (!obligation) throw new Error("obligation missing");

    expect(
      await attemptProcessorErasure(
        db,
        obligation,
        providerReturning({ status: "failed", error: "HTTP 401: account_invalid" }),
      ),
    ).toEqual({ status: "failed", error: "HTTP 401: account_invalid" });
    expect(await rowById(db, obligation.id)).toMatchObject({
      status: "owed",
      attempts: 1,
      lastError: "HTTP 401: account_invalid",
    });
    expect(await listUnfinished(db, shop.id, "processor_erasure")).toHaveLength(1);
  });

  it("logs a throw by its class, never its message, and moves on (issue #2239)", async () => {
    const { db, shop, ownerId } = await twoShops();
    const obligations = await recordProcessorErasureObligations(db, {
      shopId: shop.id,
      personId: ownerId,
      targets: [CUSTOMER("cus_throws")],
    });
    const provider: CustomerProvider = {
      deleteCustomer: vi.fn().mockRejectedValue(new TypeError("bad row for nora@example.com")),
    };
    const lines: string[] = [];
    setLogSink((line) => lines.push(line));
    const quiet = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      expect(await attemptProcessorErasures(db, obligations, provider)).toEqual({
        discharged: 0,
        stillOwed: 1,
      });
    } finally {
      setLogSink(null);
      quiet.mockRestore();
    }
    const logged = lines.map((line) => JSON.parse(line));
    expect(logged).toContainEqual(
      expect.objectContaining({
        event: "anonymize.processor_erasure_attempt_threw",
        errorCode: "TypeError",
      }),
    );
    expect(lines.join("\n")).not.toContain("nora@example.com");
  });

  it("does not discharge a row when Stripe is not configured at all", async () => {
    const { db, shop, ownerId } = await twoShops();
    const [obligation] = await recordProcessorErasureObligations(db, {
      shopId: shop.id,
      personId: ownerId,
      targets: [CUSTOMER("cus_unreachable")],
    });
    if (!obligation) throw new Error("obligation missing");

    // A deployment with no key has erased nothing at the processor; saying
    // otherwise in a compliance ledger is the failure mode this pins.
    expect(
      await attemptProcessorErasure(
        db,
        obligation,
        providerReturning({ status: "not_configured" }),
      ),
    ).toMatchObject({ status: "failed" });
    expect(await rowById(db, obligation.id)).toMatchObject({
      status: "owed",
      lastError: "stripe not configured",
    });
  });

  it("drains with the deployment's own Stripe, which erases nothing when it has no key", async () => {
    const { db, shop, ownerId } = await twoShops();
    const [obligation] = await recordProcessorErasureObligations(db, {
      shopId: shop.id,
      personId: ownerId,
      targets: [CUSTOMER("cus_no_key")],
    });
    if (!obligation) throw new Error("obligation missing");
    vi.stubEnv("STRIPE_SECRET_KEY", "");
    onTestFinished(() => {
      vi.unstubAllEnvs();
    });
    expect(await retryPendingProcessorErasures(db)).toEqual({ attempted: 1, discharged: 0 });
    expect(await rowById(db, obligation.id)).toMatchObject({
      status: "owed",
      lastError: "stripe not configured",
    });
  });

  it("asks Stripe nothing for a row already discharged", async () => {
    const { db, shop, ownerId } = await twoShops();
    const [obligation] = await recordProcessorErasureObligations(db, {
      shopId: shop.id,
      personId: ownerId,
      targets: [CUSTOMER("cus_done")],
    });
    if (!obligation) throw new Error("obligation missing");
    const provider = providerReturning({ status: "deleted" });
    expect(
      await attemptProcessorErasure(db, { ...obligation, status: "discharged" }, provider),
    ).toEqual({ status: "discharged" });
    expect(provider.deleteCustomer).not.toHaveBeenCalled();
  });

  // Stripe caches an idempotency key's response for 24h, errors included; deletion is idempotent anyway.
  it("uses a fresh idempotency key per attempt, so a retry is not served Stripe's cached failure", async () => {
    const { db, shop, ownerId } = await twoShops();
    const [obligation] = await recordProcessorErasureObligations(db, {
      shopId: shop.id,
      personId: ownerId,
      targets: [CUSTOMER("cus_retry_key")],
    });
    if (!obligation) throw new Error("obligation missing");

    const failing = providerReturning({ status: "failed", error: "HTTP 503" });
    await attemptProcessorErasure(db, obligation, failing);
    const afterFirst = await rowById(db, obligation.id);
    if (!afterFirst) throw new Error("row vanished");
    const succeeding = providerReturning({ status: "deleted" });
    await attemptProcessorErasure(db, afterFirst, succeeding);

    expect(failing.deleteCustomer).toHaveBeenCalledWith(
      "acct_test",
      "cus_retry_key",
      `${obligation.id}:customer-delete-1`,
    );
    expect(succeeding.deleteCustomer).toHaveBeenCalledWith(
      "acct_test",
      "cus_retry_key",
      `${obligation.id}:customer-delete-2`,
    );
  });

  // The delete goes out on the platform key, which can act on every connected account,
  // and a freed account id can later be connected by another shop.
  it("refuses to fire at an account that now belongs to another shop", async () => {
    const { db, shop, ownerId, otherShop } = await twoShops();
    const [obligation] = await recordProcessorErasureObligations(db, {
      shopId: shop.id,
      personId: ownerId,
      targets: [CUSTOMER("cus_moved", "acct_moved")],
    });
    if (!obligation) throw new Error("obligation missing");

    // The account this obligation names is now the *other* shop's.
    await upsertShopStripeAccount(db, otherShop.id, "acct_moved");

    const provider = providerReturning({ status: "deleted" });
    expect(await attemptProcessorErasure(db, obligation, provider)).toMatchObject({
      status: "failed",
    });
    expect(provider.deleteCustomer).not.toHaveBeenCalled();
    // A delete not made can be made later; one made at the wrong tenant cannot be unmade.
    expect(await rowById(db, obligation.id)).toMatchObject({
      status: "owed",
      attempts: 1,
      lastError: "stripe account not owned by this shop",
    });
    expect(await listUnfinished(db, shop.id, "processor_erasure")).toHaveLength(1);
  });

  it("refuses to fire at an account that maps to no shop at all", async () => {
    const { db, shop, ownerId } = await twoShops();
    const [obligation] = await recordProcessorErasureObligations(db, {
      shopId: shop.id,
      personId: ownerId,
      targets: [CUSTOMER("cus_orphan", "acct_never_connected")],
    });
    if (!obligation) throw new Error("obligation missing");

    const provider = providerReturning({ status: "deleted" });
    expect(await attemptProcessorErasure(db, obligation, provider)).toMatchObject({
      status: "failed",
    });
    expect(provider.deleteCustomer).not.toHaveBeenCalled();
    expect(await rowById(db, obligation.id)).toMatchObject({ status: "owed" });
  });

  it("still fires at the shop's own account after that account was disconnected", async () => {
    const { db, shop, ownerId } = await twoShops();
    const [obligation] = await recordProcessorErasureObligations(db, {
      shopId: shop.id,
      personId: ownerId,
      targets: [CUSTOMER("cus_disconnected")],
    });
    if (!obligation) throw new Error("obligation missing");
    // A disconnected account still belongs to this shop, and Stripe may still
    // answer — the ownership proof is about tenancy, not about connectivity.
    await db
      .update(shopStripeAccounts)
      .set({ disconnectedAt: new Date("2026-07-21T00:00:00.000Z") })
      .where(eq(shopStripeAccounts.shopId, shop.id));

    const provider = providerReturning({ status: "deleted" });
    expect(await attemptProcessorErasure(db, obligation, provider)).toEqual({
      status: "discharged",
    });
    expect(provider.deleteCustomer).toHaveBeenCalled();
  });

  it("never calls Stripe for an invoice snapshot — no API reaches it", async () => {
    const { db, shop, ownerId } = await twoShops();
    const [obligation] = await recordProcessorErasureObligations(db, {
      shopId: shop.id,
      personId: ownerId,
      targets: [INVOICE("in_1")],
    });
    if (!obligation) throw new Error("obligation missing");
    const provider = providerReturning({ status: "deleted" });

    expect(await attemptProcessorErasure(db, obligation, provider)).toEqual({ status: "manual" });
    expect(provider.deleteCustomer).not.toHaveBeenCalled();
    expect(await rowById(db, obligation.id)).toMatchObject({ status: "owed", attempts: 0 });
  });

  // Stripe exposes no delete for a Checkout Session, and expiring one rewrites no customer details.
  it("never calls Stripe for a checkout session either — expire is not erase", async () => {
    const { db, shop, ownerId } = await twoShops();
    const [obligation] = await recordProcessorErasureObligations(db, {
      shopId: shop.id,
      personId: ownerId,
      targets: [SESSION("cs_1")],
    });
    if (!obligation) throw new Error("obligation missing");
    const provider = providerReturning({ status: "deleted" });

    expect(await attemptProcessorErasure(db, obligation, provider)).toEqual({ status: "manual" });
    expect(provider.deleteCustomer).not.toHaveBeenCalled();
    expect(await rowById(db, obligation.id)).toMatchObject({ status: "owed", attempts: 0 });
  });
});

describe("retrying an owed delete", () => {
  it("retries one row for the owning shop and discharges it on success", async () => {
    const { db, shop, ownerId } = await twoShops();
    const [obligation] = await recordProcessorErasureObligations(db, {
      shopId: shop.id,
      personId: ownerId,
      targets: [CUSTOMER("cus_retry")],
    });
    if (!obligation) throw new Error("obligation missing");
    await attemptProcessorErasure(
      db,
      obligation,
      providerReturning({ status: "failed", error: "HTTP 503" }),
    );

    const result = await retryProcessorErasure(
      db,
      shop.id,
      obligation.id,
      providerReturning({ status: "deleted" }),
    );
    expect(result).toEqual({ ok: true, outcome: { status: "discharged" } });
    expect(await rowById(db, obligation.id)).toMatchObject({ status: "discharged", attempts: 2 });
  });

  it("refuses another shop's obligation and never calls Stripe for it", async () => {
    const { db, shop, otherShop, otherPerson } = await twoShops();
    const [theirs] = await recordProcessorErasureObligations(db, {
      shopId: otherShop.id,
      personId: otherPerson.id,
      targets: [CUSTOMER("cus_theirs")],
    });
    if (!theirs) throw new Error("obligation missing");
    const provider = providerReturning({ status: "deleted" });

    expect(await retryProcessorErasure(db, shop.id, theirs.id, provider)).toEqual({
      ok: false,
      reason: "not_found",
    });
    expect(provider.deleteCustomer).not.toHaveBeenCalled();
    expect(await listUnfinished(db, otherShop.id, "processor_erasure")).toHaveLength(1);
  });

  it("drains owed deletes across shops on the nightly tick, skipping manual rows", async () => {
    const { db, shop, ownerId, otherShop, otherPerson } = await twoShops();
    await recordProcessorErasureObligations(db, {
      shopId: shop.id,
      personId: ownerId,
      targets: [CUSTOMER("cus_one"), INVOICE("in_one")],
    });
    await recordProcessorErasureObligations(db, {
      shopId: otherShop.id,
      personId: otherPerson.id,
      targets: [CUSTOMER("cus_two", "acct_other")],
    });

    const provider = providerReturning({ status: "deleted" });
    expect(await retryPendingProcessorErasures(db, { provider })).toEqual({
      attempted: 2,
      discharged: 2,
    });
    // The invoice snapshot is untouched: it has no API behind it, so a nightly
    // retry would be a call that can never succeed.
    const stillOwed = await listUnfinished(db, shop.id, "processor_erasure");
    expect(stillOwed.map((row) => row.target)).toEqual(["stripe_invoice_snapshot"]);
  });

  it("keeps draining when one obligation's attempt throws", async () => {
    const { db, shop, ownerId } = await twoShops();
    await recordProcessorErasureObligations(db, {
      shopId: shop.id,
      personId: ownerId,
      targets: [CUSTOMER("cus_throws"), CUSTOMER("cus_fine")],
    });
    const provider: CustomerProvider = {
      deleteCustomer: vi
        .fn()
        .mockRejectedValueOnce(new Error("socket hang up"))
        .mockResolvedValue({ status: "deleted" }),
    };
    expect(await retryPendingProcessorErasures(db, { provider })).toEqual({
      attempted: 2,
      discharged: 1,
    });
  });

  it("leaves a checkout session out of the nightly drain, forever", async () => {
    const { db, shop, ownerId } = await twoShops();
    await recordProcessorErasureObligations(db, {
      shopId: shop.id,
      personId: ownerId,
      targets: [SESSION("cs_nightly"), CUSTOMER("cus_nightly")],
    });

    const provider = providerReturning({ status: "deleted" });
    expect(await retryPendingProcessorErasures(db, { provider })).toEqual({
      attempted: 1,
      discharged: 1,
    });
    expect(provider.deleteCustomer.mock.calls.map((call) => call[1])).toEqual(["cus_nightly"]);
    const stillOwed = await listUnfinished(db, shop.id, "processor_erasure");
    expect(stillOwed.map((row) => row.target)).toEqual(["stripe_checkout_session_snapshot"]);
    expect(stillOwed[0]).toMatchObject({ attempts: 0, lastError: null });
  });

  it("stops retrying a permanently broken delete, but never forgets it", async () => {
    const { db, shop, ownerId } = await twoShops();
    const [obligation] = await recordProcessorErasureObligations(db, {
      shopId: shop.id,
      personId: ownerId,
      targets: [CUSTOMER("cus_hopeless")],
    });
    if (!obligation) throw new Error("obligation missing");
    await db
      .update(processorErasureObligations)
      .set({ attempts: MAX_AUTOMATIC_DELETE_ATTEMPTS, lastError: "HTTP 401: account_invalid" })
      .where(eq(processorErasureObligations.id, obligation.id));

    const provider = providerReturning({ status: "deleted" });
    expect(await retryPendingProcessorErasures(db, { provider })).toEqual({
      attempted: 0,
      discharged: 0,
    });
    expect(provider.deleteCustomer).not.toHaveBeenCalled();
    // Still owed, still visible — the cap stops the nightly call, not the debt.
    expect(await listUnfinished(db, shop.id, "processor_erasure")).toHaveLength(1);
    // And an owner can still drive it by hand.
    expect(
      await retryProcessorErasure(
        db,
        shop.id,
        obligation.id,
        providerReturning({ status: "deleted" }),
      ),
    ).toMatchObject({ ok: true });
  });

  // A capped row stays `owed` forever at the head of this oldest-first scan, so the cap must apply
  // before the LIMIT. `limit: 1` reproduces it with two shops.
  it("does not let capped rows at the head of the queue starve an eligible one behind them", async () => {
    const { db, shop, ownerId, otherShop, otherPerson } = await twoShops();
    const capped = await recordProcessorErasureObligations(db, {
      shopId: shop.id,
      personId: ownerId,
      targets: Array.from({ length: 5 }, (_, i) => CUSTOMER(`cus_capped_${i}`)),
    });
    expect(capped).toHaveLength(5);
    const [eligible] = await recordProcessorErasureObligations(db, {
      shopId: otherShop.id,
      personId: otherPerson.id,
      targets: [CUSTOMER("cus_eligible", "acct_other")],
    });
    if (!eligible) throw new Error("obligation missing");

    await db
      .update(processorErasureObligations)
      .set({
        attempts: MAX_AUTOMATIC_DELETE_ATTEMPTS,
        lastError: "HTTP 401: account_invalid",
        createdAt: new Date("2026-01-01T00:00:00.000Z"),
      })
      .where(eq(processorErasureObligations.shopId, shop.id));
    await db
      .update(processorErasureObligations)
      .set({ createdAt: new Date("2026-06-01T00:00:00.000Z") })
      .where(eq(processorErasureObligations.id, eligible.id));

    const provider = providerReturning({ status: "deleted" });
    expect(await retryPendingProcessorErasures(db, { limit: 1, provider })).toEqual({
      attempted: 1,
      discharged: 1,
    });
    expect(provider.deleteCustomer).toHaveBeenCalledTimes(1);
    expect(provider.deleteCustomer).toHaveBeenCalledWith(
      "acct_other",
      "cus_eligible",
      expect.any(String),
    );
    expect(await rowById(db, eligible.id)).toMatchObject({ status: "discharged" });
    // The capped rows are still owed and still nobody's nightly Stripe call.
    expect(await listUnfinished(db, shop.id, "processor_erasure")).toHaveLength(5);
  });
});

describe("an attestation racing the automatic attempt", () => {
  it("keeps the owner's attestation when Stripe's answer lands after it", async () => {
    const { db, shop, ownerId } = await twoShops();
    const [obligation] = await recordProcessorErasureObligations(db, {
      shopId: shop.id,
      personId: ownerId,
      targets: [CUSTOMER("cus_race")],
    });
    if (!obligation) throw new Error("obligation missing");
    const provider: CustomerProvider = {
      deleteCustomer: vi.fn<CustomerProvider["deleteCustomer"]>(async () => {
        await dischargeProcessorErasure(db, {
          shopId: shop.id,
          obligationId: obligation.id,
          actorPersonId: ownerId,
        });
        return { status: "deleted" } as const;
      }),
    };

    await attemptProcessorErasure(db, obligation, provider);

    expect(await rowById(db, obligation.id)).toMatchObject({
      status: "discharged",
      dischargedByPersonId: ownerId,
      attempts: 0,
    });
  });

  it("does not burn an attempt on a row the owner already closed", async () => {
    const { db, shop, ownerId } = await twoShops();
    const [obligation] = await recordProcessorErasureObligations(db, {
      shopId: shop.id,
      personId: ownerId,
      targets: [CUSTOMER("cus_race2")],
    });
    if (!obligation) throw new Error("obligation missing");
    const provider: CustomerProvider = {
      deleteCustomer: vi.fn<CustomerProvider["deleteCustomer"]>(async () => {
        await dischargeProcessorErasure(db, {
          shopId: shop.id,
          obligationId: obligation.id,
          actorPersonId: ownerId,
        });
        return { status: "failed", error: "boom" };
      }),
    };

    await attemptProcessorErasure(db, obligation, provider);

    expect(await rowById(db, obligation.id)).toMatchObject({
      status: "discharged",
      attempts: 0,
      lastError: null,
    });
  });
});

describe("discharging by attestation", () => {
  it("closes a manual obligation and records who attested it", async () => {
    const { db, shop, ownerId } = await twoShops();
    const [obligation] = await recordProcessorErasureObligations(db, {
      shopId: shop.id,
      personId: ownerId,
      targets: [INVOICE("in_done")],
    });
    if (!obligation) throw new Error("obligation missing");

    expect(
      await dischargeProcessorErasure(db, {
        shopId: shop.id,
        obligationId: obligation.id,
        actorPersonId: ownerId,
      }),
    ).toEqual({ ok: true });
    expect(await listUnfinished(db, shop.id, "processor_erasure")).toEqual([]);
    const row = await rowById(db, obligation.id);
    expect(row).toMatchObject({ status: "discharged", dischargedByPersonId: ownerId });
    expect(row?.dischargedAt).toBeInstanceOf(Date);
  });

  it("refuses a second time — a replayed submit rewrites no attestation", async () => {
    const { db, shop, ownerId } = await twoShops();
    const [obligation] = await recordProcessorErasureObligations(db, {
      shopId: shop.id,
      personId: ownerId,
      targets: [INVOICE("in_twice")],
    });
    if (!obligation) throw new Error("obligation missing");
    await dischargeProcessorErasure(db, {
      shopId: shop.id,
      obligationId: obligation.id,
      actorPersonId: ownerId,
    });
    const afterFirst = await rowById(db, obligation.id);

    expect(
      await dischargeProcessorErasure(db, {
        shopId: shop.id,
        obligationId: obligation.id,
        actorPersonId: ownerId,
      }),
    ).toEqual({ ok: false, reason: "not_found" });
    const afterSecond = await rowById(db, obligation.id);
    expect(afterSecond?.dischargedAt).toEqual(afterFirst?.dischargedAt);
    expect(afterSecond?.dischargedByPersonId).toBe(afterFirst?.dischargedByPersonId);
  });

  it("refuses another shop's obligation, and leaves it standing", async () => {
    const { db, shop, ownerId, otherShop, otherPerson } = await twoShops();
    const [theirs] = await recordProcessorErasureObligations(db, {
      shopId: otherShop.id,
      personId: otherPerson.id,
      targets: [INVOICE("in_theirs")],
    });
    if (!theirs) throw new Error("obligation missing");

    expect(
      await dischargeProcessorErasure(db, {
        shopId: shop.id,
        obligationId: theirs.id,
        actorPersonId: ownerId,
      }),
    ).toEqual({ ok: false, reason: "not_found" });
    expect(await listUnfinished(db, otherShop.id, "processor_erasure")).toHaveLength(1);
  });
});
