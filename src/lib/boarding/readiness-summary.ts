import type { TripRequirement } from "@/db/schema";
import { isDiver, type ParticipantType } from "@/lib/bookings/participant-types";
import { NO_REQUIREMENT, requirementDemandsNothing } from "@/lib/waivers/requirement";
import {
  BLOCKER_CATEGORY,
  type BlockerCategory,
  type ReadinessBlocker,
  type ReadinessBlockerCode,
  type ReadinessResult,
} from "./readiness";

/** The diver-facing re-voicing of the readiness result as a checklist; it never re-decides readiness. */

export type ChecklistState = "done" | "action" | "waiting";

/** Reuses the engine's canonical blocker families so no view can diverge. */
type ChecklistCategory = BlockerCategory;

/** Every sentence the checklist can show: mostly re-voiced blocker codes, plus done and multi-card states. */
export type ChecklistDetailCode =
  | ReadinessBlockerCode
  | "waiver_done"
  | "certification_done"
  | "certification_training_dive"
  | "payment_done"
  | "certification_multiple_needed"
  | "setup_generic";

export type DiverChecklistItem = {
  category: ChecklistCategory;
  state: ChecklistState;
  /** Resolved to a sentence via `src/i18n/readiness-summary-labels.ts`, never here. */
  detailCode: ChecklistDetailCode;
  /** The worst blocker's code, so a surface can offer the action it enables. Absent when done. */
  code?: ReadinessBlockerCode;
  /** Every blocker in this category on the diver, worst first: one line can be several jobs. */
  actionable: readonly ReadinessBlocker[];
};

/** Whether a blocker is the diver's ("action") or the shop's ("waiting"), so the page never nags about staff work. */
const BLOCKER_STATE: Record<ReadinessBlockerCode, "action" | "waiting"> = {
  requirements_not_configured: "waiting",
  readiness_unavailable: "waiting",
  // Often a family sharing one inbox; the shop clears it.
  identity_unconfirmed: "waiting",
  // Names the real reason: a known, accepted narrowing of the child-email oracle (H-20260724-minimum-age-gate-fail).
  // Shown only when no identity mismatch is present, since `identity_unconfirmed` is pushed first.
  under_minimum_age: "waiting",
  // Rare leftover (a link that never issued); never claim an email is coming.
  waiver_not_sent: "waiting",
  // No email claim: the release is signed in place on the readiness page.
  waiver_pending: "action",
  waiver_lapsed: "action",
  waiver_runs_out: "action",
  medical_review: "waiting",
  medical_not_cleared: "waiting",
  waiver_seal_failed: "waiting",
  // The parent holding this page signs the fresh release (ADR 20260907-guardian-co-signature).
  guardian_signature_missing: "action",
  // The student signs it on this very page (ADR 20261008-course-forms).
  course_form_unsigned: "action",
  course_form_guardian_missing: "action",
  // The shop fixes its own mark; the diver has nothing to do.
  training_mark_invalid: "waiting",
  certification_missing: "action",
  certification_pending: "waiting",
  // A sighting is still owed at check-in; entering a number online is optional.
  certification_self_declared: "waiting",
  certification_insufficient: "action",
  certification_in_training: "waiting",
  certification_not_yet: "waiting",
  specialty_missing: "action",
  specialty_pending: "waiting",
  // Card on file from the migration; only a staff confirm is left.
  specialty_import_unconfirmed: "waiting",
  nitrox_missing: "action",
  nitrox_pending: "waiting",
  nitrox_self_declared: "action",
  payment_due: "action",
  payment_refunded: "action",
};

/** The strongest blocker in a category wins the item's state and copy. */
function worstBlocker(blockers: readonly ReadinessBlocker[]): ReadinessBlocker | null {
  let best: ReadinessBlocker | null = null;
  for (const blocker of blockers) {
    if (!best) {
      best = blocker;
      continue;
    }
    if (BLOCKER_STATE[blocker.code] === "action" && BLOCKER_STATE[best.code] === "waiting") {
      best = blocker;
    }
  }
  return best;
}

/**
 * A short ordered checklist: a category appears when the trip gates on it or a blocker was raised (so a
 * site-composed gate is never dropped). A setup blocker collapses it to one reassuring line.
 */
