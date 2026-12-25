export type WaiverRailSegmentId = "release" | "medical" | "questions" | "sign";

/**
 * **The rail becomes a navigator only after a refusal**, and only for the one
 * segment that owns the refused field. A refused submit lands the reader back
 * at the top of a page whose problem is several hundred pixels down, and the
 * rail is the thing already sitting there. Nothing ever links *forward*: a
 * diver cannot tap "Sign" to skip the release. The medical alert for the crew
 * sits beside the questionnaire, so its refusal points at Medical, the step it
 * is not part of.
 */
export function refusalRailAnchors({
  refusedAnchor,
  shopQuestionAnchor,
  medicalAlertAnchor,
}: {
  /** The refused field's anchor, or none when nothing was refused. */
  refusedAnchor: string | undefined;
  /** A shop question's own anchor when the refusal is one, else none. */
  shopQuestionAnchor: string | undefined;
  medicalAlertAnchor: string;
}): Partial<Record<WaiverRailSegmentId, string>> {
  if (refusedAnchor === undefined) return {};
  if (refusedAnchor === "medical-questionnaire" || refusedAnchor === medicalAlertAnchor) {
    return { medical: refusedAnchor };
  }
  if (shopQuestionAnchor !== undefined) return { questions: shopQuestionAnchor };
  return { sign: refusedAnchor };
}

/** The segments in the order a diver walks them. Never re-ordered. */
export const WAIVER_RAIL_ORDER = ["release", "medical", "questions", "sign"] as const;

export type WaiverRailProgress = {
  release: boolean;
  medical: boolean;
  /** Null when the release asks no shop questions, and the rail draws no such step. */
  questions: boolean | null;
  sign: boolean;
  /** How many steps have settled — always 0…total, always reachable. */
  done: number;
  /** 3, or 4 with the shop's questions. */
  total: number;
};

/**
 * **The counting rule**, written once so the rail, the tests and the completed
 * state cannot each invent their own.
 *
 * - **Release** settles once any medical answer exists in the draft. There is
 *   no "I have read this" control on the release — presenting the full text is
 *   what typed consent means here, and a checkbox claiming otherwise would be
 *   a legal posture change rather than a design one — so the honest evidence
 *   that a diver has moved past it is that they have started answering the
 *   questions underneath it.
 * - **Medical** settles when nothing the diver was handed is left blank — and
 *   the questions their own answers put on the page count. `medicalTotal`
 *   deliberately stays the page-one list, because a *denominator* that grows
 *   when you answer honestly is a rail that punishes honesty; the **settle
 *   mark** is not that ratio. Ticking Medical over an open Box would have the
 *   rail contradicting the outcome line under the questions ("answer those and
 *   you're done") and the submit that is about to be refused, three inches
 *   apart on one form.
 * - **Sign** settles only on the completed state. A typed name and a ticked
 *   box are not a signature until `completeWaiver` has accepted them, and
 *   nothing on this page may say otherwise.
 *
 * `medicalTotal <= 0` cannot settle Medical on its own — an empty
 * questionnaire is a bug, and a rail cheerfully reporting "2 of 3 done"
 * against zero questions would hide it.
 */
export function waiverRailProgress(input: {
  /** Page-one questions answered so far, from the draft or the live form. */
  medicalAnswered: number;
  /** How many page-one questions this jurisdiction's form asks. */
  medicalTotal: number;
  /**
   * Questions that are on the page only because of an answer the diver gave, and are still blank.
   */
  medicalFollowUpsRemaining?: number;
  /**
   * The caller knows this step has not closed, whatever the answers add up to.
   * Only the completed state passes it, reading the record's own status: the
   * rail declines to settle the segment and says nothing whatever about why,
   * which is the job of the page above it. A settled check beside a step the
   * shop is still holding open is the product ticking its own blocking state.
   */
  medicalStillOpen?: boolean;
  /** The waiver is signed and on file. */
  signed: boolean;
  /**
   * The shop's own questions, when the release asks any: how many required
   * ones are still blank, and whether the diver has reached the section
   * (scrolled to it, focused one of its controls, or answered one). Absent,
   * the rail has its three steps. The step settles once Medical has, the
   * section has been reached and nothing required is blank, never on which
   * answer was given: shop questions inform and never gate. Without
   * `reached`, a release whose questions are all optional ticked the step
   * while it was still below the fold (dive-domain review 2, S7).
   */
  shopQuestions?: { requiredRemaining: number; reached: boolean };
}): WaiverRailProgress {
  const release = input.signed || input.medicalAnswered > 0;
  const medical =
    !input.medicalStillOpen &&
    (input.signed ||
      (input.medicalTotal > 0 &&
        input.medicalAnswered >= input.medicalTotal &&
        (input.medicalFollowUpsRemaining ?? 0) === 0));
  const questions = input.shopQuestions
    ? input.signed ||
      (medical && input.shopQuestions.reached && input.shopQuestions.requiredRemaining === 0)
    : null;
  const sign = input.signed;
  const steps = questions === null ? [release, medical, sign] : [release, medical, questions, sign];
  return {
    release,
    medical,
    questions,
    sign,
    done: steps.filter(Boolean).length,
    total: steps.length,
  };
}
