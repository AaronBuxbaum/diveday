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

/**
 * The diver-facing half of the readiness engine. `readiness.ts` decides in
 * staff/safety language whether a diver can board; this turns that same result
 * into a calm, plain-language checklist a diver reads on their phone — what's
 * done, what's on them, and what the shop is handling. It never re-decides
 * readiness; it only re-voices the blockers the engine already produced.
 */

export type ChecklistState = "done" | "action" | "waiting";

/** Reuses the engine's canonical blocker families so no view can diverge. */
export type ChecklistCategory = BlockerCategory;

/**
 * Every distinct sentence the diver checklist can show. Most are a
 * `ReadinessBlockerCode` (the engine's own blocker, re-voiced for a diver —
 * see `src/i18n/readiness-summary-labels.ts`); the rest cover the "nothing
 * left in this category" and multi-card states that have no blocker of their
 * own.
 */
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
  /**
   * The worst blocker's code, so a transactional surface can offer the exact
   * action it enables (sign the waiver, pay the balance). Absent on a done item.
   */
  code?: ReadinessBlockerCode;
  /**
   * **Every** blocker in this category that is on the diver, worst first —
   * because a category is one *line* but can be several *jobs*. A diver short a
   * level card, a Deep card and a nitrox card has one certification row and
   * three things to send, and `code` alone can only name the first: the
   * readiness page reads this to put an entry form under each one, rather than
   * clearing them one page-load at a time. Empty on a done item, and on a
   * category whose only blockers are the shop's to finish.
   */
  actionable: readonly ReadinessBlocker[];
};

/**
 * Whether a blocker is on the diver ("action") or on the shop ("waiting").
 * Verification, review, and setup are the shop's to finish; signing, bringing a
 * card, and paying are the diver's. Kept honest so the page never nags a diver
 * about something only staff can clear.
 */
const BLOCKER_STATE: Record<ReadinessBlockerCode, "action" | "waiting"> = {
  requirements_not_configured: "waiting",
  readiness_unavailable: "waiting",
  // Gentle and non-accusatory: this often just means a family sharing one
  // inbox. The shop clears it; there is nothing for the diver to do.
  identity_unconfirmed: "waiting",
  // Names the real reason (H-20260724-minimum-age-gate-fail, product-owner decision 2026-07-25). This
  // was word-for-word the `identity_unconfirmed` line until then, on the
  // reasoning that a `course_min_age` disclosure lets anyone who can guess
  // an email learn whether that email belongs to a child under a course's
  // minimum age (10/12/15/18) — the same oracle the public booking refusal
  // was pulled for, one step later.
  //
  // Naming it here is a *known, accepted* narrowing of that protection, not
  // a closure of it: on the public door — the only one an attacker has —
  // `identity_unconfirmed` is raised solely by a submitted name that doesn't
  // match the name already on file (H-20260724-one-person-per-email, `!nameMatches`), so an attacker who
  // already knows the child's real name — arguably the more concerning,
  // targeted case — gets `nameMatches: true` on the very first request and
  // never trips it. The blocker's second raiser, a staffer tapping a name off
  // the counter's match prompt (issue #1556, `BookingPerson.fromNameMatch`),
  // is behind a staff session and reachable by nobody probing from outside.
  // `buildDiverChecklist` picks the setup bucket's *first* blocker, and
  // `calculateReadiness` always pushes `identity_unconfirmed` before
  // `under_minimum_age` (src/lib/boarding/readiness.ts) — so this copy is only ever
  // shown when no identity mismatch is present, and the mismatched-name case
  // still gets the generic line above. The known-name case does not. The
  // product owner chose this trade for the common case's clarity, with the
  // gap written down rather than silently accepted. See H-20260724-minimum-age-gate-fail,
  // docs/product/human-decisions/.
  under_minimum_age: "waiting",
  // A waiver goes out the moment a diver joins, so this state is the rare
  // leftover — a link that never issued (a delivery hiccup, or a waiver turned
  // on after booking). Stay honest: don't claim an email is coming; the shop
  // can hand over the link on arrival.
  waiver_not_sent: "waiting",
  // No email claim: in a no-email deployment the link was issued but never
  // sent, and on the readiness page the release is signed in place.
  waiver_pending: "action",
  // "action": the diver signed once and signs again in place on the
  // readiness page (issue #2743).
  waiver_lapsed: "action",
  // "action", like `waiver_lapsed`: the diver signs again in place on the
  // readiness page, today, while the old release still stands.
  waiver_runs_out: "action",
  medical_review: "waiting",
  // "waiting", like the hold it settles: there has never been anything here for
  // the diver to do, and a refusal is the one state where that is most
  // emphatically true.
  medical_not_cleared: "waiting",
  // "waiting": a release changed after signing is the shop's to investigate
  // (issue #3885); nothing on the diver's page fixes it.
  waiver_seal_failed: "waiting",
  // "action", like `waiver_lapsed`: the fix is a fresh release the readiness
  // page opens in place, and the parent holding this page is the person
  // who has to sign it (ADR 20260907-guardian-co-signature).
  guardian_signature_missing: "action",
  // The student signs it on this very page (ADR 20261008-course-forms).
  course_form_unsigned: "action",
  course_form_guardian_missing: "action",
  // The shop fixes its own mark; the diver has nothing to do.
  training_mark_invalid: "waiting",
  certification_missing: "action",
  certification_pending: "waiting",
  // The diver can bring the card at check-in. Staff still owe a sighting;
  // the boarding blocker remains, but entering a number online is optional.
  certification_self_declared: "waiting",
  certification_insufficient: "action",
  // "waiting": the diver's part is finishing the course they are booked on,
  // and the card is the instructor's to issue.
  certification_in_training: "waiting",
  // "waiting": the diver has answered. What is left is the shop's call
  // before the day, and nothing on this page can make it.
  certification_not_yet: "waiting",
  specialty_missing: "action",
  specialty_pending: "waiting",
  // "waiting", not "action": the card is on file and came across in the shop's
  // migration — there is nothing for the diver to send, only a staff confirm.
  specialty_import_unconfirmed: "waiting",
  nitrox_missing: "action",
  nitrox_pending: "waiting",
  nitrox_self_declared: "action",
  payment_due: "action",
  payment_refunded: "action",
};