export function buildDiverChecklist(
  requirement: TripRequirement | null,
  readiness: ReadinessResult,
  /**
   * Whose checklist: a snorkeler or rider sees certification only if blocked; a `statedFree` seat is
   * never told "Paid up"; a seat whose training mark asked no card is never told one is on file.
   */
  seat: {
    participantType: ParticipantType;
    statedFree?: boolean;
    trainingNoCardAsked?: boolean;
  },
): DiverChecklistItem[] {
  const { participantType, statedFree = false, trainingNoCardAsked = false } = seat;
  const byCategory = new Map<ChecklistCategory, ReadinessBlocker[]>();
  for (const blocker of readiness.blockers) {
    const category = BLOCKER_CATEGORY[blocker.code];
    const list = byCategory.get(category) ?? [];
    list.push(blocker);
    byCategory.set(category, list);
  }

  const setupBlockers = byCategory.get("setup");
  if (!requirement || setupBlockers) {
    const blocker = setupBlockers?.[0];
    return [
      {
        category: "setup",
        state: "waiting",
        detailCode: blocker ? blocker.code : "setup_generic",
        actionable: [],
      },
    ];
  }

  // Also on blocker presence: the engine composes the site's gates even when the trip leaves them blank.
  const gated = new Set<Exclude<ChecklistCategory, "setup">>();
  if (requirement.requiresWaiver) gated.add("waiver");
  const cardAsked = isDiver(participantType) ? requirement : NO_REQUIREMENT;
  if (!requirementDemandsNothing(cardAsked)) gated.add("certification");
  const paymentFree = statedFree && !isDiver(participantType);
  if (requirement.requiresPayment && !paymentFree) gated.add("payment");
  for (const category of byCategory.keys()) {
    if (category !== "setup") gated.add(category);
  }

  const DONE_DETAIL_CODE: Record<Exclude<ChecklistCategory, "setup">, ChecklistDetailCode> = {
    waiver: "waiver_done",
    certification: "certification_done",
    payment: "payment_done",
  };

  const items: DiverChecklistItem[] = [];
  for (const category of ["waiver", "certification", "payment"] as const) {
    if (!gated.has(category)) continue;
    const blockers = byCategory.get(category) ?? [];
    const blocker = worstBlocker(blockers);
    if (!blocker) {
      items.push({
        category,
        state: "done",
        detailCode:
          category === "certification" && trainingNoCardAsked
            ? "certification_training_dive"
            : DONE_DETAIL_CODE[category],
        actionable: [],
      });
      continue;
    }
    const state = BLOCKER_STATE[blocker.code];
    const actionable = blockers.filter((b) => BLOCKER_STATE[b.code] === "action");
    const detailCode: ChecklistDetailCode =
      category === "certification" && actionable.length > 1
        ? "certification_multiple_needed"
        : blocker.code;
    items.push({ category, state, detailCode, code: blocker.code, actionable });
  }
  return items;
}

/**
 * Codes for pre-trip preparation the diver can do, resolved by the reminder composer through
 * `src/i18n/reminder-labels.ts` (ADR 20260731-notification-locale); `reminderActionCodeSchema` derives
 * from this array. Safe to name because a reminder carries no waiver token, only a freshly minted
 * `readinessUrl`; any waiver link added to a reminder must also be minted fresh.
 */
export const REMINDER_ACTION_CODES = [
  "waiver_pending",
  "waiver_lapsed",
  "waiver_runs_out",
  // Signed on the linked readiness page (ADR 20261008-course-forms).
  "course_form_unsigned",
  "course_form_guardian_missing",
  "certification_missing",
  "certification_insufficient",
  // A stated card buys the seat; the sighting is still owed (ADR 20260820-attested-at-booking-verified-at-boarding).
  "certification_self_declared",
  "nitrox_self_declared",
  "specialty_missing",
  "nitrox_missing",
  "payment_due",
] as const;

export type ReminderActionCode = (typeof REMINDER_ACTION_CODES)[number];

const REMINDER_ACTIONABLE_CODES: ReadonlySet<ReminderActionCode> = new Set(REMINDER_ACTION_CODES);

function isReminderActionCode(code: ReadinessBlockerCode): code is ReminderActionCode {
  return REMINDER_ACTIONABLE_CODES.has(code as ReminderActionCode);
}

export type ReminderReadiness = {
  /** What's still on the diver, as codes — resolve via `reminderActionText`. */
  outstanding: ReminderActionCode[];
  /** True when a medical answer needs review — a doctor's sign-off may block boarding. */
  medicalReview: boolean;
};

/**
 * What a pre-trip reminder names for one booking, from the same checklist the diver page shows.
 * A fully ready diver yields nothing, so the reminder stays a nudge.
 */
export function reminderReadiness(items: readonly DiverChecklistItem[]): ReminderReadiness {
  const outstanding: ReminderActionCode[] = [];
  let medicalReview = false;
  for (const item of items) {
    if (item.code === "medical_review") medicalReview = true;
    if (
      item.code &&
      (item.state === "action" || item.code === "certification_self_declared") &&
      isReminderActionCode(item.code)
    ) {
      outstanding.push(item.code);
    }
  }
  return { outstanding, medicalReview };
}
