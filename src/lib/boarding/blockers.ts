import type { WaiverBatchCode } from "@/i18n/today-labels";
import { KIND_SEVERITY, type TodayActionKind } from "@/lib/day/today-kinds";
import type { ReadinessBlocker, ReadinessBlockerCode } from "./readiness";

/**
 * Points a blocked diver's worst blocker at the surface that clears it, shared by the counter's
 * blocked rows and the Today queue through `blockerDestination`.
 */

/**
 * Blocker codes a one-tap send resolves, including a minor's solo signature and a lapsed release:
 * neither stands, so the tap mints a fresh link (ADR 20260907-guardian-co-signature).
 */
const WAIVER_CODES = new Set<ReadinessBlockerCode>([
  "waiver_not_sent",
  "waiver_lapsed",
  "waiver_runs_out",
  "waiver_pending",
  "guardian_signature_missing",
]);

export function isWaiverCode(code: ReadinessBlockerCode): code is WaiverBatchCode {
  return WAIVER_CODES.has(code);
}

/**
 * Each blocker's fixing surface: cards on the person record, waiver/payment/requirements on the
 * roster. Words in `src/i18n/today-labels.ts` (`BLOCKER_ACTION_LABEL_KEYS`).
 */
export const BLOCKER_ACTIONS: Record<
  ReadinessBlockerCode,
  { kind: TodayActionKind; target: "trip" | "diver" }
> = {
  requirements_not_configured: { kind: "requirements", target: "trip" },
  identity_unconfirmed: { kind: "identity", target: "trip" },
  // The diver: a corrected birth date or a family conversation.
  under_minimum_age: { kind: "certification", target: "diver" },
  waiver_not_sent: { kind: "waiver", target: "trip" },
  waiver_lapsed: { kind: "waiver", target: "trip" },
  waiver_runs_out: { kind: "waiver", target: "trip" },
  waiver_pending: { kind: "waiver", target: "trip" },
  // The diver: physician clearance is recorded on their own record.
  medical_review: { kind: "medical_review", target: "diver" },
  // The diver: a refusal's work (tell, move, refund) is about the person.
  medical_not_cleared: { kind: "medical_not_cleared", target: "diver" },
  // Investigated on the diver's record; a one-tap send is no fix while a signed one stands.
  waiver_seal_failed: { kind: "waiver", target: "diver" },
  guardian_signature_missing: { kind: "waiver", target: "trip" },
  // The roster is where a paper copy is recorded and the link is sent.
  course_form_unsigned: { kind: "waiver", target: "trip" },
  course_form_guardian_missing: { kind: "waiver", target: "trip" },
  // The mark is fixed or cleared on the departure's own roster.
  training_mark_invalid: { kind: "waiver", target: "trip" },
  certification_missing: { kind: "certification", target: "diver" },
  certification_pending: { kind: "certification", target: "diver" },
  certification_self_declared: { kind: "certification", target: "diver" },
  certification_insufficient: { kind: "certification", target: "diver" },
  certification_not_yet: { kind: "certification", target: "diver" },
  certification_in_training: { kind: "certification", target: "diver" },
  specialty_missing: { kind: "certification", target: "diver" },
  specialty_pending: { kind: "certification", target: "diver" },
  // One tap from clearing (ADR 20260725-import-specialty-cards).
  specialty_import_unconfirmed: { kind: "certification", target: "diver" },
  nitrox_missing: { kind: "certification", target: "diver" },
  nitrox_pending: { kind: "certification", target: "diver" },
  nitrox_self_declared: { kind: "certification", target: "diver" },
  payment_due: { kind: "payment", target: "trip" },
  payment_refunded: { kind: "payment", target: "trip" },
  readiness_unavailable: { kind: "readiness_unavailable", target: "trip" },
};

/** A diver with several blockers is one row: the hardest is the headline, the rest detail. */
export function primaryBlocker(blockers: readonly ReadinessBlocker[]): ReadinessBlocker | null {
  let best: ReadinessBlocker | null = null;
  for (const blocker of blockers) {
    if (!best) {
      best = blocker;
      continue;
    }
    const candidate = KIND_SEVERITY[BLOCKER_ACTIONS[blocker.code].kind];
    if (candidate < KIND_SEVERITY[BLOCKER_ACTIONS[best.code].kind]) best = blocker;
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
  const { kind, target } = BLOCKER_ACTIONS[blocker.code];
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