/** The strongest blocker in a category wins the item's state and copy. */
function worstBlocker(blockers: readonly ReadinessBlocker[]): ReadinessBlocker | null {
  // "action" outranks "waiting" so the diver sees what's on them first.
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
 * A short, ordered checklist a diver can read at a glance. A category appears
 * when the trip gates on it or when the readiness engine raised a blocker for it
 * (so a dive-site-composed cert gate is never dropped), each as one line. A
 * setup/unavailable blocker collapses the whole checklist to a single reassuring
 * line, because there is nothing the diver can act on until the shop finishes.
 */
export function buildDiverChecklist(
  requirement: TripRequirement | null,
  readiness: ReadinessResult,
  /**
   * Whose checklist it is. A snorkeler or rider is asked for no card, so the
   * trip's level is not theirs to be told "verified and on file" about; their
   * certification line appears only if the engine raised a blocker for it.
   * A seat the shop states as free owes no payment (`statedFree`, the engine's
   * own waiver of the gate), so it is never told "Paid up". A seat whose
   * standing training mark lowered the card to nothing (`trainingNoCardAsked`)
   * is never told a card is "on file": none was asked.
   */
  seat: {
    participantType?: ParticipantType;
    statedFree?: boolean;
    trainingNoCardAsked?: boolean;
  } = {},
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
        // Nothing here is the diver's to send — a setup blocker is the shop
        // finishing its own configuration.
        actionable: [],
      },
    ];
  }

  // Show a category when the trip gates on it OR when a blocker exists for it.
  // The readiness engine composes the dive *site's* cert/nitrox gate into the
  // result, so a trip whose own requirement leaves those fields blank can still
  // block on the site's rules. Surfacing on blocker-presence keeps the diver's
  // checklist honest instead of silently dropping a card they must bring.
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
    // A diver short several cards needs to know it's more than one thing — one
    // generic "share your card" line would leave them thinking a single card clears it.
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
 * Codes for pre-trip preparation, including bringing a declared card to the dock.
 * An ordinary "waiting" blocker
 * (verification, medical review) is the shop's to finish, so it never appears
 * here as a to-do the diver can't complete. A code, never a phrase: the
 * caller (`src/features/messages/reminders.ts`'s SMS/email composition) resolves each one
 * through `src/i18n/reminder-labels.ts` against the recipient shop's locale
 * (docs ADR 20260731-notification-locale).
 *
 * The single source of truth for this set — `notificationSchema`
 * (`src/lib/messages/notifications/index.ts`) derives its runtime-validated
 * `reminderActionCodeSchema` from this same array, so the type-level and
 * Zod-level lists can't drift apart.
 *
 * Every code here is safe to name *because a reminder never carries a waiver
 * token*: the only link either channel sends is `readinessUrl`, a `readiness`
 * capability minted fresh at send time (`src/features/messages/reminders.ts`), whose page
 * opens the release in place. Any future change that embeds a waiver link in a
 * reminder must mint it fresh; mailing a diver a link that already opens
 * nothing is the failure mode this note exists to prevent.
 */
export const REMINDER_ACTION_CODES = [
  "waiver_pending",
  // The reminder links the readiness page, never a waiver token, and that
  // page opens the fresh release.
  "waiver_lapsed",
  "waiver_runs_out",
  // Signed on the readiness page the reminder links to; no token of its own
  // ever rides in the message (ADR 20261008-course-forms).
  "course_form_unsigned",
  "course_form_guardian_missing",
  "certification_missing",
  "certification_insufficient",
  // The two a diver now reaches the week before a dive with, since a stated
  // card buys the seat and the sighting is still owed (ADR
  // 20260820-attested-at-booking-verified-at-boarding). Without them the diver
  // this policy creates heard about the outstanding card once, on the
  // confirmation screen, and then got a week of reminders naming nothing —
  // a warm "see you Saturday" over the one item the whole design rests on
  // (`dive-domain-expert`, 2026-08-20).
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
 * What a pre-trip reminder should name for one booking: the diver's own
 * outstanding actions and whether a medical answer is under review. Derived from
 * the same checklist the diver page shows, so the reminder never diverges from
 * what the engine decided. A fully-ready diver yields no items and no medical
 * flag, so the reminder stays a warm nudge instead of a false to-do.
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
