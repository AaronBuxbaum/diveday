"use client";

import { usePathname } from "next/navigation";
import {
  acknowledgeReturningDiverMemory,
  prepareReturningDiverMemories,
  type ReturningDiverMemoryScope,
  revokeClearedReturningDiverReceipt,
} from "@/app/actions/returning-diver-memory";
import { usePathVisit } from "@/components/use-path-visit";
import { useReturningDiverClears } from "@/components/use-returning-diver-clears";
import { looksLikeBookingLinkToken } from "@/lib/bookings/booking-link-shape";
import {
  getReturningDiverDeviceSlots,
  saveReturningDiver,
  snapshotReturningDiverClearGenerations,
} from "@/lib/bookings/returning-diver";

function scopeForPublicPath(pathname: string): ReturningDiverMemoryScope | null {
  const shopMatch = /^\/s\/([a-z0-9]+(?:-[a-z0-9]+)*)(?:\/|$)/.exec(pathname);
  if (shopMatch?.[1]) return { kind: "shop", shopSlug: shopMatch[1] };
  const readyMatch = /^\/ready\/([^/]+)\/?$/.exec(pathname);
  if (looksLikeBookingLinkToken(readyMatch?.[1])) {
    return { kind: "readiness", readinessToken: readyMatch[1] };
  }
  return null;
}

async function retryMemories(
  scope: ReturningDiverMemoryScope,
  stillHere: () => boolean,
): Promise<void> {
  const slots = getReturningDiverDeviceSlots(scope.kind === "shop" ? scope.shopSlug : undefined);
  if (slots.length === 0) return;
  const memories = await prepareReturningDiverMemories(scope, slots);
  if (!stillHere()) return;
  await Promise.all(
    memories.map(async (memory) => {
      if (scope.kind === "shop" && memory.shopSlug !== scope.shopSlug) return;
      const slot = slots.find(({ token }) => token === memory.deviceToken);
      if (!slot) return;
      const saved = saveReturningDiver(memory.shopSlug, memory.diver, memory.expiresAt, undefined, {
        id: memory.receiptId,
        order: memory.receiptOrder,
        generationAtStart: memory.deviceGeneration,
      });
      // A clear is final: revoke its server receipt so a cloned tab or a
      // lost local marker cannot retry this now-withdrawn consent.
      if (saved === "cleared" && stillHere()) {
        const generation = snapshotReturningDiverClearGenerations()?.[memory.shopSlug];
        if (generation)
          await revokeClearedReturningDiverReceipt(
            memory.shopSlug,
            memory.deviceToken,
            memory.deviceGeneration,
            generation,
          );
      } else if (saved === "saved" && stillHere()) {
        await acknowledgeReturningDiverMemory(
          scope,
          memory.deviceToken,
          memory.receiptId,
          memory.deviceGeneration,
        );
      }
    }),
  );
}

/**
 * Retries an opted-in write on same-origin public navigation; renders nothing.
 * Browser shutdown before hydration still cannot guarantee the local write.
 */
export function RetryReturningDiverMemory() {
  useReturningDiverClears(({ shopSlug, deviceToken, generation, previousGeneration }) => {
    if (deviceToken)
      void revokeClearedReturningDiverReceipt(
        shopSlug,
        deviceToken,
        previousGeneration,
        generation,
      );
  });

  usePathVisit(usePathname(), (pathname, stillHere) => {
    const scope = scopeForPublicPath(pathname);
    if (!scope) return;
    void retryMemories(scope, stillHere).catch(() => {
      // This optional memory retry never affects navigation or a booking.
    });
  });

  return null;
}
