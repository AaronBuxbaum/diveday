import { KIND_SEVERITY, type TodayActionKind } from "@/lib/day/today-kinds";
import type { ReadinessBlocker } from "./readiness";
import {
  READINESS_BLOCKERS,
  type ReadinessBlockerCode,
  type WaiverBatchCode,
} from "./readiness-blocker-codes";

/**
 * Points a blocked diver's worst blocker at the surface that clears it, shared by the counter's
 * blocked rows and the Today queue through `blockerDestination`.
 */

export function isWaiverCode(code: ReadinessBlockerCode): code is WaiverBatchCode {
  return READINESS_BLOCKERS[code].batchKey !== null;
}

/** A diver with several blockers is one row: the hardest is the headline, the rest detail. */
export function primaryBlocker(blockers: readonly ReadinessBlocker[]): ReadinessBlocker | null {
  let best: ReadinessBlocker | null = null;
  for (const blocker of blockers) {
    if (!best) {
      best = blocker;
      continue;
    }
    const candidate = KIND_SEVERITY[READINESS_BLOCKERS[blocker.code].todayKind];
    if (candidate < KIND_SEVERITY[READINESS_BLOCKERS[best.code].todayKind]) best = blocker;
  }
  return best;
}

/**
 * Which words a blocked row's action wears: a waiver row sends in place and keeps the verb; every
 * other row points. `blockerLabelCopy` (`src/i18n/today-labels.ts`) turns it into a `Copy`.
 */
export type BlockerLabelRef =
  | { how: "send"; code: ReadinessBlockerCode }
  | { how: "point"; target: "trip" | "diver"; fullName: string };

export type BlockerDestination = {
  blocker: ReadinessBlocker;
  kind: TodayActionKind;
  target: "trip" | "diver";
  sendsWaiver: boolean;
  /** The words, as a reference the renderer resolves: this module decides the fix, not the language. */
  label: BlockerLabelRef;
  href: string;
};

export type BlockerDestinationContext = {
  shopSlug: string;
  tripId: string;
  personId: string;
  bookingId: string;
  fullName: string;
};

export function blockerDestination(
  blockers: readonly ReadinessBlocker[],
  ctx: BlockerDestinationContext,
): BlockerDestination | null {
  const blocker = primaryBlocker(blockers);
  if (!blocker) return null;
  const { todayKind: kind, fixTarget: target } = READINESS_BLOCKERS[blocker.code];
  const sendsWaiver = isWaiverCode(blocker.code);
  return {
    blocker,
    kind,
    target,
    sendsWaiver,
    // A card row only opens the person record, so it points rather than acts.
    label: sendsWaiver
      ? { how: "send", code: blocker.code }
      : { how: "point", target, fullName: ctx.fullName },
    href:
      target === "diver"
        ? `/shop/${ctx.shopSlug}/divers/${ctx.personId}`
        : `/shop/${ctx.shopSlug}/trips/${ctx.tripId}#booking-${ctx.bookingId}`,
  };
}

/** A blocked row's one action: `sendsWaiver` posts in place (`bookingId`); every other row navigates to `href`. */
export type BlockerFix = {
  label: BlockerLabelRef;
  href: string;
  sendsWaiver: boolean;
  bookingId: string;
};

/**
 * The one-tap fix for a diver's worst blocker, shaped from `blockerDestination`. The label is a
 * reference the renderer resolves, so nothing here defaults to English.
 */
export function blockerFixFor(
  blockers: readonly ReadinessBlocker[],
  ctx: BlockerDestinationContext,
): BlockerFix | null {
  const destination = blockerDestination(blockers, ctx);
  if (!destination) return null;
  return {
    label: destination.label,
    href: destination.href,
    sendsWaiver: destination.sendsWaiver,
    bookingId: ctx.bookingId,
  };
}
