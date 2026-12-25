import type { bindFormDraft, draftForForm } from "@/app/actions/form-draft-props";
import { AutoOpenDetails } from "@/components/AutoOpenDetails";
import { FormDraft } from "@/components/FormDraft";
import { formDraftCopy } from "@/components/form-draft-copy";
import { SubmitButton } from "@/components/SubmitButton";
import { PersonFieldTrio } from "@/components/seat-diver/PersonFieldTrio";
import { buttonClass } from "@/components/ui/button";
import { cardSummaryClass, sectionCardClass } from "@/components/ui/card";
import { SummaryCaret } from "@/components/ui/disclosure";
import { FieldActions, FormStatus } from "@/components/ui/form";
import type { NoticeTone } from "@/components/ui/tone";
import { SECTION_TITLE_CLASS } from "@/components/ui/typography";
import { StaffIntlProvider } from "@/i18n/StaffIntlProvider";
import type { StaffMessageKey, StaffTranslator } from "@/i18n/staff-messages";
import type { CallOutcome } from "@/lib/messages/took-a-call";
import { tookACallAction } from "../../call-actions";
import { CallNoteSlot } from "./CallNoteSlot";
import { type CallDeparture, TookACallFields } from "./TookACallFields";

const CALL_FIELD_MESSAGES = [
  "calls.outcomeHeading",
  "calls.outcome",
  "calls.departureLabel",
  "calls.departureUnchosen",
  "calls.noDepartures",
  "calls.interestLabel",
  "calls.interestPlaceholder",
  "calls.preferredDateLabel",
  "calls.diversLabel",
  "calls.noteLabel",
  "seatDiver.optionalHint",
] as const;

/** The panel's last section: a call that seats nobody, written down. Open when a draft or a refusal waits in it. */
export function TookACallForm({
  shop,
  draftBinding,
  draft,
  open,
  notice,
  departures,
  defaultOutcome,
  locale,
  t,
}: {
  shop: { id: string; timezone: string; waitlistEnabled: boolean };
  draftBinding: ReturnType<typeof bindFormDraft>;
  draft: ReturnType<typeof draftForForm>;
  open: boolean;
  notice: { tone: NoticeTone; key: StaffMessageKey } | undefined;
  departures: readonly CallDeparture[];
  defaultOutcome: CallOutcome | null;
  locale: string;
  t: StaffTranslator;
}) {
  return (
    <AutoOpenDetails
      openOnHash="call"
      id="call"
      open={open}
      className={sectionCardClass({
        padding: "none",
        className: "group/call mt-10 scroll-mt-24",
      })}
    >
      <summary className={cardSummaryClass({ className: "min-h-11 justify-between p-5 sm:p-6" })}>
        <h2 className={SECTION_TITLE_CLASS}>{t("calls.title")}</h2>
        <SummaryCaret
          line={`h-lh ${SECTION_TITLE_CLASS}`}
          className="size-4 text-muted group-open/call:rotate-90"
        />
      </summary>
      <form
        key={draftBinding.scope}
        action={tookACallAction}
        className="border-t border-border p-5 sm:p-6"
      >
        <FormDraft
          form="took_a_call"
          draft={draft}
          actions={draftBinding.actions}
          copy={formDraftCopy(t)}
        />
        <CallNoteSlot shopId={shop.id} t={t} />
        <PersonFieldTrio
          as="div"
          email="optional"
          nameLabel={t("seatDiver.nameLabel")}
          emailLabel={t("seatDiver.emailLabel")}
          phoneLabel={t("seatDiver.phoneLabel")}
          optionalHint={t("seatDiver.optionalHint")}
        />
        <StaffIntlProvider
          locale={locale}
          timeZone={shop.timezone}
          namespaces={CALL_FIELD_MESSAGES}
        >
          <TookACallFields
            departures={departures}
            waitlistOn={shop.waitlistEnabled}
            defaultOutcome={defaultOutcome}
          />
        </StaffIntlProvider>
        <FieldActions className="mt-4">
          <SubmitButton pendingLabel={t("calls.submitting")} className={buttonClass()}>
            {t("calls.submit")}
          </SubmitButton>
          <FormStatus tone={notice?.tone ?? "danger"}>{notice ? t(notice.key) : null}</FormStatus>
        </FieldActions>
      </form>
    </AutoOpenDetails>
  );
}
