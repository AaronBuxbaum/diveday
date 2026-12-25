import Link from "next/link";
import type { ReactNode } from "react";
import { waiverSendCopy } from "@/app/actions/waiver-send-types";
import { FILE_ROW_INSET, WaiverStateRow } from "@/components/person/rows";
import { SubmitButton } from "@/components/SubmitButton";
import { buttonClass } from "@/components/ui/button";
import { InsetGroup } from "@/components/ui/ledger";
import { StaffIntlProvider } from "@/i18n/StaffIntlProvider";
import type { StaffTranslator } from "@/i18n/staff-messages";
import { smsRecipient } from "@/lib/messages/notifications";
import { shopPath } from "@/lib/platform/staff-notices";
import { calendarDateInTimezone, formatCalendarDate } from "@/lib/time/calendar-date";
import { nowDate } from "@/lib/time/clock";
import { physicianAnswerDay } from "@/lib/waivers/physician-answer-day";
import { recordMedicalClearanceAction, rejectDiverMedicalFormAction } from "../waiver-actions";
import { MedicalClearanceControl } from "./MedicalClearanceControl";
import { DiverFormStatus, type DiverNotice } from "./NoticeBanner";
import { PaperReleaseForm } from "./PaperReleaseForm";
import type { DiverProfile } from "./shared";
import { WaiverDeliveryActions } from "./WaiverDeliveryActions";
import { waiverDetail } from "./waiver-door";
import type { WaiverStanding } from "./waiver-standing";

/** The anchor the status ledger's "Send the waiver" lands on — the row of routes. */
const SEND_ANCHOR = "waiver-send";

const CLEARANCE_WORDS = [
  "shared.medicalClearance",
  "words.busy.recording",
  "words.dismiss.neverMind",
] as const;

const DELIVERY_WORDS = [
  "divers.stats.sendWaiverViaEmail",
  "divers.stats.sendWaiverViaSms",
  "divers.stats.copyWaiverLink",
  "divers.stats.waiverChannelSent",
  "divers.stats.waiverChannelFailed",
  "divers.stats.waiverChannelUnavailable",
  "words.did.copied",
  "words.busy.sending",
  "words.dismiss.neverMind",
  "shared.waiverSend",
  "trips.partyWaiverQueue.counter",
] as const;

/** What the waiver group opens onto: the state behind the door, and every act it takes. */
export function WaiverWork({
  diver,
  standing,
  clearanceDocument,
  signedRecordHref,
  shopSlug,
  personId,
  locale,
  timezone,
  t,
  status,
}: {
  diver: DiverProfile;
  standing: WaiverStanding;
  /** The stored evaluation, only for a reader who may open it. */
  clearanceDocument: WaiverStanding["clearance"];
  signedRecordHref: string | undefined;
  shopSlug: string;
  personId: string;
  locale: string;
  timezone: string;
  t: StaffTranslator;
  status: DiverNotice | undefined;
}) {
  const {
    state,
    notCleared,
    needsAction,
    heldForMedical,
    overriddenReferralAt,
    overriddenReferral,
    earlierRefusal,
    offersSend,
  } = standing;
  const paperRelease = (
    <PaperReleaseForm
      diver={diver}
      personId={personId}
      locale={locale}
      timezone={timezone}
      defaultOpen={!notCleared && Boolean(status) && status?.tone !== "success"}
    />
  );
  return (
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
        <EarlierRecordLine
          sentence={t("divers.waiver.earlierRefusal", {
            date: formatCalendarDate(physicianAnswerDay(earlierRefusal, timezone), locale),
          })}
          href={shopPath(shopSlug, "divers", personId, "waivers", earlierRefusal.recordId)}
          link={t("divers.waiver.viewRefusedRecord")}
        />
      ) : null}
      {overriddenReferralAt ? (
        <EarlierRecordLine
          sentence={t("divers.waiver.referralUnresolved", {
            date: formatCalendarDate(
              calendarDateInTimezone(overriddenReferralAt, timezone),
              locale,
            ),
          })}
          href={
            overriddenReferral
              ? shopPath(shopSlug, "divers", personId, "waivers", overriddenReferral.recordId)
              : undefined
          }
          link={t("divers.waiver.viewReferralRecord")}
        />
      ) : null}
      {/* **The ways to get it signed, out in the open.** The door already says where the
        release stands, so the body is the routes themselves, each named for what it does.
        The one sentence the door does not carry (a minor's solo signature, and whose is
        missing) stays as a line above them. */}
      {offersSend ? (
        // Focusable so the status ledger's "Send the waiver" (`#waiver-send`) lands the cursor
        // on the row of routes, as it landed on the disclosure it replaces.
        <div id={SEND_ANCHOR} tabIndex={-1} className={`${FILE_ROW_INSET} outline-none`}>
          {diver.waiver.state === "guardian_missing" ? (
            <p className="mb-3 text-sm text-muted">{waiverDetail(diver, t, locale, timezone)}</p>
          ) : null}
          <SendRoutes diver={diver} personId={personId} locale={locale} timezone={timezone} t={t}>
            {heldForMedical ? null : paperRelease}
          </SendRoutes>
        </div>
      ) : null}
      {notCleared ? <div className={FILE_ROW_INSET}>{paperRelease}</div> : null}
      {clearanceDocument ? <ClearanceDocumentLine document={clearanceDocument} t={t} /> : null}
      {heldForMedical ? (
        <MedicalHoldWork
          diver={diver}
          personId={personId}
          locale={locale}
          timezone={timezone}
          t={t}
          status={status}
        />
      ) : null}
      {status ? (
        <div className={FILE_ROW_INSET}>
          <DiverFormStatus status={status} />
        </div>
      ) : null}
    </InsetGroup>
  );
}

