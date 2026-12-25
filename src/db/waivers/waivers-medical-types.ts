import type { MedicalReferralItem, PublishedMedicalForm } from "@/lib/waivers/medical";

/**
 * **Which way the physician answered.** The RSTC Physician's Evaluation Form
 * has two outcomes.
 *
 * `not_cleared` is not a weaker clearance: it is the absence of one, recorded.
 * The hold stands either way it is written down — what changes is that the
 * record can finally say the answer *arrived*, so the shop stops chasing a
 * diver whose doctor has already said no and the crew learns it before the
 * dock rather than at it.
 */
export type MedicalEvaluationOutcome = "cleared" | "not_cleared";

/**
 * What happened when a shop tried to record a physician's answer.
 *
 * `no_medical_hold` is the interesting refusal: this diver has nothing parked
 * in review here, so there is nothing to answer. It is not an error state to
 * apologise for — it is the answer to a question the staffer asked — and the
 * surface words it as such.
 */
export type MedicalEvaluationResult =
  | {
      ok: true;
      recordId: string;
      /** Which answer now stands on the record — the one just written, or the one already there. */
      outcome: MedicalEvaluationOutcome;
      /** The answer was already on file, so nothing was written. A double submit, not a failure. */
      alreadyRecorded: boolean;
      /**
       * Set only when the answer was written from a letter that predates the
       * referral it answers: the earlier referral that covered it,
       * and how many of the diver's live seats that referral still holds. The
       * letter answers the open record only, so those seats stay blocked until
       * the desk records the letter against them too, and the surface says so.
       */
      earlierLetter?: { referralId: string; seatsStillHeld: number };
    }
  | {
      ok: false;
      reason:
        | "staff_not_found"
        | "no_medical_hold"
        /**
         * This record already carries the *other* answer, and neither
         * overwrites the other. A physician's "no" is not erasable by whoever
         * is at the desk next, and a diver re-evaluated after a refusal is
         * answering a fresh disclosure — which signs a new release and parks a
         * new hold that can be cleared on its own terms.
         */
        | "answer_already_recorded"
        /**
         * The diver-sent form was ticked as the evidence with no physician's
         * name typed from it: a tick alone
         * would clear a diver on a photo of anything.
         */
        | "diver_form_physician_required"
        /**
         * The diver-sent form was ticked by a staffer with no record of having
         * opened it since it arrived (`diver_medical_form_opened` by them).
         */
        | "diver_form_not_opened"
        | "diver_form_gone"
        /** No evaluation date, or one that is not a calendar date. */
        | "evaluation_date_required"
        /**
         * The letter predates the answers it is supposed to clear. A physician
         * evaluation written in March cannot clear a stent placed in June, and
         * a shop handed a stale letter should be told so rather than have it
         * recorded as a fresh clearance.
         */
        | "evaluation_predates_disclosure"
        /** An evaluation dated after today is a typo, not a clearance. */
        | "evaluation_in_future"
        /**
         * Neither the evaluation nor the physician's name. Without one of them
         * the row records only that a member of the shop's own staff pressed a
         * button, which is the hearsay the paper-waiver attestation's checkbox
         * exists to avoid.
         */
        | "evidence_required";
    };

export type RetireMedicalRefusalResult =
  | { ok: true; personId: string }
  | { ok: false; reason: "not_authorized" | "no_refusal" };

export type RejectDiverMedicalFormResult =
  | { ok: true }
  | { ok: false; reason: "not_authorized" | "no_form" };

/**
 * **What the doctor's page shows before anything is unlocked**
 * (H-20261014-physician-form-for-referral and ADR 20261016-doctor-referral-page, both amended by
 * the layer r5-3 reviews). Only the diver's name, and which of three things the
 * answers section says:
 *
 * - `locked`: there are answers to show, behind the diver's date of birth;
 * - `whole`: nothing to show, so the doctor goes through the whole form (no
 *   date of birth on file to unlock with, or a paper or status-only hold);
 * - `unfinished`: the stored form was never finished.
 *
 * Neither the date of birth nor any answer reaches the page module.
 */
export type DoctorReferral = {
  fullName: string;
  answers: "locked" | "whole" | "unfinished";
  /** The diver already sent the signed form from this page. */
  formSent: boolean;
  /** The language the diver reads (`people.locale`); null when no signal was captured. */
  locale: string | null;
  /**
   * Whether a parent or guardian signs for this diver today: a date of birth on
   * file decides, else the booker's "Under 18" (`guardianSignatureRequired`).
   */
  minor: boolean;
};

/** What the answers section shows once the date of birth matches. */
export type DoctorReferralAnswers = {
  items: MedicalReferralItem[];
  form: PublishedMedicalForm | null;
};

/**
 * The diver's email and phone on file, as a doctor's-page request reads them
 * when it resolves its release (`contactOnFile`) and checks them again before
 * it acts (`contactStillOnFile`).
 */
export type ReadContact = { email: string | null; phone: string | null };
