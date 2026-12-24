import { eq } from "drizzle-orm";
import { beforeEach, describe, expect, it } from "vitest";
import { notificationSendQueue } from "@/db/schema";
import type { NotificationDelivery, NotificationProvider } from "@/lib/messages/notifications";
import { nowMs } from "@/lib/time/clock";
import { fileScopedShopContext } from "@/test/db";
import { drainNotificationRetries, sendNotification } from "./notifications";
import { requeueExpiredNotificationClaims } from "./notifications/drain-checks";
import { LOCK_GRACE_MS, LOCK_MS } from "./notifications/queue";
import { failsRetryably, linkBearing } from "./notifications.test-support";

const ctx = fileScopedShopContext();

const answers = (delivery: NotificationDelivery): NotificationProvider => ({
  async send() {
    return delivery;
  },
});

async function queueRow() {
  const [row] = await ctx.db
    .select()
    .from(notificationSendQueue)
    .where(eq(notificationSendQueue.shopId, ctx.shop.id));
  return row;
}

const pastTheGrace = () => new Date(nowMs() + LOCK_MS + LOCK_GRACE_MS + 60_000);

describe("a retry worker that overran its lease", () => {
  beforeEach(async () => {
    await sendNotification(ctx.db, linkBearing(ctx.shop.id, "email_verification"), failsRetryably);
    await ctx.db
      .update(notificationSendQueue)
      .set({ nextAttemptAt: new Date(0) })
      .where(eq(notificationSendQueue.shopId, ctx.shop.id));
  });

  it("cannot fail a row the next worker already sent", async () => {
    const slow: NotificationProvider = {
      async send() {
        await expect(
          drainNotificationRetries(ctx.db, {
            now: pastTheGrace(),
            provider: answers({ status: "sent", providerMessageId: "second-worker" }),
          }),
        ).resolves.toMatchObject({ scanned: 1, sent: 1 });
        return { status: "failed", retryable: false, errorCode: "rejected" };
      },
    };

    await expect(drainNotificationRetries(ctx.db, { provider: slow })).resolves.toMatchObject({
      scanned: 1,
      sent: 0,
      failed: 0,
    });
    expect(await queueRow()).toMatchObject({
      status: "sent",
      providerMessageId: "second-worker",
      errorCode: null,
    });
  });

  it("still records its send while nobody else has claimed the row", async () => {
    const slow: NotificationProvider = {
      async send() {
        await requeueExpiredNotificationClaims(ctx.db, pastTheGrace());
        expect(await queueRow()).toMatchObject({ status: "queued" });
        return { status: "sent", providerMessageId: "late" };
      },
    };

    await expect(drainNotificationRetries(ctx.db, { provider: slow })).resolves.toMatchObject({
      sent: 1,
    });
    expect(await queueRow()).toMatchObject({ status: "sent", providerMessageId: "late" });
  });

  it("still counts its failure when erasure took the row and nobody else holds it", async () => {
    const slow: NotificationProvider = {
      async send() {
        await ctx.db
          .delete(notificationSendQueue)
          .where(eq(notificationSendQueue.shopId, ctx.shop.id));
        return { status: "failed", retryable: false, errorCode: "rejected" };
      },
    };

    await expect(drainNotificationRetries(ctx.db, { provider: slow })).resolves.toMatchObject({
      failed: 1,
    });
  });

  it("loses the row at the instant its grace ends", async () => {
    const lockedUntil = new Date(nowMs() - LOCK_GRACE_MS);
    await ctx.db
      .update(notificationSendQueue)
      .set({ status: "processing", lockedUntil })
      .where(eq(notificationSendQueue.shopId, ctx.shop.id));

    await expect(
      drainNotificationRetries(ctx.db, {
        now: new Date(lockedUntil.getTime() + LOCK_GRACE_MS),
        provider: answers({ status: "sent", providerMessageId: "taken" }),
      }),
    ).resolves.toMatchObject({ scanned: 1, sent: 1 });
  });
});
