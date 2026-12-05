import { readFileSync } from "node:fs";
import path from "node:path";
import { eq } from "drizzle-orm";
import { describe, expect, it, vi } from "vitest";
import type { AppDb } from "@/db/client";
import { integrationDeliveries, orders, shopIntegrations } from "@/db/schema";
import { enqueueOrderIntegrationEvent } from "@/db/shop-setup/integration-events";
import { nowDate, nowMs } from "@/lib/time/clock";
import { fileScopedShopContext, seededShopContext } from "@/test/db";
import { responseJsonWithinDeadline, untilAborted } from "./delivery-deadline";
import { dispatchDueIntegrationDeliveries, INTEGRATIONS_CRON_CRONTAB } from "./dispatcher";
import { recordShopIntegration } from "./store";

// One seeded database for the file and a rolled-back transaction per test
// (src/test/db.ts, `fileScopedShopContext`). The overlapping-passes race
// hydrates its own, so the two passes are not interleaved savepoints of one
// transaction.
const historyCtx = fileScopedShopContext({ history: true });

const HOOK = "https://hooks.zapier.com/hooks/catch/123456/abcdef";

function jsonResponse(status: number) {
  return new Response(status === 204 ? null : "{}", { status });
}

async function connectZapier(db: AppDb, shopId: string) {
  return recordShopIntegration(db, {
    shopId,
    provider: "zapier",
    credentials: { webhookUrl: HOOK },
    settings: { eventTypes: ["order.paid"] },
  });
}

/** A real seeded order, so the payload is the one production would build. */
async function queueOrderPaid(db: AppDb, shopId: string, key: string, dueAtMs?: number) {
  const [order] = await db.select().from(orders).where(eq(orders.shopId, shopId)).limit(1);
  if (!order) throw new Error("expected a seeded order");
  const event = await enqueueOrderIntegrationEvent(db, {
    shopId,
    orderId: order.id,
    eventType: "order.paid",
    idempotencyKey: key,
  });
  if (!event) throw new Error("expected an enqueued event");
  // `next_attempt_at` is stamped by Postgres' clock, which `DIVEDAY_CLOCK` does
  // not freeze — so a freshly queued row is due in the *future* as far as the
  // dispatcher's own `nowDate()` is concerned, and nothing would ever be
  // scanned. See the `dbNow` docblock in src/test/db.ts for the general shape
  // of this trap. Stamping it against the application clock is the fix, not a
  // sleep: the comparison is then exact.
  const [delivery] = await db
    .update(integrationDeliveries)
    .set({ nextAttemptAt: new Date(dueAtMs ?? nowMs() - 1_000) })
    .where(eq(integrationDeliveries.eventId, event.id))
    .returning();
  if (!delivery) throw new Error("expected a queued delivery");
  return { order, event, delivery };
}

/**
 * Issue #1020: `dispatchDueIntegrationDeliveries` takes an injectable
 * `fetchImpl` specifically so it can be driven from a test, and nothing did.
 * The claim-then-deliver race, the retryable/non-retryable split, the attempt
 * ceiling and the healthy/errored flip were all uncovered.
 */
