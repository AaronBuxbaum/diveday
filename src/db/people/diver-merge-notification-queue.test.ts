import { and, eq, inArray } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import {
  notificationSendQueue,
  peopleWithRemoved,
  personRoles,
  tripsWithDeleted,
} from "@/db/schema";
import { nowDate } from "@/lib/time/clock";
import { fileScopedShopContext } from "@/test/db";
import { mergeDiverRecords } from "./diver-merge";

const ctx = fileScopedShopContext();

describe("diver merge and subject-bound notification retries", () => {
  it("discards source-bound sealed retries without touching the survivor's retries", async () => {
    const { db, shop } = ctx;
    const [owner] = await db
      .select({ id: peopleWithRemoved.id })
      .from(peopleWithRemoved)
      .innerJoin(personRoles, eq(personRoles.personId, peopleWithRemoved.id))
      .where(and(eq(peopleWithRemoved.shopId, shop.id), eq(personRoles.role, "owner")))
      .limit(1);
    const [source, survivor] = await db
      .insert(peopleWithRemoved)
      .values([
        { shopId: shop.id, fullName: "Maya Rivera", phone: "+1 (305) 555-0142" },
        { shopId: shop.id, fullName: "Maya Rivera", email: "survivor-merge@example.com" },
      ])
      .returning();
    const [trip] = await db
      .select({ id: tripsWithDeleted.id })
      .from(tripsWithDeleted)
      .where(eq(tripsWithDeleted.shopId, shop.id))
      .limit(1);
    if (!owner || !source || !survivor || !trip) throw new Error("merge fixture missing");
    await db.insert(personRoles).values([
      { personId: source.id, role: "diver" },
      { personId: survivor.id, role: "diver" },
    ]);
    const at = nowDate();
    const [sourceRetry] = await db
      .insert(notificationSendQueue)
      .values({
        shopId: shop.id,
        idempotencyKey: `merge-source-${source.id}`,
        payloadSealed: "sealed-source-payload",
        recipientPersonId: source.id,
        status: "queued",
        nextAttemptAt: at,
      })
      .returning({ id: notificationSendQueue.id });
    const [survivorRetry] = await db
      .insert(notificationSendQueue)
      .values({
        shopId: shop.id,
        idempotencyKey: `merge-survivor-${survivor.id}`,
        payloadSealed: "sealed-survivor-payload",
        recipientPersonId: survivor.id,
        status: "queued",
        nextAttemptAt: at,
      })
      .returning({ id: notificationSendQueue.id });
    if (!sourceRetry || !survivorRetry) throw new Error("expected queued retry rows");

    expect(
      await mergeDiverRecords({
        db,
        shopId: shop.id,
        personId: source.id,
        survivorId: survivor.id,
        actorPersonId: owner.id,
      }),
    ).toMatchObject({ ok: true, mergedPersonId: source.id, survivorId: survivor.id });

    const rows = await db
      .select({ id: notificationSendQueue.id })
      .from(notificationSendQueue)
      .where(inArray(notificationSendQueue.id, [sourceRetry.id, survivorRetry.id]));
    expect(rows.map(({ id }) => id)).toEqual([survivorRetry.id]);
  });
});
