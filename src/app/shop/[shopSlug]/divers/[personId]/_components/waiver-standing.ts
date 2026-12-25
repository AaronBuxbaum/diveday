import type { DiverStatusRow } from "@/features/people/diver-status";
import type { WaiverRowState } from "@/i18n/waiver-labels";
import type { DiverProfile } from "./shared";

export type WaiverStanding = ReturnType<typeof waiverStanding>;

/** What the release's own facts and the next departure's gap add up to, before any of it is worded. */
export function waiverStanding(diver: DiverProfile, gap: DiverStatusRow | undefined) {
  // A delivery failure is a fact about the message we sent, not about the
  // standing — the diver has still simply not signed. `waiver-labels.ts`
  // carries the asymmetry; this is the one place the record composes it.
  //
  // It only reaches a diver who has signed *nothing*, which used to mean
  // "anything but `signed`". A minor's solo signature is the second state
  // that is a signed release (ADR 20260907-guardian-co-signature), and letting
  // a stale pending link overwrite its word read "Not signed" over a record
  // whose own line underneath said the diver had signed it that morning.
  const hasSigned = diver.waiver.state === "signed" || diver.waiver.state === "guardian_missing";
  // **A release changed after signing is not "Signed"**: the departure's blocker says so, and the
  // door takes the same word; with no seat ahead, the person's own seal verdict does.
  const sealFailed =
    diver.waiverSealFailed ||
    [gap?.sentence, ...(gap?.alsoBlockers ?? []).map((blocker) => ({ blocker }))].some(
      (sentence) =>
        sentence && "blocker" in sentence && sentence.blocker.code === "waiver_seal_failed",
    );
  // A physician's "no" is never a plain row: the state row is what draws it
  // in danger ink, and the closed summary would leave it the grey of "Signed"
  const notCleared = diver.waiver.state === "medical_not_cleared";
  const state: WaiverRowState = notCleared
    ? "medical_not_cleared"
    : sealFailed
      ? "seal_failed"
      : diver.waiverRequest === "failed" && !hasSigned
        ? "failed"
        : diver.waiver.state;
  const needsAction =
    diver.waiver.state === "none" ||
    diver.waiver.state === "lapsed" ||
    diver.waiver.state === "guardian_missing" ||
    (sealFailed && !notCleared) ||
    (diver.waiver.state === "signed" && diver.waiver.runsOutBeforeTrip);
  // A physician's evaluation is the only way to clear this booking's own hold.
  // H-20261007-after-physician-says-no separately allows a newer person-scoped clean release to stand for
  // other bookings, while keeping the open referral visible as a warning.
  const heldForMedical = diver.waiver.state === "medical_review";
  // **The release standing today replaced a referral instead of answering it**
  //. Sign-once is symmetric — a disclosure at or after the last
  // clean signature invalidates it, and a clean signature after a disclosure
  // ends the hold — and the second half lets a diver who was referred to a
  // physician simply be sent a fresh link and answer "no" to everything.
  // Whether that should be refused is a call for a person; saying it out loud
  // is not, and the record is where the staffer who can act is standing.
  const overriddenReferralAt =
    diver.waiver.state === "signed" ? (diver.waiver.medical?.overriddenReferralAt ?? null) : null;
  // The owner kept that override (amending H-20261007-after-physician-says-no), so
  // the line links back to the referral, the way the refusal's does below.
  const overriddenReferral =
    diver.waiver.state === "signed" ? (diver.waiver.medical?.overriddenReferral ?? null) : null;
  // **A physician refused an earlier release, and a new one cleared the diver anyway**. Allowed,
  // and said out loud with the refused record one tap away.
  const earlierRefusal =
    diver.waiver.state === "signed" ? (diver.waiver.medical?.overriddenRefusal ?? null) : null;
  const clearance =
    diver.waiver.state === "signed"
      ? (diver.waiver.medical?.clearance ?? null)
      : // A refusal's own letter gets the same door as a clearance's. It is the
        // one a claims adjuster asks for first, and the reader who may open one
        // may open the other — the route gates both on the same live roles.
        diver.waiver.state === "medical_not_cleared"
        ? diver.waiver.evaluation
        : null;
  // The routes to a signature, wherever the release needs one: its own state
  // says so, or the next departure does (a release that reads "Signed" here
  // and is still not one that departure accepts).
  const offersSend =
    !notCleared && (needsAction || heldForMedical || gap?.action?.target === "send_waiver");
  return {
    state,
    sealFailed,
    notCleared,
    needsAction,
    heldForMedical,
    overriddenReferralAt,
    overriddenReferral,
    earlierRefusal,
    clearance,
    offersSend,
  };
}