/** The one work only this group can take: the physician's answer. */
function MedicalHoldWork({
  diver,
  personId,
  locale,
  timezone,
  t,
  status,
}: {
  diver: DiverProfile;
  personId: string;
  locale: string;
  timezone: string;
  t: StaffTranslator;
  status: DiverNotice | undefined;
}) {
  return (
    <>
      {diver.diverMedicalForm ? (
        <DiverMedicalFormLine
          form={diver.diverMedicalForm}
          personId={personId}
          locale={locale}
          timezone={timezone}
          t={t}
        />
      ) : null}
      <div className={FILE_ROW_INSET}>
        <StaffIntlProvider locale={locale} timeZone={timezone} namespaces={CLEARANCE_WORDS}>
          <MedicalClearanceControl
            action={recordMedicalClearanceAction.bind(null, personId)}
            earlierReferralOn={
              diver.medicalEarlierReferral
                ? formatCalendarDate(diver.medicalEarlierReferral.on, locale)
                : null
            }
            diverFormRecordId={diver.diverMedicalForm?.recordId ?? null}
            // The shop's own today, so the date box cannot offer tomorrow: a
            // Key Largo evening is already tomorrow in UTC, and the reader's
            // browser zone is nobody's business here.
            today={calendarDateInTimezone(nowDate(), timezone)}
            className=""
            defaultOpen={Boolean(status) && status?.tone !== "success"}
          />
        </StaffIntlProvider>
      </div>
    </>
  );
}

function EarlierRecordLine({
  sentence,
  href,
  link,
}: {
  sentence: string;
  href?: string;
  link: string;
}) {
  return (
    <p className="flex flex-wrap items-baseline gap-x-4 px-5 pb-3 text-sm font-medium text-warning-strong sm:px-6">
      <span>{sentence}</span>
      {href ? (
        <Link href={href} className={buttonClass({ variant: "link", size: "sm", flush: true })}>
          {link}
        </Link>
      ) : null}
    </p>
  );
}

function SendRoutes({
  diver,
  personId,
  locale,
  timezone,
  t,
  children,
}: {
  diver: DiverProfile;
  personId: string;
  locale: string;
  timezone: string;
  t: StaffTranslator;
  children: ReactNode;
}) {
  return (
    <StaffIntlProvider locale={locale} timeZone={timezone} namespaces={DELIVERY_WORDS}>
      <WaiverDeliveryActions
        personId={personId}
        hasEmail={Boolean(diver.person.email)}
        // The same rule the send itself applies: a number with no
        // unambiguous country code cannot be texted, so offering the
        // button would only ever produce "no number we can text".
        hasPhone={Boolean(smsRecipient(diver.person.phone))}
        channelStates={diver.waiverChannels}
        sendCopy={waiverSendCopy(t)}
      >
        {children}
      </WaiverDeliveryActions>
    </StaffIntlProvider>
  );
}

function ClearanceDocumentLine({
  document,
  t,
}: {
  document: { recordId: string; fromDiver: boolean };
  t: StaffTranslator;
}) {
  return (
    <p className="px-5 pb-3 text-sm sm:px-6">
      <a
        href={`/api/medical-clearances/${document.recordId}`}
        // A new tab, because the response is an attachment and the browser would otherwise
        // leave this page on a navigation that paints nothing.
        target="_blank"
        rel="noreferrer"
        className="font-medium text-primary underline underline-offset-2"
      >
        {t("divers.waiver.openClearanceDocument")}
      </a>
      {/* The file is the diver's, accepted by staff: never read as
                  staff-sourced evidence. */}
      {document.fromDiver ? (
        <span className="text-muted"> · {t("divers.waiver.evaluationFromDiver")}</span>
      ) : null}
    </p>
  );
}

function DiverMedicalFormLine({
  form,
  personId,
  locale,
  timezone,
  t,
}: {
  form: NonNullable<DiverProfile["diverMedicalForm"]>;
  personId: string;
  locale: string;
  timezone: string;
  t: StaffTranslator;
}) {
  return (
    <div className="flex flex-wrap items-center gap-x-4 gap-y-2 px-5 pb-3 text-sm sm:px-6">
      <a
        href={`/api/medical-clearances/${form.recordId}/diver-form`}
        target="_blank"
        rel="noreferrer"
        className="font-medium text-primary underline underline-offset-2"
      >
        {t("divers.waiver.openDiverForm", {
          date: formatCalendarDate(calendarDateInTimezone(form.sentAt, timezone), locale),
        })}
      </a>
      <form action={rejectDiverMedicalFormAction.bind(null, personId)}>
        <input type="hidden" name="recordId" value={form.recordId} />
        <SubmitButton
          pendingLabel={t("words.busy.deleting")}
          className={buttonClass({ variant: "link", size: "sm", flush: true })}
        >
          {t("divers.waiver.rejectDiverForm")}
        </SubmitButton>
      </form>
    </div>
  );
}
