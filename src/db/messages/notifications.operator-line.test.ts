import { eq } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AppDb } from "@/db/client";
import { notificationSendQueue } from "@/db/schema";
import type { NotificationProvider } from "@/lib/messages/notifications";
import { fileScopedShopContext } from "@/test/db";
import { record } from "@/test/narrow";
import {
  drainNotificationRetries,
  sendNotification,
  sendNotificationBatch,
  UNREADABLE_RETRY_MAX_ATTEMPTS,
} from "./notifications";
import { RETRY_QUEUE_MAX_ATTEMPTS } from "./notifications/queue";
import { failsRetryably, linkBearing, TOKEN } from "./notifications.test-support";

const ctx = fileScopedShopContext();

describe("what the retry queue is allowed to hold", () => {
  /**
   * **What an operator hears when the queue gives a notification up**. No staff screen lists these,
   * by decision, so the log line and the
   * `NotificationSendFailures` alarm counting it are the whole of the trace —
   * and the failure this guards against is silence, which no assertion on a
   * row would ever notice.
   */
  // A thrown error's message can quote the recipient or the bound
  // parameters, and `detail` becomes the queue row's `last_error`. The row keeps
  // the error's class, never its message.
  const throwsQuotingTheRecipient: NotificationProvider = {
    async send() {
      throw new TypeError(`connect failed for front-desk@example.invalid (Ola Roe) ${TOKEN}`);
    },
  };

  it("keeps a first send's thrown message out of the queued row", async () => {
    const { db, shop } = ctx;
    const delivery = await sendNotification(
      db,
      linkBearing(shop.id, "staff_invite"),
      throwsQuotingTheRecipient,
    );
    expect(delivery).toMatchObject({
      status: "failed",
      retryable: true,
      errorCode: "provider_error",
      detail: "TypeError",
    });

    const [row] = await db
      .select()
      .from(notificationSendQueue)
      .where(eq(notificationSendQueue.shopId, shop.id));
    expect(row?.lastError).toBe("TypeError");
    expect(row?.lastError).not.toContain("Ola Roe");
  });

  it("records an error whose name carries free text as unknown_error", async () => {
    const { db, shop } = ctx;
    const named = new Error("boom");
    named.name = "Failed for front-desk@example.invalid (Ola Roe)";
    const delivery = await sendNotification(db, linkBearing(shop.id, "staff_invite"), {
      async send() {
        throw named;
      },
    });
    expect(delivery).toMatchObject({ status: "failed", detail: "unknown_error" });
    expect(JSON.stringify(delivery)).not.toContain("Ola Roe");
  });

  it("keeps a batch send's thrown message out of every result", async () => {
    const { db, shop } = ctx;
    const [delivery] = await sendNotificationBatch(
      db,
      [linkBearing(shop.id, "staff_invite")],
      throwsQuotingTheRecipient,
    );
    expect(delivery).toMatchObject({ status: "failed", detail: "TypeError" });
    expect(JSON.stringify(delivery)).not.toContain("front-desk@example.invalid");
  });

  it("keeps the drain's thrown message out of the row it updates", async () => {
    const { db, shop } = ctx;
    await sendNotification(db, linkBearing(shop.id, "staff_invite"), failsRetryably);
    await db
      .update(notificationSendQueue)
      .set({ nextAttemptAt: new Date(0) })
      .where(eq(notificationSendQueue.shopId, shop.id));

    await drainNotificationRetries(db, { provider: throwsQuotingTheRecipient });

    const [row] = await db
      .select()
      .from(notificationSendQueue)
      .where(eq(notificationSendQueue.shopId, shop.id));
    expect(row?.errorCode).toBe("worker_error");
    expect(row?.lastError).toBe("TypeError");
    expect(row?.lastError).not.toContain("Ola Roe");
  });

  describe("the line an operator gets instead of a screen", () => {
    let errorLines: Record<string, unknown>[] = [];

    beforeEach(() => {
      errorLines = [];
      vi.spyOn(console, "error").mockImplementation((line: unknown) => {
        if (typeof line !== "string") return;
        try {
          errorLines.push(record(JSON.parse(line)));
        } catch {
          // Not a `log()` line.
        }
      });
    });

    afterEach(() => {
      vi.restoreAllMocks();
      vi.unstubAllEnvs();
    });

    function linesFor(event: string) {
      return errorLines.filter((line) => line.event === event);
    }

    /** No address, no capability URL, no payload — ids and codes only. */
    function expectNothingPersonal() {
      const raw = JSON.stringify(errorLines);
      expect(raw).not.toContain("front-desk@example.invalid");
      expect(raw).not.toContain(TOKEN);
      expect(raw).not.toContain("Ola Roe");
    }

    async function dueNow(db: AppDb, shopId: string) {
      await db
        .update(notificationSendQueue)
        .set({ nextAttemptAt: new Date(0) })
        .where(eq(notificationSendQueue.shopId, shopId));
    }

    it.each(["password_reset_request", "staff_invite", "email_verification"])(
      "says a %s gave up once its retries are spent",
      async (kind) => {
        const { db, shop } = ctx;
        await sendNotification(db, linkBearing(shop.id, kind), failsRetryably);
        // The next claim is the window's last.
        await db
          .update(notificationSendQueue)
          .set({ nextAttemptAt: new Date(0), attempts: RETRY_QUEUE_MAX_ATTEMPTS - 1 })
          .where(eq(notificationSendQueue.shopId, shop.id));

        // Unchanged for whoever drives the drain: the same summary, the same
        // terminal row.
        // The provider's own words quote the recipient and the link, as a
        // bounce can: the line must carry the code, never the detail.
        const failsQuotingTheRecipient: NotificationProvider = {
          async send() {
            return {
              status: "failed",
              retryable: true,
              errorCode: "temporary_failure",
              detail: `550 front-desk@example.invalid refused ${TOKEN}`,
            };
          },
        };
        await expect(
          drainNotificationRetries(db, { provider: failsQuotingTheRecipient }),
        ).resolves.toMatchObject({ failed: 1, queued: 0 });
        const [row] = await db
          .select()
          .from(notificationSendQueue)
          .where(eq(notificationSendQueue.shopId, shop.id));
        expect(row).toMatchObject({ status: "failed", payloadSealed: null });

        expect(linesFor("notification.send_abandoned")).toEqual([
          expect.objectContaining({
            level: "error",
            reason: "retries_exhausted",
            kind: kind === "email_verification" ? "address_confirmation" : kind,
            shopId: shop.id,
            errorCode: "temporary_failure",
            attempts: RETRY_QUEUE_MAX_ATTEMPTS,
          }),
        ]);
        expectNothingPersonal();
      },
    );

    it("names a queue write that threw by the error's name, never its message", async () => {
      const { db, shop } = ctx;
      // A driver's message can quote the bound parameters, which include the
      // recipient's address.
      vi.spyOn(db, "insert").mockImplementationOnce(() => {
        throw new Error(`duplicate key: (front-desk@example.invalid) ${TOKEN}`);
      });

      await expect(
        sendNotification(db, linkBearing(shop.id, "password_reset_request"), failsRetryably),
      ).resolves.toMatchObject({ status: "failed", retryable: true });

      expect(linesFor("notification.send_abandoned")).toEqual([
        expect.objectContaining({
          reason: "queue_write_failed",
          kind: "password_reset_request",
          shopId: shop.id,
          errorCode: "Error",
        }),
      ]);
      expectNothingPersonal();
    });

    it("says so when a retry is refused outright", async () => {
      const { db, shop } = ctx;
      await sendNotification(db, linkBearing(shop.id, "staff_invite"), failsRetryably);
      await dueNow(db, shop.id);

      await drainNotificationRetries(db, {
        provider: {
          async send() {
            return { status: "failed", retryable: false, errorCode: "MessageRejected" };
          },
        },
      });

      expect(linesFor("notification.send_abandoned")).toEqual([
        expect.objectContaining({
          reason: "rejected",
          kind: "staff_invite",
          errorCode: "MessageRejected",
        }),
      ]);
    });

    it("says nothing when the retry goes out, or is only re-queued", async () => {
      const { db, shop } = ctx;
      await sendNotification(db, linkBearing(shop.id, "password_reset_request"), failsRetryably);
      await dueNow(db, shop.id);
      await drainNotificationRetries(db, { provider: failsRetryably });
      await dueNow(db, shop.id);
      await drainNotificationRetries(db, {
        provider: {
          async send() {
            return { status: "sent", providerMessageId: "finally" };
          },
        },
      });

      expect(linesFor("notification.send_abandoned")).toEqual([]);
      expect(linesFor("notification.queue_payload_unreadable")).toEqual([]);
    });

    it("warns on the first unreadable park, while the key can still be put back", async () => {
      const { db, shop } = ctx;
      await sendNotification(db, linkBearing(shop.id, "staff_invite"), failsRetryably);
      // A well-formed but wrong key looks like this from the drain: a key is
      // set, so `queue_seal_unavailable` never fires, and the value will not
      // open. This path must log.
      await db
        .update(notificationSendQueue)
        .set({ nextAttemptAt: new Date(0), payloadSealed: "v1.not.a.real.seal" })
        .where(eq(notificationSendQueue.shopId, shop.id));

      await expect(
        drainNotificationRetries(db, { provider: failsRetryably }),
      ).resolves.toMatchObject({ failed: 1 });

      expect(linesFor("notification.queue_payload_unreadable")).toEqual([
        expect.objectContaining({
          level: "error",
          shopId: shop.id,
          recoveryAttempts: 1,
          recoveryAttemptsLeft: UNREADABLE_RETRY_MAX_ATTEMPTS - 1,
        }),
      ]);
      // Parked, not lost: the row still holds what a restored key needs.
      expect(linesFor("notification.send_abandoned")).toEqual([]);
      const [row] = await db
        .select()
        .from(notificationSendQueue)
        .where(eq(notificationSendQueue.shopId, shop.id));
      expect(row?.payloadSealed).toBe("v1.not.a.real.seal");
      expectNothingPersonal();
    });

    it("calls the park that spends the fortnight a loss", async () => {
      const { db, shop } = ctx;
      await sendNotification(db, linkBearing(shop.id, "staff_invite"), failsRetryably);
      await db
        .update(notificationSendQueue)
        .set({
          status: "failed",
          errorCode: "sealed_payload_unreadable",
          recoveryAttempts: UNREADABLE_RETRY_MAX_ATTEMPTS - 1,
          nextAttemptAt: new Date(0),
          payloadSealed: "v1.not.a.real.seal",
        })
        .where(eq(notificationSendQueue.shopId, shop.id));

      await drainNotificationRetries(db, { provider: failsRetryably });

      expect(linesFor("notification.queue_payload_unreadable")).toEqual([]);
      expect(linesFor("notification.send_abandoned")).toEqual([
        expect.objectContaining({ reason: "payload_unreadable", shopId: shop.id }),
      ]);
      // The payload could not be read, so the kind is not known and not guessed.
      expect(linesFor("notification.send_abandoned")[0]).not.toHaveProperty("kind");
    });

    it("says so when a first failure cannot be queued, and answers the caller as before", async () => {
      const { db, shop } = ctx;
      vi.stubEnv("SECRET_ENCRYPTION_KEY", "");

      const delivery = await sendNotification(
        db,
        linkBearing(shop.id, "email_verification"),
        failsRetryably,
      );

      // The caller sees the failure and whether a durable retry was queued.
      expect(delivery).toEqual({
        status: "failed",
        retryable: true,
        retryQueued: false,
        errorCode: "temporary_failure",
      });
      expect(linesFor("notification.send_abandoned")).toEqual([
        expect.objectContaining({
          reason: "queue_seal_unavailable",
          kind: "address_confirmation",
          shopId: shop.id,
          errorCode: "temporary_failure",
        }),
      ]);
      expectNothingPersonal();
    });

    it("says so for a batch member that cannot be queued", async () => {
      const { db, shop } = ctx;
      vi.stubEnv("SECRET_ENCRYPTION_KEY", "");

      const deliveries = await sendNotificationBatch(
        db,
        [linkBearing(shop.id, "staff_invite")],
        failsRetryably,
      );

      expect(deliveries).toEqual([
        { status: "failed", retryable: true, retryQueued: false, errorCode: "temporary_failure" },
      ]);
      expect(linesFor("notification.send_abandoned")).toEqual([
        expect.objectContaining({ reason: "queue_seal_unavailable", kind: "staff_invite" }),
      ]);
    });
  });
});
