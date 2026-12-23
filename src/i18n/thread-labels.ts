import type { ReadinessBlockerCode } from "@/lib/boarding/readiness";
import type { ThreadStep, ThreadStepId, ThreadStepState } from "@/lib/boarding/thread-steps";
import { keysOf } from "@/lib/platform/typed-record";
import type { DiverMessageKey } from "./messages";

/**
 * The diver's thread, in words (ADR 20260827-the-divers-thread, decision 3).
 *
 * `src/lib/boarding/thread-steps.ts` returns ids and states and no copy at all, exactly
 * as `readiness-summary.ts` returns codes — this is the one place either
 * becomes a sentence, so a step cannot be named two ways on two surfaces.
 *
 * **The step asks in a divemaster's words, never a checkpoint's.** These are
 * deliberately not the retired `ready.checklistCategory*` nouns ("Waiver",
 * "Certification", "Payment"): a diver walking their own thread is being asked
 * to do a thing, not shown the name of a compliance bucket.
 */
export const THREAD_STEP_TITLE_KEYS: Record<ThreadStepId, DiverMessageKey> = {
  sign: "thread.stepSign",
  certification: "thread.stepCertification",
  pay: "thread.stepPay",
  gear: "thread.stepGear",
  // The gear step's other spelling, for the diver whose sizes the shop was
  // already holding (ADR 20260904-reef-all-the-way-down, D15). One slot, and a
  // question rather than a noun, because that is what is genuinely being asked.
  changes: "thread.stepChanges",
  dayof: "thread.stepDayOf",
};

/**
 * The state in words beside the mark that carries its colour — the
 * accessibility commitment ADR 20260827-clearwater-surface-language keeps
 * verbatim ("every colour-carried state also carries a word").
 *
 * `done` has no entry: a settled step's word is its own settled line ("Signed
 * and on file", "Your sizes are with the crew"), which says more than "Done"
 * and is what `SettledCheck` is handed. A word for a state that already
 * speaks would be the caption the copy-restraint filter deletes.
 */
export const THREAD_STEP_STATE_KEYS: Record<Exclude<ThreadStepState, "done">, DiverMessageKey> = {
  your_turn: "ready.stateAction",
  with_shop: "ready.stateWaiting",
};

/**
 * The certification step's sentence, for **every** code `READINESS_BLOCKERS` category
 * files under "certification" — the shop-side waits included, so a diver
 * whose card is already in is never asked to add it again (the test walks
 * the category, so a new code without a sentence fails it). Only an item with
 * no code at all falls back to the step's plain ask.
 */
export type CertificationNextCode = Extract<
  ReadinessBlockerCode,
  | "certification_missing"
  | "certification_pending"
  | "certification_self_declared"
  | "certification_insufficient"
  | "certification_in_training"
  | "certification_not_yet"
  | "specialty_missing"
  | "specialty_pending"
  | "specialty_import_unconfirmed"
  | "nitrox_missing"
  | "nitrox_pending"
  | "nitrox_self_declared"
>;

export const CERTIFICATION_NEXT_KEYS: Record<CertificationNextCode, DiverMessageKey> = {
  certification_missing: "thread.next.certification",
  certification_pending: "thread.next.cardWithShop",
  certification_self_declared: "thread.next.certification",
  certification_insufficient: "thread.next.certificationLevel",
  // The card is the instructor's to issue; the diver's part is the course.
  certification_in_training: "thread.next.certificationInTraining",
  // The diver has answered; the crew's conversation at the dock is next.
  certification_not_yet: "thread.next.certificationNotYet",
  specialty_missing: "thread.next.specialty",
  specialty_pending: "thread.next.cardWithShop",
  specialty_import_unconfirmed: "thread.next.cardWithShop",
  nitrox_missing: "thread.next.nitrox",
  nitrox_pending: "thread.next.cardWithShop",
  nitrox_self_declared: "thread.next.nitrox",
};

/**
 * The sign step's sentence, for every code `READINESS_BLOCKERS` category files under
 * "waiver": the release, the medical hold that rides on it, and the course
 * forms that share the step (ADR 20261008-course-forms).
 */
export type SignNextCode = Extract<
  ReadinessBlockerCode,
  | "waiver_not_sent"
  | "waiver_lapsed"
  | "waiver_runs_out"
  | "waiver_pending"
  | "waiver_seal_failed"
  | "medical_review"
  | "medical_not_cleared"
  | "guardian_signature_missing"
  | "course_form_unsigned"
  | "course_form_guardian_missing"
>;

export const SIGN_NEXT_KEYS: Record<SignNextCode, DiverMessageKey> = {
  // No link ever issued; the honest ask is the shop, not an email we can't promise.
  waiver_not_sent: "thread.next.askForWaiver",
  // Signed once already: the same fresh link an expired one needs.
  waiver_lapsed: "thread.next.freshWaiver",
  waiver_runs_out: "thread.next.freshWaiver",
  waiver_pending: "thread.next.signWaiver",
  // The release on file changed after signing: the diver signs
  // again on a link only the shop can send, and this page, open to whoever
  // holds the link, never says the record changed.
  waiver_seal_failed: "thread.next.askForWaiver",
  medical_review: "thread.next.medical",
  medical_not_cleared: "thread.next.medical",
  guardian_signature_missing: "thread.next.signGuardian",
  course_form_unsigned: "thread.next.signForms",
  course_form_guardian_missing: "thread.next.signFormsGuardian",
};

export function threadNextKey(step: Pick<ThreadStep, "id" | "item">): DiverMessageKey {
  if (step.id === "sign") {
    // The release is on file and the course forms are what is left.
    if (step.item?.state === "done") return "thread.next.signForms";
    const code = keysOf(SIGN_NEXT_KEYS).find((known) => known === step.item?.code);
    return code ? SIGN_NEXT_KEYS[code] : "thread.next.signWaiver";
  }
  if (step.id === "certification") {
    // Several cards short is one row with several jobs; name them together.
    if (step.item?.detailCode === "certification_multiple_needed") {
      return "thread.next.certificationMultiple";
    }
    const code = keysOf(CERTIFICATION_NEXT_KEYS).find((known) => known === step.item?.code);
    return code ? CERTIFICATION_NEXT_KEYS[code] : "thread.next.certification";
  }
  return `thread.next.${step.id}`;
}