describe("dispatchDueIntegrationDeliveries", () => {
  it("does not start a fetch when its delivery signal is already aborted", async () => {
    const controller = new AbortController();
    controller.abort();
    const fetchImpl = vi.fn(async () => jsonResponse(200));

    await expect(untilAborted(() => fetchImpl(), controller.signal)).rejects.toThrow(
      "Integration delivery deadline exceeded",
    );
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it("observes a late rejection after abort has settled a pending provider operation", async () => {
    const controller = new AbortController();
    let rejectLate: ((error: Error) => void) | undefined;
    const operation = untilAborted(
      () =>
        new Promise<unknown>((_resolve, reject) => {
          rejectLate = reject;
        }),
      controller.signal,
    );

    controller.abort();
    await expect(operation).rejects.toThrow("Integration delivery deadline exceeded");
    rejectLate?.(new Error("late fake fetch failure"));
    await Promise.resolve();
  });

  it("bounds a response body that ignores abort and observes its late rejection", async () => {
    const controller = new AbortController();
    let rejectBody: ((error: Error) => void) | undefined;
    const response = {
      json: () =>
        new Promise<unknown>((_resolve, reject) => {
          rejectBody = reject;
        }),
    } as Response;

    const reading = responseJsonWithinDeadline(response, controller.signal);
    controller.abort();
    await expect(reading).rejects.toThrow("Integration delivery deadline exceeded");
    rejectBody?.(new Error("late fake body failure"));
    await Promise.resolve();
  });

  it("admits work at the exact minimum-slice plus settlement boundary", async () => {
    const { db, shop } = historyCtx;
    await connectZapier(db, shop.id);
    await queueOrderPaid(db, shop.id, "order:paid:budget-boundary");
    const fetchImpl = vi.fn(async () => jsonResponse(200));

    const summary = await dispatchDueIntegrationDeliveries(db, {
      fetchImpl,
      timeBudgetMs: 2_000,
      settlementReserveMs: 1_000,
      monotonicNow: () => 0,
    });

    expect(summary).toMatchObject({ delivered: 1, budgetExhausted: false, skippedByBudget: 0 });
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });

  it("admits no delivery when the deadline is already exhausted", async () => {
    const { db, shop } = historyCtx;
    await connectZapier(db, shop.id);
    const { delivery } = await queueOrderPaid(db, shop.id, "order:paid:budget-zero");
    const fetchImpl = vi.fn(async () => jsonResponse(200));

    const summary = await dispatchDueIntegrationDeliveries(db, {
      fetchImpl,
      timeBudgetMs: 0,
      settlementReserveMs: 1_000,
      monotonicNow: () => 0,
    });

    expect(summary).toMatchObject({
      scanned: 1,
      delivered: 0,
      budgetExhausted: true,
      skippedByBudget: 1,
    });
    expect(fetchImpl).not.toHaveBeenCalled();
    const [after] = await db
      .select()
      .from(integrationDeliveries)
      .where(eq(integrationDeliveries.id, delivery.id));
    expect(after?.status).toBe("pending");
  });

  it("stops a slow batch before claiming rows it cannot finish", async () => {
    const { db, shop } = historyCtx;
    await connectZapier(db, shop.id);
    const queued: Awaited<ReturnType<typeof queueOrderPaid>>[] = [];
    for (let index = 0; index < 6; index += 1) {
      queued.push(
        await queueOrderPaid(
          db,
          shop.id,
          `order:paid:budget-batch-${index}`,
          nowMs() - (6 - index) * 1_000,
        ),
      );
    }
    let elapsed = 0;
    const fetchImpl = vi.fn(async () => {
      elapsed += 15_000;
      return jsonResponse(200);
    });

    const summary = await dispatchDueIntegrationDeliveries(db, {
      fetchImpl,
      timeBudgetMs: 60_000,
      monotonicNow: () => elapsed,
    });

    expect(summary).toMatchObject({
      delivered: 3,
      retried: 1,
      budgetExhausted: true,
      skippedByBudget: 2,
    });
    expect(fetchImpl).toHaveBeenCalledTimes(4);
    const rows = await db.select().from(integrationDeliveries);
    const byId = new Map(rows.map((row) => [row.id, row]));
    expect(queued.map(({ delivery }) => byId.get(delivery.id))).toEqual([
      expect.objectContaining({ status: "delivered" }),
      expect.objectContaining({ status: "delivered" }),
      expect.objectContaining({ status: "delivered" }),
      expect.objectContaining({ status: "pending", lastError: "integration_delivery_timeout" }),
      expect.objectContaining({ status: "pending" }),
      expect.objectContaining({ status: "pending" }),
    ]);
  });

  it("delivers a due event and marks the integration healthy", async () => {
    const { db, shop } = historyCtx;
    const integration = await connectZapier(db, shop.id);
    const { delivery } = await queueOrderPaid(db, shop.id, "order:paid:1");
    const fetchImpl = vi.fn(async () => jsonResponse(200));

    const summary = await dispatchDueIntegrationDeliveries(db, { fetchImpl });

    expect(summary).toMatchObject({ scanned: 1, delivered: 1, retried: 0, failed: 0 });
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    const [after] = await db
      .select()
      .from(integrationDeliveries)
      .where(eq(integrationDeliveries.id, delivery.id));
    expect(after?.status).toBe("delivered");
    expect(after?.deliveredAt).not.toBeNull();
    const [row] = await db
      .select()
      .from(shopIntegrations)
      .where(eq(shopIntegrations.id, integration.id));
    expect(row?.status).toBe("connected");
    expect(row?.lastSyncedAt).not.toBeNull();
  });

  it("schedules a retry on a retryable failure and leaves the connection healthy", async () => {
    const { db, shop } = historyCtx;
    const integration = await connectZapier(db, shop.id);
    const { delivery } = await queueOrderPaid(db, shop.id, "order:paid:2");

    const summary = await dispatchDueIntegrationDeliveries(db, {
      fetchImpl: vi.fn(async () => jsonResponse(503)),
    });

    expect(summary).toMatchObject({ delivered: 0, retried: 1, failed: 0 });
    const [after] = await db
      .select()
      .from(integrationDeliveries)
      .where(eq(integrationDeliveries.id, delivery.id));
    expect(after?.status).toBe("pending");
    expect(after?.attemptCount).toBe(1);
    expect(after?.lastError).toBe("zapier_hook_refused");
    const [row] = await db
      .select()
      .from(shopIntegrations)
      .where(eq(shopIntegrations.id, integration.id));
    expect(row?.status).toBe("connected");
  });

  it("settles a delivery that throws and carries on with the ones behind it", async () => {
    const { db, shop } = historyCtx;
    await connectZapier(db, shop.id);
    const first = await queueOrderPaid(db, shop.id, "order:paid:throws", nowMs() - 20_000);
    const second = await queueOrderPaid(db, shop.id, "order:paid:behind", nowMs() - 10_000);
    // The listing is the first select; the first delivery's hydration is the second.
    let selects = 0;
    const flaky = new Proxy(db, {
      get(target, prop, receiver) {
        if (prop === "select" && ++selects === 2) throw new Error("connection dropped");
        return Reflect.get(target, prop, receiver);
      },
    });

    const summary = await dispatchDueIntegrationDeliveries(flaky, {
      fetchImpl: vi.fn(async () => jsonResponse(204)),
    });

    expect(summary).toMatchObject({ delivered: 1, retried: 1 });
    const status = async (id: string) =>
      (await db.select().from(integrationDeliveries).where(eq(integrationDeliveries.id, id)))[0];
    expect((await status(first.delivery.id))?.status).toBe("pending");
    expect((await status(second.delivery.id))?.status).toBe("delivered");
  });

  it("errors the integration on a refusal it will never outgrow", async () => {
    const { db, shop } = historyCtx;
    const integration = await connectZapier(db, shop.id);
    const { delivery } = await queueOrderPaid(db, shop.id, "order:paid:3");

    const summary = await dispatchDueIntegrationDeliveries(db, {
      fetchImpl: vi.fn(async () => jsonResponse(404)),
    });

    expect(summary).toMatchObject({ delivered: 0, retried: 0, failed: 1 });
    const [after] = await db
      .select()
      .from(integrationDeliveries)
      .where(eq(integrationDeliveries.id, delivery.id));
    expect(after?.status).toBe("failed");
    const [row] = await db
      .select()
      .from(shopIntegrations)
      .where(eq(shopIntegrations.id, integration.id));
    expect(row?.status).toBe("error");
    expect(row?.lastError).toBe("zapier_hook_not_found");
  });

  it("stops trying at the attempt ceiling", async () => {
    const { db, shop } = historyCtx;
    await connectZapier(db, shop.id);
    const { delivery } = await queueOrderPaid(db, shop.id, "order:paid:4");
    await db
      .update(integrationDeliveries)
      .set({ attemptCount: 7 })
      .where(eq(integrationDeliveries.id, delivery.id));

    const summary = await dispatchDueIntegrationDeliveries(db, {
      fetchImpl: vi.fn(async () => jsonResponse(503)),
    });

    expect(summary).toMatchObject({ retried: 0, failed: 1 });
    const [after] = await db
      .select()
      .from(integrationDeliveries)
      .where(eq(integrationDeliveries.id, delivery.id));
    expect(after?.attemptCount).toBe(8);
    expect(after?.status).toBe("failed");
    // And the next pass does not even see it.
    expect(
      await dispatchDueIntegrationDeliveries(db, {
        fetchImpl: vi.fn(async () => jsonResponse(200)),
      }),
    ).toMatchObject({ scanned: 0 });
  });

  /**
   * The claim is a conditional update precisely so two cron workers that both
   * selected the same row cannot both send it. Running two passes concurrently
   * is the closest a single-connection test gets to that race, and it fails if
   * the claim is relaxed into an unconditional update.
   */
  it("sends one delivery once, even when two passes overlap", async () => {
    const { db, shop } = await seededShopContext({ history: true });
    await connectZapier(db, shop.id);
    await queueOrderPaid(db, shop.id, "order:paid:5");
    const fetchImpl = vi.fn(async () => jsonResponse(200));

    const [first, second] = await Promise.all([
      dispatchDueIntegrationDeliveries(db, { fetchImpl }),
      dispatchDueIntegrationDeliveries(db, { fetchImpl }),
    ]);

    expect(fetchImpl).toHaveBeenCalledTimes(1);
    expect(first.delivered + second.delivered).toBe(1);
  });

  it("does not drain a provider the shop disconnected", async () => {
    const { db, shop } = historyCtx;
    await connectZapier(db, shop.id);
    await queueOrderPaid(db, shop.id, "order:paid:6");
    await db
      .update(shopIntegrations)
      .set({ deletedAt: nowDate() })
      .where(eq(shopIntegrations.shopId, shop.id));
    const fetchImpl = vi.fn(async () => jsonResponse(200));

    expect(await dispatchDueIntegrationDeliveries(db, { fetchImpl })).toMatchObject({ scanned: 0 });
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  /**
   * Issue #1016. The stored payload names the customer by id and nothing else;
   * the name and email are read at the moment of sending. Assert both halves —
   * that the row holds no identity, and that the delivery still carries one.
   */
  it("sends the diver's name without ever storing it", async () => {
    const { db, shop } = historyCtx;
    await connectZapier(db, shop.id);
    const { event } = await queueOrderPaid(db, shop.id, "order:paid:7");

    expect(event.payload.customer).toEqual({ id: expect.any(String) });
    expect(JSON.stringify(event.payload)).not.toMatch(/@/);

    let sent: Record<string, unknown> | null = null;
    await dispatchDueIntegrationDeliveries(db, {
      fetchImpl: vi.fn(async (_url: unknown, init?: RequestInit) => {
        sent = JSON.parse(String(init?.body ?? "{}"));
        return jsonResponse(200);
      }) as unknown as typeof fetch,
    });

    const delivered = (sent as unknown as { data: { customer: Record<string, unknown> } } | null)
      ?.data.customer;
    expect(delivered?.name).toEqual(expect.any(String));
    expect(String(delivered?.name).length).toBeGreaterThan(0);
  });
});

/**
 * The cadence lives beside the dispatcher it drives, and `config/crons.json` is what
 * actually runs. Asserted here rather than in `src/lib/time/cron-schedule.test.ts`
 * with the other four, because `src/lib` may not import `src/features` —
 * `pnpm check:architecture` enforces the direction, and a test is not an
 * exemption from it.
 */
describe("the outbox drain's cadence", () => {
  it("matches the deployed config/crons.json schedule for /api/cron/integrations", () => {
    const raw = readFileSync(path.join(process.cwd(), "config", "crons.json"), "utf8");
    const crons: Array<{ path: string; schedule: string }> = JSON.parse(raw).crons;
    const drain = crons.find((cron) => cron.path === "/api/cron/integrations");
    expect(drain?.schedule).toBe(INTEGRATIONS_CRON_CRONTAB);
  });

  it("drains hourly, inside the minutes the other hourly passes already wake the database for", () => {
    // `markIntegrationDeliveryFailed` backs off min(60, 2 ** (attempt - 1))
    // minutes, so the cron is the real floor under every rung: hourly means a
    // failed delivery retries at the next hour. Accepted on 2026-10-06 for the
    // compute it saves (ADR 20260919-integration-delivery-is-write-driven's
    // amendment). Never slower than the ladder's top rung of sixty minutes,
    // and never outside the hour's first five minutes, where it would wake the
    // database on its own.
    expect(INTEGRATIONS_CRON_CRONTAB).toBe("3 * * * *");
  });
});

/**
 * Regression for `sourcery-ai` on #1905.
 *
 * The write-path drain reuses this dispatcher with a small limit, so with the
 * default `oldest-first` ordering a shop already holding that many waiting
 * deliveries drained those and left the order *just written* for the cron —
 * write-driven delivery silently falling back to cron latency at exactly the
 * moment the queue is deepest and somebody is most likely watching for it.
 *
 * A freshly enqueued delivery is due `now`, and every other due row is due
 * because its own `next_attempt_at` already passed, so the new one is always
 * the maximum among due rows. `newest-first` is what turns "the thing I just
 * wrote is in this batch" from luck into a property.
 */
describe("which end of the due set a drain takes", () => {
  /** Two stale deliveries ahead of one written just now, with room for two. */
  async function backlogAheadOfAFreshWrite() {
    const { db, shop } = historyCtx;
    await connectZapier(db, shop.id);
    const oldest = await queueOrderPaid(db, shop.id, "order:paid:old-1", nowMs() - 600_000);
    const older = await queueOrderPaid(db, shop.id, "order:paid:old-2", nowMs() - 300_000);
    const justWritten = await queueOrderPaid(db, shop.id, "order:paid:fresh", nowMs());
    return { db, oldest, older, justWritten };
  }

  async function deliveredIds(db: AppDb) {
    const rows = await db
      .select()
      .from(integrationDeliveries)
      .where(eq(integrationDeliveries.status, "delivered"));
    return rows.map((row) => row.id);
  }

  it("takes the just-written delivery first when the write path asks for it", async () => {
    const { db, justWritten } = await backlogAheadOfAFreshWrite();

    const summary = await dispatchDueIntegrationDeliveries(db, {
      limit: 2,
      order: "newest-first",
      fetchImpl: vi.fn(async () => jsonResponse(200)),
    });

    expect(summary.delivered).toBe(2);
    expect(await deliveredIds(db)).toContain(justWritten.delivery.id);
  });

  /**
   * The bug, pinned. Not a statement that `oldest-first` is wrong — it is the
   * right order for the cron, and this is what it does — but a guard that the
   * write path must not use it, because this is what happens when it does.
   */
  it("leaves the just-written delivery behind when it takes the oldest end", async () => {
    const { db, justWritten, oldest, older } = await backlogAheadOfAFreshWrite();

    const summary = await dispatchDueIntegrationDeliveries(db, {
      limit: 2,
      order: "oldest-first",
      fetchImpl: vi.fn(async () => jsonResponse(200)),
    });

    expect(summary.delivered).toBe(2);
    const delivered = await deliveredIds(db);
    expect(delivered).toEqual(expect.arrayContaining([oldest.delivery.id, older.delivery.id]));
    expect(delivered).not.toContain(justWritten.delivery.id);
  });

  it("defaults to the oldest end, so the cron keeps owing the backlog its turn", async () => {
    const { db, justWritten, oldest } = await backlogAheadOfAFreshWrite();

    await dispatchDueIntegrationDeliveries(db, {
      limit: 1,
      fetchImpl: vi.fn(async () => jsonResponse(200)),
    });

    const delivered = await deliveredIds(db);
    expect(delivered).toEqual([oldest.delivery.id]);
    expect(delivered).not.toContain(justWritten.delivery.id);
  });
});
