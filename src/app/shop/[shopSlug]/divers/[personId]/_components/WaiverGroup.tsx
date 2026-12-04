import Link from "next/link";
import { waiverSendCopy } from "@/app/actions/waiver-send-types";
import { MedicalClearanceControl } from "@/components/MedicalClearanceControl";
import { medicalClearanceCopy } from "@/components/medical-clearance-copy";
import { PaperWaiverControl } from "@/components/PaperWaiverControl";
import { paperWaiverCopy } from "@/components/paper-waiver-copy";
import { FILE_ROW_INSET, WaiverStateRow } from "@/components/person/rows";
import { SubmitButton } from "@/components/SubmitButton";
import { buttonClass } from "@/components/ui/button";
import { InsetGroup } from "@/components/ui/ledger";
import type { DiverStatusRow } from "@/features/people/diver-status";
import { guardianCoSignedText } from "@/i18n/guardian-labels";
import type { StaffTranslator } from "@/i18n/staff-messages";
import { type WaiverRowState, waiverRowStateText } from "@/i18n/waiver-labels";
import { smsRecipient } from "@/lib/messages/notifications/sms";
import { guardianSignatureRequired, signingDate } from "@/lib/people/guardian";
import { shopPath } from "@/lib/platform/staff-notices";
import { calendarDateInTimezone, formatCalendarDate } from "@/lib/time/calendar-date";
import { nowDate } from "@/lib/time/clock";
import {
  markWaiverInPersonAction,
  recordMedicalClearanceAction,
  rejectDiverMedicalFormAction,
} from "../waiver-actions";
import { DiverFileGroupDisclosure } from "./DiverFileGroupDisclosure";
import { fileGap } from "./file-gap";
import { DiverFormStatus, type DiverNotice } from "./NoticeBanner";
import type { DiverProfile } from "./shared";
import { WaiverDeliveryActions } from "./WaiverDeliveryActions";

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

/** The anchor the status ledger's "Send the waiver" lands on — the row of routes. */
const SEND_ANCHOR = "waiver-send";

/**
 * The row's small print, by standing. `WaiverStateRow` states the standing
 * itself; this is the date or the reason behind it, and every branch is the
 * sentence the shipped card already used.
 */
function waiverDetail(
  diver: DiverProfile,
  t: StaffTranslator,
  locale: string,
  timezone: string,
): string {
  const date = (value: Date) => formatCalendarDate(calendarDateInTimezone(value, timezone), locale);
  if (diver.waiver.state === "signed") {
    // Valid today, gone before the trip: the roster blocks that seat, so the
    // record says why instead of "Good until" (issue #2611).
    const goodUntil = t(
      diver.waiver.runsOutBeforeTrip
        ? "divers.stats.waiverRunsOut"
        : "divers.stats.waiverGoodUntil",
      { date: date(diver.waiver.expiresAt) },
    );
    // A minor's release names its co-signer beside the date, so the record
    // says who signed it the same way the roster and the manifest do.
    const guardian = diver.waiver.medical?.guardian;
    return guardian ? `${goodUntil} · ${guardianCoSignedText(t, guardian)}` : goodUntil;
  }
  // Signed and current, by the diver alone, on a day they were a minor (ADR
  // 20260907-guardian-co-signature): the fix is a fresh link, like `lapsed`.
  if (diver.waiver.state === "guardian_missing") {
    return t("divers.stats.waiverGuardianMissing", { date: date(diver.waiver.signedAt) });
  }
  if (diver.waiver.state === "medical_review") {
    return t("divers.stats.waiverHeldSince", { date: date(diver.waiver.at) });
  }
  // The date the answer arrived, not the date the hold started, and worded so
  // it adds a fact rather than repeating the row above it: that row already
  // says "Not cleared", so the only thing left for this line to carry is *when*
  // the shop learned it (issue #1283).
  if (diver.waiver.state === "medical_not_cleared") {
    return t("divers.stats.waiverNotClearedOn", { date: date(diver.waiver.declinedAt) });
  }
  if (diver.waiverRequest === "failed") return t("divers.stats.waiverFailed");
  if (diver.waiver.state === "lapsed") {
    return t("divers.stats.waiverLastSigned", { date: date(diver.waiver.signedAt) });
  }
  // A copied link and a delivered one are different facts, and the card said
  // "Link sent" about both. Nothing left DiveDay when a staffer took the URL.
  if (diver.waiverRequest === "link_copied") return t("divers.stats.waiverLinkCopied");
  if (diver.waiverRequest === "not_signed") return t("divers.stats.waiverSent");
  return t("divers.stats.waiverNotSent");
}

