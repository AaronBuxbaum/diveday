"use server";

import { z } from "zod";
import {
  acknowledgeReturningDiverReceipt,
  readReturningDiverReceipt,
  revokeReturningDiverReceipt,
  verifyBookingCapability,
} from "@/db/bookings/booking-capabilities";
import { getDb } from "@/db/client";
import { shopIdBySlug } from "@/db/shop-setup/shops";
import { defineTokenAnswer, go, publicDoor } from "@/features/platform/token-action";
import { looksLikeBookingLinkToken } from "@/lib/bookings/booking-link-shape";
import { RETURNING_DIVER_DEVICE_TOKEN_PATTERN } from "@/lib/bookings/returning-diver";
import { isUuid } from "@/lib/platform/uuid";
import { nowDate } from "@/lib/time/clock";

const MAX_DEVICE_SLOTS_PER_REQUEST = 32;

export type ReturningDiverMemoryScope =
  { kind: "shop"; shopSlug: string } | { kind: "readiness"; readinessToken: string };

const validReceiptId = isUuid;
const SHOP_SLUG_SHAPE = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const deviceGeneration = z.string().refine(isUuid);

function validGeneration(value: string | null): boolean {
  return value === null || (typeof value === "string" && isUuid(value));
}

async function resolveScopeShopId(
  db: Awaited<ReturnType<typeof getDb>>,
  scope: ReturningDiverMemoryScope | null | undefined,
): Promise<string | null> {
  if (scope?.kind === "shop") {
    if (typeof scope.shopSlug !== "string" || !SHOP_SLUG_SHAPE.test(scope.shopSlug)) return null;
    return shopIdBySlug(db, scope.shopSlug);
  }
  if (scope?.kind === "readiness" && looksLikeBookingLinkToken(scope.readinessToken)) {
    const capability = await verifyBookingCapability(db, {
      token: scope.readinessToken,
      purpose: "readiness",
    });
    return capability?.shopId ?? null;
  }
  return null;
}

/** The server clock is authoritative for the local memory's 30-day deadline. */
export const getReturningDiverServerTime = defineTokenAnswer({
  door: publicDoor(z.void(), { limits: "nothing-to-guard" }),
  run: async (): Promise<number> => nowDate().getTime(),
});

type DeviceSlots = Array<{ token: string; generation: string | null } | null>;
const scopeArgument = z.custom<ReturningDiverMemoryScope>();

/** Resolve opt-in receipts from opaque, shop-scoped tab slots; identity stays server-bound. */
export const prepareReturningDiverMemories = defineTokenAnswer({
  door: publicDoor(z.tuple([scopeArgument, z.custom<DeviceSlots>()]), {
    limits: "nothing-to-guard",
    unnamed: () => go("/"),
  }),
  closed: () => [],
  failed: { action: "returning_diver_prepare", answer: () => [] },
  run: async ([scope, slots]): Promise<
    Array<{
      deviceToken: string;
      receiptId: string;
      receiptOrder: string;
      deviceGeneration: string | null;
      shopSlug: string;
      diver: { fullName: string; email: string };
      expiresAt: number;
    }>
  > => {
    if (!Array.isArray(slots) || slots.length > MAX_DEVICE_SLOTS_PER_REQUEST) return [];
    const unique = new Map<string, string | null>();
    for (const slot of slots) {
      if (
        typeof slot?.token === "string" &&
        RETURNING_DIVER_DEVICE_TOKEN_PATTERN.test(slot.token) &&
        validGeneration(slot.generation)
      ) {
        unique.set(slot.token, slot.generation);
      }
    }
    const db = await getDb();
    const expectedShopId = await resolveScopeShopId(db, scope);
    if (!expectedShopId) return [];
    const results = await Promise.all(
      [...unique].map(async ([deviceToken, savedGeneration]) => {
        const memory = await readReturningDiverReceipt(db, {
          deviceToken,
          deviceGeneration: savedGeneration,
          expectedShopId,
        });
        return memory && (scope.kind !== "shop" || memory.shopSlug === scope.shopSlug)
          ? {
              deviceToken,
              receiptId: memory.receiptId,
              receiptOrder: memory.receiptOrder,
              deviceGeneration: memory.deviceGeneration,
              shopSlug: memory.shopSlug,
              diver: memory.diver,
              expiresAt: memory.memoryExpiresAt,
            }
          : null;
      }),
    );
    return results.filter((result): result is NonNullable<typeof result> => result !== null);
  },
});

/** Called only after the browser confirms its shop-scoped localStorage write. */
export const acknowledgeReturningDiverMemory = defineTokenAnswer({
  door: publicDoor(
    z.tuple([scopeArgument, z.custom<string>(), z.custom<string>(), z.custom<string | null>()]),
    { limits: "nothing-to-guard", unnamed: () => go("/") },
  ),
  closed: () => false,
  failed: { action: "returning_diver_acknowledge", answer: () => false },
  run: async ([scope, deviceToken, expectedReceiptId, postedGeneration]): Promise<boolean> => {
    if (
      !RETURNING_DIVER_DEVICE_TOKEN_PATTERN.test(deviceToken) ||
      !validReceiptId(expectedReceiptId) ||
      !validGeneration(postedGeneration)
    )
      return false;
    const db = await getDb();
    const expectedShopId = await resolveScopeShopId(db, scope);
    if (!expectedShopId) return false;
    return await acknowledgeReturningDiverReceipt(db, {
      deviceToken,
      expectedReceiptId,
      deviceGeneration: postedGeneration,
      expectedShopId,
    });
  },
});

/** A receipt row supplies the shop binding; callers cannot select a shop. */
export const revokeClearedReturningDiverReceipt = defineTokenAnswer({
  door: publicDoor(
    z.tuple([
      z.string().regex(SHOP_SLUG_SHAPE),
      z.string().regex(RETURNING_DIVER_DEVICE_TOKEN_PATTERN),
      deviceGeneration.nullable(),
      deviceGeneration,
    ]),
    { limits: "nothing-to-guard", unnamed: () => go("/") },
  ),
  closed: () => false,
  failed: { action: "returning_diver_revoke", answer: () => false },
  run: async ([shopSlug, deviceToken, previousDeviceGeneration, nextDeviceGeneration]) => {
    const db = await getDb();
    const expectedShopId = await shopIdBySlug(db, shopSlug);
    if (!expectedShopId) return false;
    return await revokeReturningDiverReceipt(db, {
      deviceToken,
      expectedShopId,
      previousDeviceGeneration,
      nextDeviceGeneration,
    });
  },
});
