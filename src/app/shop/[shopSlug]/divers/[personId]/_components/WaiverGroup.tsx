import type { DiverStatusRow } from "@/features/people/diver-status";
import type { StaffTranslator } from "@/i18n/staff-messages";
import { shopPath } from "@/lib/platform/staff-notices";
import { DiverFileGroupDisclosure } from "./DiverFileGroupDisclosure";
import { fileGap } from "./file-gap";
import type { DiverNotice } from "./NoticeBanner";
import type { DiverProfile } from "./shared";
import { WaiverWork } from "./WaiverWork";
import { waiverSummary } from "./waiver-door";
import { waiverStanding } from "./waiver-standing";

/**
 * **Where the release stands, as one row** (ADR 20260827-people-not-lists,
 * decision 1: "Waiver (state + the four send routes as one row's actions)").
 *
 * The card this replaces was a tone-tinted panel with a status word in
 * `text-lg`, a detail line, and four delivery buttons laid out as a control
 * group — a whole section for a single fact about the person. It is now the
 * shared `WaiverStateRow` (8a) inside the file's inset group, with the tone in
 * the ink rather than in a fill — and, for a release that still needs signing,
 * not even that: the door says "Not signed" and opens straight onto the routes.
 *
 * **The delivery routes stay peers, side by side.** A staffer with a release
 * that needs signing chooses between the diver's inbox, their phone, a link to
 * paste into a conversation of their own, and, where the state permits it, the
 * sheet of paper already in the diver's hand. A person-scoped clean release
 * may stand over an open referral for other bookings (H-20261007-after-physician-says-no); the booking whose
 * own release is held still waits for a physician. Nothing is offered for a
 * diver already covered by a newer clean signature.
 */
export function WaiverGroup({
  diver,
  shopSlug,
  personId,
  locale,
  t,
  timezone,
  canOpenClearance,
  status,
  gap,
}: {
  diver: DiverProfile;
  shopSlug: string;
  personId: string;
  locale: string;
  t: StaffTranslator;
  timezone: string;
  /**
   * Whether this reader may open the physician's evaluation itself — owner or manager, and not the
   * staff who may record a clearance. The route re-checks the same live roles; this only decides
   * whether the door is drawn.
   */
  canOpenClearance: boolean;
  /** This group's own outcome, rendered in the group rather than page-top. */
  status?: DiverNotice;
  /** The status row about the release, said by this row (`splitDiverStatus`). */
  gap: DiverStatusRow | undefined;
}) {
  const standing = waiverStanding(diver, gap);
  const {
    notCleared,
    heldForMedical,
    needsAction,
    overriddenReferralAt,
    earlierRefusal,
    clearance,
  } = standing;
  // **The evaluation the shop stored, and a door to it**. Drawn only when there is a file *and*
  // this reader may open it — a link that 404s for a divemaster teaches them the record is broken
  // rather than that the document is not theirs.
  const clearanceDocument = canOpenClearance && clearance?.documentOnFile ? clearance : null;
  // Every state but a plain signature already says what is wrong in the
  // summary's own words ("Not signed", "Held for a doctor"), so the gap adds
  // only its ink and the departure. A release that reads "Signed" and still
  // blocks a departure needs the status sentence to explain itself.
  const missing = fileGap(gap, {
    t,
    locale,
    timezone,
    // A referral line on a current release does not say why a departure
    // still refuses it, so only a non-current state speaks for itself.
    factSaysIt: diver.waiver.state !== "signed",
  });
  const hasWork = Boolean(
    standing.offersSend ||
      overriddenReferralAt ||
      earlierRefusal ||
      clearanceDocument ||
      heldForMedical ||
      notCleared ||
      status,
  );
  // **The signed release opens onto its own record**, the document a claims adjuster asks for.
  const signedRecordHref =
    diver.waiver.state === "signed" && diver.waiver.recordId
      ? shopPath(shopSlug, "divers", personId, "waivers", diver.waiver.recordId)
      : undefined;
  return (
    <DiverFileGroupDisclosure
      id="waiver"
      href={hasWork ? undefined : signedRecordHref}
      label={t("divers.stats.waiver")}
      summary={waiverSummary(diver, t, locale, timezone, standing)}
      // The two facts a closed "Signed" door would hide are the two that stand
      // on somebody's word rather than on a document: a signature that ended a
      // referral without answering it is the second.
      //
      // An unsigned release wears the same ink now that the door is its only
      // status line: the row inside that used to draw it is gone.
      summaryTone={
        missing?.tone ??
        // A hold and a physician's refusal keep the diver off any boat, with or
        // without a departure to name, so they are danger on their own.
        (heldForMedical || notCleared
          ? "danger"
          : overriddenReferralAt || earlierRefusal || needsAction
            ? "warning"
            : "muted")
      }
      detail={missing?.detail}
      // A hold is the one waiver state with work that only this group can take:
      // the physician's answer goes in here, and nowhere else in the product.
      // An unanswered referral is the other: the sentence naming it, and the
      // clearance door that resolves it, are both inside.
      //
      // An unsigned release is the third: it keeps the diver off the boat, and
      // the ways to fix it are the whole of what is inside.
      open={
        Boolean(status) ||
        heldForMedical ||
        notCleared ||
        Boolean(overriddenReferralAt) ||
        Boolean(earlierRefusal) ||
        needsAction ||
        Boolean(missing?.open)
      }
      stacked
    >
      {hasWork ? (
        <WaiverWork
          {...{ diver, standing, clearanceDocument, signedRecordHref, shopSlug, personId }}
          {...{ locale, timezone, t, status }}
        />
      ) : null}
    </DiverFileGroupDisclosure>
  );
}