/**
 * **The closed door's one fact: where the release stands, and until when.**
 *
 * The standing on its own — "Signed" — leaves the reader with the question they
 * opened the record to answer, so each state that has a date carries it. The
 * ones that do not are already whole sentences: "Not signed" needs no "· Not
 * sent" after it, and a minor's solo signature states its own problem.
 */
function waiverSummary(
  diver: DiverProfile,
  t: StaffTranslator,
  locale: string,
  timezone: string,
  state: WaiverRowState,
  overriddenReferralAt: Date | null,
  earlierRefusal: { recordId: string; at: Date } | null,
): string {
  const text = waiverRowStateText(t, state);
  // A changed release is one plain fact; its dates would say "Signed" again.
  if (state === "seal_failed") return text;
  const date = (value: Date) => formatCalendarDate(calendarDateInTimezone(value, timezone), locale);
  if (diver.waiver.state === "signed") {
    const dated = `${text} · ${t(
      diver.waiver.runsOutBeforeTrip
        ? "divers.stats.waiverRunsOut"
        : "divers.stats.waiverGoodUntil",
      { date: date(diver.waiver.expiresAt) },
    )}`;
    // A minor's release names its co-signer on the closed door too: a current
    // waiver with nothing to do is a plain row, and this is the one place the
    // record says who signed it with them.
    const guardian = diver.waiver.medical?.guardian;
    const goodUntil = guardian ? `${dated} · ${guardianCoSignedText(t, guardian)}` : dated;
    // **A referral the current signature replaced instead of answering**
    // (issue #1282). "Signed · Good until …" is true and, on its own, the
    // wrong thing to read across a counter: the release standing today stands
    // on a questionnaire the diver re-answered clean after a physician was
    // asked. The closed door is where a staffer decides whether to open it at
    // all, so the door has to carry it.
    // A physician's "no" on an earlier release rides the door the same way
    // (issue #2158): the release standing today cleared the diver without one.
    if (earlierRefusal) {
      return `${goodUntil} · ${t("divers.stats.waiverEarlierRefusal", { date: date(earlierRefusal.at) })}`;
    }
    return overriddenReferralAt
      ? `${goodUntil} · ${t("divers.stats.waiverReferralOpen", { date: date(overriddenReferralAt) })}`
      : goodUntil;
  }
  if (diver.waiver.state === "medical_review") {
    return `${text} · ${t("divers.stats.waiverHeldSince", { date: date(diver.waiver.at) })}`;
  }
  if (diver.waiver.state === "medical_not_cleared") {
    return `${text} · ${t("divers.stats.waiverNotClearedOn", { date: date(diver.waiver.declinedAt) })}`;
  }
  if (diver.waiver.state === "lapsed") {
    // The expired word, not `text`: a failed send turns `state` into
    // "failed", whose word is "Not signed", and "Not signed · Last signed …"
    // contradicts itself. The failure rides along, since the door is now the
    // only status line the group draws (dive-domain review, 2026-10-03).
    const lastSigned = `${waiverRowStateText(t, "lapsed")} · ${t("divers.stats.waiverLastSigned", { date: date(diver.waiver.signedAt) })}`;
    return state === "failed" ? `${lastSigned} · ${t("divers.stats.waiverFailed")}` : lastSigned;
  }
  if (state === "failed") return `${text} · ${t("divers.stats.waiverFailed")}`;
  if (diver.waiver.state === "guardian_missing") return text;
  if (diver.waiverRequest === "link_copied") return t("divers.stats.waiverLinkCopied");
  if (diver.waiverRequest === "not_signed") return t("divers.stats.waiverSent");
  return text;
}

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
   * Whether this reader may open the physician's evaluation itself (issue
   * #1283) — owner or manager, and not the staff who may record a clearance.
   * The route re-checks the same live roles; this only decides whether the
   * door is drawn.
   */
  canOpenClearance: boolean;
  /** This group's own outcome, rendered in the group rather than page-top. */
  status?: DiverNotice;
  /** The status row about the release, said by this row (`splitDiverStatus`). */
  gap?: DiverStatusRow;
}) {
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
  // **A release changed after signing is not "Signed"** (issue #3953): the
  // departure's blocker says so, and the door takes the same word; with no
  // seat ahead, the person's own seal verdict does (final dock review N2).
  const sealFailed =
    diver.waiverSealFailed ||
    [gap?.sentence, ...(gap?.alsoBlockers ?? []).map((blocker) => ({ blocker }))].some(
      (sentence) =>
        sentence && "blocker" in sentence && sentence.blocker.code === "waiver_seal_failed",
    );
  const state: WaiverRowState = sealFailed
    ? "seal_failed"
    : diver.waiverRequest === "failed" && !hasSigned
      ? "failed"
      : diver.waiver.state;
  const needsAction =
    diver.waiver.state === "none" ||
    diver.waiver.state === "lapsed" ||
    diver.waiver.state === "guardian_missing" ||
    sealFailed ||
    (diver.waiver.state === "signed" && diver.waiver.runsOutBeforeTrip);
  // A physician's evaluation is the only way to clear this booking's own hold.
  // H-20261007-after-physician-says-no separately allows a newer person-scoped clean release to stand for
  // other bookings, while keeping the open referral visible as a warning.
  const heldForMedical = diver.waiver.state === "medical_review";
  // **The release standing today replaced a referral instead of answering it**
  // (issue #1282). Sign-once is symmetric — a disclosure at or after the last
  // clean signature invalidates it, and a clean signature after a disclosure
  // ends the hold — and the second half lets a diver who was referred to a
  // physician simply be sent a fresh link and answer "no" to everything.
  // Whether that should be refused is a call for a person; saying it out loud
  // is not, and the record is where the staffer who can act is standing.
  const overriddenReferralAt =
    diver.waiver.state === "signed" ? (diver.waiver.medical?.overriddenReferralAt ?? null) : null;
  // The owner kept that override (2026-10-09, issue #2195, amending H-20261007-after-physician-says-no), so
  // the line links back to the referral, the way the refusal's does below.
  const overriddenReferral =
    diver.waiver.state === "signed" ? (diver.waiver.medical?.overriddenReferral ?? null) : null;
  // **A physician refused an earlier release, and a new one cleared the diver
  // anyway** (Aaron, 2026-10-07, issue #2158). Allowed, and said out loud with
  // the refused record one tap away.
  const earlierRefusal =
    diver.waiver.state === "signed" ? (diver.waiver.medical?.overriddenRefusal ?? null) : null;
  // **The evaluation the shop stored, and a door to it** (issue #1283). Drawn
  // only when there is a file *and* this reader may open it — a link that
  // 404s for a divemaster teaches them the record is broken rather than that
  // the document is not theirs.
  const clearance =
    diver.waiver.state === "signed"
      ? (diver.waiver.medical?.clearance ?? null)
      : // A refusal's own letter gets the same door as a clearance's. It is the
        // one a claims adjuster asks for first, and the reader who may open one
        // may open the other — the route gates both on the same live roles.
        diver.waiver.state === "medical_not_cleared"
        ? diver.waiver.evaluation
        : null;
  const clearanceDocument = canOpenClearance && clearance?.documentOnFile ? clearance : null;
  // A physician's "no" is never a plain row: the state row is what draws it
  // in danger ink, and the closed summary would leave it the grey of "Signed"
  // (dive-domain review, 2026-10-03).
  const notCleared = diver.waiver.state === "medical_not_cleared";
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
  // The routes to a signature, wherever the release needs one: its own state
  // says so, or the next departure does (a release that reads "Signed" here
  // and is still not one that departure accepts).
  const offersSend = needsAction || heldForMedical || gap?.action?.target === "send_waiver";
  const hasWork = Boolean(
    offersSend ||
      overriddenReferralAt ||
      earlierRefusal ||
      clearanceDocument ||
      heldForMedical ||
      notCleared ||
      status,
  );
  // **The signed release opens onto its own record** (UX review 2026-10-10,
  // item 27): a plain "Signed" row was the one row in the file with no arrow
  // and no way to the document a claims adjuster asks for.
  const signedRecordHref =
    diver.waiver.state === "signed" && diver.waiver.recordId
      ? shopPath(shopSlug, "divers", personId, "waivers", diver.waiver.recordId)
      : undefined;
  return (
    <DiverFileGroupDisclosure
      id="waiver"
      href={hasWork ? undefined : signedRecordHref}
      label={t("divers.stats.waiver")}
      summary={waiverSummary(
        diver,
        t,
        locale,
        timezone,
        state,
        overriddenReferralAt,
        earlierRefusal,
      )}
      // The two facts a closed "Signed" door would hide are the two that stand
      // on somebody's word rather than on a document: a signature that ended a
      // referral without answering it is the second (issue #1282).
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
      {/* Nothing to send, record or answer: the summary is the whole story,
          so the group is a plain row rather than a door onto a copy of it. */}
      {hasWork ? (
        <InsetGroup>
          {/* The state row restates the door, so it is drawn only where its
              ink says more than the door can: a hold, a physician's refusal,
              a current release with a referral or a clearance behind it. An
              unsigned release opens straight onto the ways to get it signed. */}
          {needsAction ? null : (
            <WaiverStateRow
              as="div"
              t={t}
              state={state}
              detail={waiverDetail(diver, t, locale, timezone)}
            />
          )}
          {signedRecordHref ? (
            <p className="px-5 pb-3 sm:px-6">
              <Link
                href={signedRecordHref}
                className={buttonClass({ variant: "link", size: "sm", flush: true })}
              >
                {t("divers.waiver.openSignedRecord")}
              </Link>
            </p>
          ) : null}
          {earlierRefusal ? (
            <p className="flex flex-wrap items-baseline gap-x-4 px-5 pb-3 text-sm font-medium text-warning-strong sm:px-6">
              <span>
                {t("divers.waiver.earlierRefusal", {
                  date: formatCalendarDate(
                    calendarDateInTimezone(earlierRefusal.at, timezone),
                    locale,
                  ),
                })}
              </span>
              <Link
                href={shopPath(shopSlug, "divers", personId, "waivers", earlierRefusal.recordId)}
                className={buttonClass({ variant: "link", size: "sm", flush: true })}
              >
                {t("divers.waiver.viewRefusedRecord")}
              </Link>
            </p>
          ) : null}
          {overriddenReferralAt ? (
            <p className="flex flex-wrap items-baseline gap-x-4 px-5 pb-3 text-sm font-medium text-warning-strong sm:px-6">
              <span>
                {t("divers.waiver.referralUnresolved", {
                  date: formatCalendarDate(
                    calendarDateInTimezone(overriddenReferralAt, timezone),
                    locale,
                  ),
                })}
              </span>
              {overriddenReferral ? (
                <Link
                  href={shopPath(
                    shopSlug,
                    "divers",
                    personId,
                    "waivers",
                    overriddenReferral.recordId,
                  )}
                  className={buttonClass({ variant: "link", size: "sm", flush: true })}
                >
                  {t("divers.waiver.viewReferralRecord")}
                </Link>
              ) : null}
            </p>
          ) : null}
          {/* **The ways to get it signed, out in the open** (Aaron, 2026-10-03:
            "This is quite confusing!"). The group used to open onto a state
            row that repeated the door's own "Not signed", a "Not sent" under
            it, and one "Send options" button between the staffer and the four
            routes. The door already says where the release stands, so the
            body is the routes themselves, each named for what it does. The one
            sentence the door does not carry — a minor's solo signature, and
            whose is missing — stays as a line above them. */}
          {offersSend ? (
            // Focusable so the status ledger's "Send the waiver" (`#waiver-send`)
            // lands the cursor on the row of routes, as it landed on the
            // disclosure it replaces.
            <div id={SEND_ANCHOR} tabIndex={-1} className={`${FILE_ROW_INSET} outline-none`}>
              {diver.waiver.state === "guardian_missing" ? (
                <p className="mb-3 text-sm text-muted">
                  {waiverDetail(diver, t, locale, timezone)}
                </p>
              ) : null}
              <WaiverDeliveryActions
                personId={personId}
                hasEmail={Boolean(diver.person.email)}
                // The same rule the send itself applies: a number with no
                // unambiguous country code cannot be texted, so offering the
                // button would only ever produce "no number we can text".
                hasPhone={Boolean(smsRecipient(diver.person.phone))}
                channelStates={diver.waiverChannels}
                copy={{
                  email: t("divers.stats.sendWaiverViaEmail"),
                  text: t("divers.stats.sendWaiverViaSms"),
                  link: t("divers.stats.copyWaiverLink"),
                  stateSent: t("divers.stats.waiverChannelSent"),
                  stateCopied: t("words.did.copied"),
                  stateFailed: t("divers.stats.waiverChannelFailed"),
                  stateUnavailable: t("divers.stats.waiverChannelUnavailable"),
                }}
                sendCopy={waiverSendCopy(t)}
              >
                {heldForMedical ? null : (
                  <PaperWaiverControl
                    action={markWaiverInPersonAction.bind(null, shopSlug, personId)}
                    copy={paperWaiverCopy(t, "diver")}
                    // A minor's paper release names its co-signer too — measured
                    // on today, the day the staffer records the signature
                    // (ADR 20260907-guardian-co-signature).
                    requiresGuardian={guardianSignatureRequired(
                      diver.person.dateOfBirth,
                      signingDate(nowDate(), timezone),
                      // A booker's "Under 18" on a seat still ahead (#2553).
                      diver.minorDeclared,
                    )}
                    // **No namesake confirmation here, deliberately** —
                    // `offersNamesake` is left off. This door is the absentee
                    // case — the family phoned ahead, or handed a release over
                    // months before they booked (`waivers.ts`,
                    // `InPersonWaiverSubject`) — and the confirmation asserts in
                    // the first person that the staffer watched two people sign.
                    // Offering it to somebody reading a scanned PDF in February
                    // asks them to attest to a thing nobody witnessed, and the
                    // value it writes exists to tell a regulator somebody did. A
                    // namesake family is sent to the counter, where the words are
                    // true (`divers.notices.waiverGuardianName`).
                    variant="secondary"
                    className=""
                    // A page-level notice that landed the staffer back here
                    // re-opens the form. A refused attestation no longer
                    // navigates: it answers under the button with what they
                    // typed still in the boxes (issue #1674).
                    defaultOpen={Boolean(status) && status?.tone !== "success"}
                  />
                )}
              </WaiverDeliveryActions>
            </div>
          ) : null}
          {clearanceDocument ? (
            <p className="px-5 pb-3 text-sm sm:px-6">
              <a
                href={`/api/medical-clearances/${clearanceDocument.recordId}`}
                // A new tab, because the response is an attachment and the
                // browser would otherwise leave this page on a navigation that
                // paints nothing.
                target="_blank"
                rel="noreferrer"
                className="font-medium text-primary underline underline-offset-2"
              >
                {t("divers.waiver.openClearanceDocument")}
              </a>
              {/* The file is the diver's, accepted by staff: never read as
                  staff-sourced evidence (issue #2797). */}
              {clearanceDocument.fromDiver ? (
                <span className="text-muted"> · {t("divers.waiver.evaluationFromDiver")}</span>
              ) : null}
            </p>
          ) : null}
          {/* **The signed form the diver sent from the doctor's page** (issue
            #2797), where the answer is recorded. Every staffer who may record
            the answer may open it (`canReadDiverMedicalForm`), so the link is
            drawn for whoever sees this control; each open goes on the trail. */}
          {heldForMedical && diver.diverMedicalForm ? (
            <div className="flex flex-wrap items-center gap-x-4 gap-y-2 px-5 pb-3 text-sm sm:px-6">
              <a
                href={`/api/medical-clearances/${diver.diverMedicalForm.recordId}/diver-form`}
                target="_blank"
                rel="noreferrer"
                className="font-medium text-primary underline underline-offset-2"
              >
                {t("divers.waiver.openDiverForm", {
                  date: formatCalendarDate(
                    calendarDateInTimezone(diver.diverMedicalForm.sentAt, timezone),
                    locale,
                  ),
                })}
              </a>
              {/* Turned away: deleted, and the diver may send another. */}
              <form action={rejectDiverMedicalFormAction.bind(null, shopSlug, personId)}>
                <input type="hidden" name="recordId" value={diver.diverMedicalForm.recordId} />
                <SubmitButton
                  pendingLabel={t("words.busy.deleting")}
                  className={buttonClass({ variant: "link", size: "sm", flush: true })}
                >
                  {t("divers.waiver.rejectDiverForm")}
                </SubmitButton>
              </form>
            </div>
          ) : null}
          {heldForMedical ? (
            <div className={FILE_ROW_INSET}>
              <MedicalClearanceControl
                action={recordMedicalClearanceAction.bind(null, shopSlug, personId)}
                copy={medicalClearanceCopy(
                  t,
                  diver.medicalEarlierReferral
                    ? formatCalendarDate(diver.medicalEarlierReferral.on, locale)
                    : null,
                  Boolean(diver.diverMedicalForm),
                )}
                diverFormRecordId={diver.diverMedicalForm?.recordId ?? null}
                // The shop's own today, so the date box cannot offer tomorrow: a
                // Key Largo evening is already tomorrow in UTC, and the reader's
                // browser zone is nobody's business here.
                today={calendarDateInTimezone(nowDate(), timezone)}
                className=""
                defaultOpen={Boolean(status) && status?.tone !== "success"}
              />
            </div>
          ) : null}
          {status ? (
            <div className={FILE_ROW_INSET}>
              <DiverFormStatus status={status} />
            </div>
          ) : null}
        </InsetGroup>
      ) : null}
    </DiverFileGroupDisclosure>
  );
}
