import { eq } from "drizzle-orm";
import { describe, expect, it, vi } from "vitest";
import { notificationSendQueue } from "@/db/schema";
import { nowMs } from "@/lib/time/clock";
import { SHOP_TICK_INTERVAL_MS } from "@/lib/time/cron-schedule";
import { fileScopedShopContext } from "@/test/db";
import {
  drainNotificationRetries,
  sendNotification,
  UNREADABLE_RETRY_MAX_ATTEMPTS,
} from "./notifications";
import { RETRY_QUEUE_MAX_ATTEMPTS } from "./notifications/queue";
import { failsRetryably, linkBearing } from "./notifications.test-support";

const ctx = fileScopedShopContext();

describe("what the retry queue is allowed to hold", () => {
  it("tries a failed message for three days and an unreadable one for a fortnight", () => {
    expect([RETRY_QUEUE_MAX_ATTEMPTS, UNREADABLE_RETRY_MAX_ATTEMPTS]).toEqual([24, 112]);
  });

  it("parks a payload it cannot open instead of losing it quietly", async () => {
    const { db, shop } = ctx;
    await sendNotification(db, linkBearing(shop.id, "staff_invite"), failsRetryably);
    // What a rotated key, or a tampered value, looks like from here: AES-GCM
    // authenticates, so this fails to open rather than decrypting to garbage.
    await db
      .update(notificationSendQueue)
      .set({ nextAttemptAt: new Date(0), payloadSealed: "v1.not.a.real.seal" })
      .where(eq(notificationSendQueue.shopId, shop.id));

    await expect(drainNotificationRetries(db, { provider: failsRetryably })).resolves.toMatchObject(
      {
        failed: 1,
      },
    );
    const [row] = await db
      .select()
      .from(notificationSendQueue)
      .where(eq(notificationSendQueue.shopId, shop.id));
    // Its own code, never `missing_payload` — the two describe different
    // faults, and on a `failed` row `error_code` is the only place either is
    // written down. This used to say the two "say different things to whoever
    // reads the parked-failure surface", and no such surface exists: the Today
    // panel's `listNotificationDeliveryIssues` reads `notification_deliveries`
    // and never this queue, so a parked row is invisible on every staff screen
    //. What reads the code is `drainableStatus()`, which is a
    // better reason for keeping them apart than a screen nobody built.
    //
    // The value is left in place, so a restored key can still drain it. The
    // handles stay for the same span: erasure matches on them, and a parked row
    // that had dropped them would be a row an erasure could no longer find.
    expect(row?.errorCode).toBe("sealed_payload_unreadable");
    expect(row?.payloadSealed).toBe("v1.not.a.real.seal");
    expect(row?.recipientEmail).toBe("front-desk@example.invalid");
    // Due again on the next pass, not permanently overdue: the row is
    // re-offered once a day, so two overlapping cron runs cannot spend two of
    // its attempts in one afternoon.
    expect(row?.nextAttemptAt?.getTime()).toBeGreaterThan(nowMs());
  });

  it("drains a parked row once the key that opens it is back", async () => {
    const { db, shop } = ctx;
    await sendNotification(db, linkBearing(shop.id, "staff_invite"), failsRetryably);
    const [queued] = await db
      .select()
      .from(notificationSendQueue)
      .where(eq(notificationSendQueue.shopId, shop.id));
    const sealed = queued?.payloadSealed;
    await db
      .update(notificationSendQueue)
      .set({ nextAttemptAt: new Date(0), payloadSealed: "v1.not.a.real.seal" })
      .where(eq(notificationSendQueue.shopId, shop.id));
    await drainNotificationRetries(db, { provider: failsRetryably });

    // The deployment puts the right key back. Restoring the sealed value is
    // the same event from this row's point of view: what it holds opens again.
    // Without the recovery arm nothing moves a parked row back onto the drain, so this
    // staff invite — and the recipient, subject and booking handles beside it
    // — sat here for good no matter what anyone fixed.
    await db
      .update(notificationSendQueue)
      .set({ payloadSealed: sealed })
      .where(eq(notificationSendQueue.shopId, shop.id));

    await expect(
      drainNotificationRetries(db, {
        provider: {
          async send() {
            return { status: "sent", providerMessageId: "unparked" };
          },
        },
        // The pass after the one that parked it: parking moves the row to the
        // next shop tick, up to three hours out.
        now: new Date(nowMs() + 4 * 60 * 60_000),
      }),
    ).resolves.toMatchObject({ sent: 1 });

    const [drained] = await db
      .select()
      .from(notificationSendQueue)
      .where(eq(notificationSendQueue.shopId, shop.id));
    // And now it is finished, so it drops everything a finished row drops.
    // This is the only path by which a parked row ever lets go of them.
    expect(drained).toMatchObject({
      status: "sent",
      payloadSealed: null,
      recipientEmail: null,
      subjectEmail: null,
      subjectPhone: null,
      bookingId: null,
      // Including the code that parked it. A row that recovered exactly as
      // intended must not end its life as `sent` still carrying
      // `sealed_payload_unreadable`, which is indistinguishable from one that
      // never recovered at all. Nothing reads this off a sent row today, so it
      // was a trap for the first reader who does rather than a live defect
      errorCode: null,
      lastError: null,
      httpStatus: null,
    });
  });

  it("gives a recovered row its whole transient budget, not what the fortnight left of it", async () => {
    const { db, shop } = ctx;
    await sendNotification(db, linkBearing(shop.id, "staff_invite"), failsRetryably);
    const [queued] = await db
      .select()
      .from(notificationSendQueue)
      .where(eq(notificationSendQueue.shopId, shop.id));
    const sealed = queued?.payloadSealed;
    await db
      .update(notificationSendQueue)
      .set({ nextAttemptAt: new Date(0), payloadSealed: "v1.not.a.real.seal" })
      .where(eq(notificationSendQueue.shopId, shop.id));

    // A key nobody has put back yet, for one pass more than
    // `RETRY_QUEUE_MAX_ATTEMPTS`, because that is the whole point: if
    // both bounds read `attempts`, by here the row's provider retries
    // were spent by passes that never reached a provider at all, and the first
    // real failure below retired it on the spot.
    const passes = RETRY_QUEUE_MAX_ATTEMPTS + 1;
    for (let pass = 0; pass < passes; pass += 1) {
      await drainNotificationRetries(db, {
        provider: failsRetryably,
        now: new Date(nowMs() + pass * SHOP_TICK_INTERVAL_MS),
      });
    }
    const [parked] = await db
      .select()
      .from(notificationSendQueue)
      .where(eq(notificationSendQueue.shopId, shop.id));
    expect(parked).toMatchObject({
      errorCode: "sealed_payload_unreadable",
      recoveryAttempts: passes,
      attempts: passes,
    });

    // The key comes back, and the provider is having an ordinary bad day.
    await db
      .update(notificationSendQueue)
      .set({ payloadSealed: sealed })
      .where(eq(notificationSendQueue.shopId, shop.id));

    // The row still has the whole budget of a row that was never parked: every pass but the last
    // reaches the provider, is turned away, and leaves it queued.
    for (let pass = passes; pass < passes + RETRY_QUEUE_MAX_ATTEMPTS - 1; pass += 1) {
      await expect(
        drainNotificationRetries(db, {
          provider: failsRetryably,
          now: new Date(nowMs() + pass * SHOP_TICK_INTERVAL_MS),
        }),
      ).resolves.toMatchObject({ queued: 1 });
    }
    const [retrying] = await db
      .select()
      .from(notificationSendQueue)
      .where(eq(notificationSendQueue.shopId, shop.id));
    expect(retrying).toMatchObject({ status: "queued", errorCode: "temporary_failure" });

    // And the budget is a budget: the last one retires it.
    await expect(
      drainNotificationRetries(db, {
        provider: failsRetryably,
        now: new Date(nowMs() + (passes + RETRY_QUEUE_MAX_ATTEMPTS) * SHOP_TICK_INTERVAL_MS),
      }),
    ).resolves.toMatchObject({ failed: 1 });
    const [retired] = await db
      .select()
      .from(notificationSendQueue)
      .where(eq(notificationSendQueue.shopId, shop.id));
    expect(retired).toMatchObject({
      status: "failed",
      errorCode: "temporary_failure",
      payloadSealed: null,
    });
  });

  it("stops re-offering a parked row once its fortnight of passes is up", async () => {
    const { db, shop } = ctx;
    await sendNotification(db, linkBearing(shop.id, "staff_invite"), failsRetryably);
    // A key that is never coming back. The bound is what keeps that from
    // costing an UPDATE a day forever. The row below is what the pass that
    // spent the last attempt leaves behind — see the test after this one — so
    // the drain walking past it is the whole of what is asserted here.
    await db
      .update(notificationSendQueue)
      .set({
        status: "failed",
        errorCode: "sealed_payload_unreadable",
        recoveryAttempts: UNREADABLE_RETRY_MAX_ATTEMPTS,
        attempts: UNREADABLE_RETRY_MAX_ATTEMPTS,
        nextAttemptAt: new Date(0),
        payloadSealed: null,
        recipientEmail: null,
        subjectEmail: null,
        subjectPhone: null,
        bookingId: null,
      })
      .where(eq(notificationSendQueue.shopId, shop.id));

    await expect(
      drainNotificationRetries(db, {
        provider: {
          async send() {
            return { status: "sent", providerMessageId: "should-not-happen" };
          },
        },
      }),
    ).resolves.toMatchObject({ scanned: 0 });
    const [row] = await db
      .select()
      .from(notificationSendQueue)
      .where(eq(notificationSendQueue.shopId, shop.id));
    expect(row).toMatchObject({
      status: "failed",
      recoveryAttempts: UNREADABLE_RETRY_MAX_ATTEMPTS,
    });
  });

  it("empties the row on the park that spends its last attempt", async () => {
    const { db, shop } = ctx;
    await sendNotification(db, linkBearing(shop.id, "staff_invite"), failsRetryably);
    // One recovery pass short of the bound, so the pass below is the last one
    // `drainableStatus()` will ever offer this row.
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

    await expect(drainNotificationRetries(db, { provider: failsRetryably })).resolves.toMatchObject(
      { failed: 1 },
    );

    const [row] = await db
      .select()
      .from(notificationSendQueue)
      .where(eq(notificationSendQueue.shopId, shop.id));
    // Nothing will open this payload now — no predicate offers the row again —
    // so keeping it would be keeping a rendered outbound message, a name and
    // an address in a table nothing prunes, for good (H-20260730-evidence-retention-period-deletion;
    // `security-reviewer`). The park that crosses the bound is a finished
    // write and clears what every other finished write clears.
    expect(row).toMatchObject({
      status: "failed",
      errorCode: "sealed_payload_unreadable",
      recoveryAttempts: UNREADABLE_RETRY_MAX_ATTEMPTS,
      payloadSealed: null,
      recipientEmail: null,
      subjectEmail: null,
      subjectPhone: null,
      bookingId: null,
    });

    // And it stays walked past, rather than being re-claimed now that it looks
    // like every other spent row. A day on, so the row's own `next_attempt_at`
    // is not what is doing the refusing.
    await expect(
      drainNotificationRetries(db, {
        provider: failsRetryably,
        now: new Date(nowMs() + 4 * 60 * 60_000),
      }),
    ).resolves.toMatchObject({ scanned: 0 });
  });

  it.each(["missing_payload", "temporary_failure"])(
    "never re-offers a failed row parked under any other code (%s)",
    async (errorCode) => {
      const { db, shop } = ctx;
      await sendNotification(db, linkBearing(shop.id, "email_verification"), failsRetryably);
      // The boundary the widening must not cross. Every other terminal write
      // in the drain has already dropped the payload, so a `failed` row with
      // any other code has nothing left to send; re-offering it would claim a
      // row the `missing_payload` branch immediately re-fails, once a day.
      await db
        .update(notificationSendQueue)
        .set({
          status: "failed",
          errorCode,
          payloadSealed: null,
          nextAttemptAt: new Date(0),
        })
        .where(eq(notificationSendQueue.shopId, shop.id));

      await expect(
        drainNotificationRetries(db, { provider: failsRetryably }),
      ).resolves.toMatchObject({ scanned: 0 });
    },
  );

  it("hands back a row a dead worker left claimed", async () => {
    const { db, shop } = ctx;
    await sendNotification(db, linkBearing(shop.id, "email_verification"), failsRetryably);
    // The state a worker that died between claiming a row and writing its
    // outcome leaves behind. Nothing used to move it back: the candidate query
    // only ever looked for `queued`, so the row — and its payload — sat there
    // for good. Twenty minutes past its lock, which is well beyond the grace
    // period a marginally-late worker gets.
    await db
      .update(notificationSendQueue)
      .set({
        status: "processing",
        lockedUntil: new Date(nowMs() - 20 * 60_000),
        nextAttemptAt: new Date(0),
      })
      .where(eq(notificationSendQueue.shopId, shop.id));

    await expect(
      drainNotificationRetries(db, {
        provider: {
          async send() {
            return { status: "sent", providerMessageId: "reclaimed" };
          },
        },
      }),
    ).resolves.toMatchObject({ scanned: 1, sent: 1 });
    const [row] = await db
      .select()
      .from(notificationSendQueue)
      .where(eq(notificationSendQueue.shopId, shop.id));
    expect(row).toMatchObject({ status: "sent", payloadSealed: null });
  });

  it("leaves a lock that has not yet lapsed alone", async () => {
    const { db, shop } = ctx;
    await sendNotification(db, linkBearing(shop.id, "email_verification"), failsRetryably);
    // A live worker still holds this one. Reclaiming it here would send the
    // same notification twice.
    await db
      .update(notificationSendQueue)
      .set({
        status: "processing",
        lockedUntil: new Date(nowMs() + 5 * 60_000),
        nextAttemptAt: new Date(0),
      })
      .where(eq(notificationSendQueue.shopId, shop.id));

    await expect(drainNotificationRetries(db, { provider: failsRetryably })).resolves.toMatchObject(
      { scanned: 0 },
    );
  });

  it("touches nothing at all when there is no key to open anything with", async () => {
    const { db, shop } = ctx;
    await sendNotification(db, linkBearing(shop.id, "password_reset_request"), failsRetryably);
    await db
      .update(notificationSendQueue)
      .set({ nextAttemptAt: new Date(0) })
      .where(eq(notificationSendQueue.shopId, shop.id));

    // The whole reason the pass bails before claiming anything. Every terminal
    // write in the drain is genuinely terminal — nothing moves a `failed` row
    // back to `queued` — so a pass that ran with a rotated or unset key would
    // claim every due row, fail to open it, and park the lot `failed` for good:
    // every pending waiver link, password reset and staff invite destroyed by
    // one tick of a misconfigured deploy.
    vi.stubEnv("SECRET_ENCRYPTION_KEY", "");
    try {
      const nothing = { scanned: 0, sent: 0, queued: 0, failed: 0, held: { sent: 0, failed: 0 } };
      await expect(drainNotificationRetries(db, { provider: failsRetryably })).resolves.toEqual(
        nothing,
      );
    } finally {
      vi.unstubAllEnvs();
    }

    const [row] = await db
      .select()
      .from(notificationSendQueue)
      .where(eq(notificationSendQueue.shopId, shop.id));
    // Untouched: still queued, no attempt burned, payload intact. Restoring the
    // key is a recovery rather than an autopsy.
    expect(row).toMatchObject({ status: "queued", attempts: 0 });
    expect(row?.payloadSealed).toMatch(/^v1\./);
  });

  it("keeps no personal data on a row that has reached a terminal state", async () => {
    const { db, shop } = ctx;
    await sendNotification(db, linkBearing(shop.id, "email_verification"), failsRetryably);
    await db
      .update(notificationSendQueue)
      .set({ nextAttemptAt: new Date(0) })
      .where(eq(notificationSendQueue.shopId, shop.id));

    await drainNotificationRetries(db, {
      provider: {
        async send() {
          return { status: "sent", providerMessageId: "done" };
        },
      },
    });

    const [row] = await db
      .select()
      .from(notificationSendQueue)
      .where(eq(notificationSendQueue.shopId, shop.id));
    // The handles go with the payload. Nothing prunes this table, so a `sent`
    // row that kept its recipient would keep it forever — and before the
    // handles existed a terminal row held nothing at all. That property is
    // restored here rather than quietly traded away.
    expect(row).toMatchObject({
      status: "sent",
      payloadSealed: null,
      recipientEmail: null,
      bookingId: null,
    });
  });

  it("does not race a worker whose lock lapsed a moment ago", async () => {
    const { db, shop } = ctx;
    await sendNotification(db, linkBearing(shop.id, "email_verification"), failsRetryably);
    // One minute past its lock: far more likely mid-send than dead, and the
    // cost of guessing wrong is the diver receiving the same message twice.
    await db
      .update(notificationSendQueue)
      .set({
        status: "processing",
        lockedUntil: new Date(nowMs() - 60_000),
        nextAttemptAt: new Date(0),
      })
      .where(eq(notificationSendQueue.shopId, shop.id));

    await expect(drainNotificationRetries(db, { provider: failsRetryably })).resolves.toMatchObject(
      { scanned: 0 },
    );
  });
});
