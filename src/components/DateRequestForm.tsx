"use client";

import { useTranslations } from "next-intl";
import { type ReactNode, useEffect, useRef, useState, useTransition } from "react";
import { applyFormFields } from "@/components/apply-form-fields";
import {
  givenAnswers,
  groupRequestFields,
  type MissingAnswer,
  missingAnswers,
} from "@/components/date-request-answers";
import { ErrorToast } from "@/components/Toast";
import { buttonClass } from "@/components/ui/button";
import { DisclosureCaret } from "@/components/ui/DisclosureCaret";
import { DisclosureRow, DisclosureRowMessage } from "@/components/ui/disclosure";
import {
  ChoiceRow,
  controlClass,
  DateField,
  Field,
  FieldGrid,
  textareaClassFor,
} from "@/components/ui/form";
import { Select } from "@/components/ui/Select";
import { TapButton } from "@/components/ui/TapButton";
import { ITEM_TITLE_CLASS, LEAD_TITLE_CLASS } from "@/components/ui/typography";
import { telHref } from "@/lib/messages/contact-links";
import {
  COURSE_INQUIRY_EXPERIENCE,
  COURSE_INQUIRY_EXPERIENCE_KEYS,
  type DateRequestCopy,
  type InquiryFormState,
} from "@/lib/training/course-inquiry";
import { MAX_PUBLIC_PARTY_SIZE } from "@/lib/trips/trips";

type SubmitRequest = (prevState: InquiryFormState, formData: FormData) => Promise<InquiryFormState>;

type DateRequestFormProps = {
  submitRequest: SubmitRequest;
  /** True on the schedule page, where there is no course to be about. */
  askInterest?: boolean;
  sectionId?: string;
  /** Null when the shop has no contact details; only the contact line stands down. */
  contactEmail: string | null;
  contactPhone: string | null;
  /** Collapse the low-frequency schedule request behind its own disclosure. */
  collapsible?: boolean;
  /** The section's top margin, owned by the host's rhythm. Ignored by the collapsible row. */
  className?: string;
  /** The heading's rung, the host's. Ignored by the collapsible row. */
  headingClassName?: string;
  /**
   * Offer "a boat just for our group": a shop that runs boats
   * and keeps private charters on. The server checks both again.
   */
  offerCharter?: boolean;
  copy: DateRequestCopy;
  recoveryActivity?: { id: string; title: string };
};

/**
 * A diver's request for a date nobody scheduled, recorded as an interest the
 * desk can act on (grouped on /shop/<shop>/requests). On a course page and on
 * the schedule page; with no course, `askInterest` asks what it is about
 * (`interests_scope_columns` refuses a row naming neither). Rare answers sit
 * behind "More details" and still submit from the closed `<details>`.
 * Called through `useTransition`, not `<form action>`, so the required-field
 * guards run first; `submitRequest` is bound by the page.
 */
export function DateRequestForm({
  submitRequest,
  askInterest = false,
  sectionId = "get-in-touch",
  contactEmail,
  contactPhone,
  collapsible = false,
  className = "",
  headingClassName = LEAD_TITLE_CLASS,
  offerCharter = false,
  copy,
  recoveryActivity,
}: DateRequestFormProps) {
  const t = useTranslations();
  const { composer, pending, state, missing, answered, sendRequest } = useDateRequest({
    submitRequest,
    askInterest,
    offerCharter,
    recoveryActivity,
  });

  const headingId = `${sectionId}-heading`;
  const contactMissing = missing.includes("contact");

  const contactLine = (
    <DateRequestContactLine contactEmail={contactEmail} contactPhone={contactPhone} copy={copy} />
  );

  const body = state.success ? (
    <RequestSent copy={copy} contactLine={contactLine} />
  ) : (
    <>
      <p className="mt-3 max-w-2xl text-muted">{copy.intro}</p>
      {state.error ? <ErrorToast message={state.error} /> : null}

      <form ref={composer} className="mt-6 max-w-3xl">
        <FieldGrid columns={2} className="content-start gap-y-5">
          {askInterest ? (
            <InterestField
              copy={copy}
              missing={missing.includes("interest")}
              onAnswered={() => answered("interest")}
            />
          ) : null}
          {recoveryActivity ? null : <DateOptions copy={copy} />}
          <Field label={copy.yourName} hint={t("common.optional")}>
            <input
              name="name"
              autoComplete="name"
              maxLength={120}
              placeholder={copy.namePlaceholder}
              className={controlClass}
            />
          </Field>
          <ContactFields
            copy={copy}
            missing={contactMissing}
            onAnswered={() => answered("contact")}
          />
          <Field label={copy.howManyDivers} hint={t("common.optional")}>
            <input
              name="divers"
              type="number"
              min={1}
              max={MAX_PUBLIC_PARTY_SIZE}
              defaultValue={1}
              className={controlClass}
            />
          </Field>
        </FieldGrid>
        {offerCharter ? (
          <ChoiceRow
            type="checkbox"
            name="charter"
            value="true"
            className="mt-5 text-sm font-medium"
          >
            <span className="block">{copy.charterLabel}</span>
            <span className="block text-xs font-normal text-muted">{copy.charterHint}</span>
          </ChoiceRow>
        ) : null}

        {/* The rare path, collapsed (principle 8); closed, these still submit. */}
        <MoreDetails copy={copy} aboutActivity={recoveryActivity !== undefined} />

        <div className="mt-8 flex flex-wrap items-center gap-3">
          <TapButton
            disabled={pending}
            aria-busy={pending}
            onClick={sendRequest}
            className={buttonClass()}
          >
            {pending ? copy.sending : copy.send}
          </TapButton>
        </div>
        {contactLine}
      </form>
    </>
  );

  // Collapsed, one row of its host's group; the row owns the heading and chevron.
  if (collapsible) {
    // An answered row drops its disclosure: a chevron would offer a form that no longer exists.
    if (state.success) {
      return (
        <DisclosureRowMessage id={sectionId} heading={copy.sentHeading}>
          {copy.sentBody}
          {contactLine}
        </DisclosureRowMessage>
      );
    }
    return (
      <DisclosureRow id={sectionId} heading={copy.heading}>
        {body}
      </DisclosureRow>
    );
  }

  return (
    <section
      id={sectionId}
      aria-labelledby={headingId}
      className={`scroll-mt-8 ${className}`.trim()}
    >
      <h2 id={headingId} className={headingClassName}>
        {copy.heading}
      </h2>
      {body}
    </section>
  );
}

/** The dates question: a first-choice day, when suits, and whether the dates can move. */
function DateOptions({ copy }: { copy: DateRequestCopy }) {
  const t = useTranslations();
  return (
    <fieldset className="sm:col-span-2">
      <legend className={ITEM_TITLE_CLASS}>{copy.dateOptionsHeading}</legend>
      <FieldGrid columns={2} className="mt-3 gap-y-5">
        <Field label={copy.preferredDate} hint={t("common.optional")}>
          <DateField name="preferredDate" />
        </Field>
        <Field label={copy.whenSuits} hint={t("common.optional")}>
          <input
            name="timing"
            maxLength={200}
            placeholder={copy.whenSuitsPlaceholder}
            className={controlClass}
          />
        </Field>
      </FieldGrid>
      <ChoiceRow type="checkbox" name="dateFlexible" className="mt-4 text-sm font-medium">
        {copy.datesFlexible}
      </ChoiceRow>
    </fieldset>
  );
}

/** The shop's own address and number; either alone is enough, and none renders nothing. */
function DateRequestContactLine({
  contactEmail,
  contactPhone,
  copy,
}: {
  contactEmail: string | null | undefined;
  contactPhone: string | null | undefined;
  copy: Pick<DateRequestCopy, "orWriteTo" | "callLabel" | "orCall">;
}) {
  const emailLink = contactEmail ? (
    <a href={`mailto:${contactEmail}`} className="font-medium text-primary hover:underline">
      {contactEmail}
    </a>
  ) : null;
  const phoneLink = contactPhone ? (
    <a href={telHref(contactPhone)} className="font-medium text-primary hover:underline">
      {contactPhone}
    </a>
  ) : null;
  return emailLink || phoneLink ? (
    <p className="mt-4 text-sm text-muted">
      {emailLink ? (
        <>
          {copy.orWriteTo} {emailLink}
          {phoneLink ? (
            <>
              {" "}
              · {copy.callLabel} {phoneLink}
            </>
          ) : null}
        </>
      ) : (
        <>
          {copy.orCall} {phoneLink}
        </>
      )}
      .
    </p>
  ) : null;
}

function RequestSent({ copy, contactLine }: { copy: DateRequestCopy; contactLine: ReactNode }) {
  return (
    <div className="rise-in mt-6 rounded-panel border border-border bg-surface-sunken p-6">
      <p className="font-semibold">{copy.sentHeading}</p>
      <p className="mt-2 text-sm text-muted">{copy.sentBody}</p>
      {contactLine}
    </div>
  );
}

function ContactFields({
  copy,
  missing,
  onAnswered,
}: {
  copy: DateRequestCopy;
  missing: boolean;
  onAnswered: () => void;
}) {
  const t = useTranslations();
  return (
    <>
      {/* `description`, not `hint`: a caption-slot sentence knocks this box out of line with the phone. */}
      <Field
        label={copy.yourEmail}
        hint={t("common.optional")}
        description={copy.contactHint}
        error={missing ? t("inquiry.errors.contactRequired") : null}
      >
        <input
          name="email"
          type="email"
          inputMode="email"
          autoComplete="email"
          maxLength={200}
          onChange={onAnswered}
          placeholder={copy.emailPlaceholder}
          className={controlClass}
        />
      </Field>
      <Field label={copy.yourPhone} hint={t("common.optional")}>
        <input
          name="phone"
          type="tel"
          autoComplete="tel"
          maxLength={30}
          aria-invalid={missing}
          onChange={onAnswered}
          placeholder={copy.phonePlaceholder}
          className={controlClass}
        />
      </Field>
    </>
  );
}

function MoreDetails({ copy, aboutActivity }: { copy: DateRequestCopy; aboutActivity: boolean }) {
  const t = useTranslations();
  return (
    <details className="group/more mt-6">
      <summary className="-mx-2 inline-flex min-h-11 cursor-pointer list-none items-center gap-2 rounded-lg px-2 text-sm font-medium text-muted select-none transition-brand [&::-webkit-details-marker]:hidden hover:text-primary">
        <DisclosureCaret className="group-open/more:rotate-90" />
        {copy.moreDetails}
      </summary>
      <FieldGrid columns={2} className="mt-4 content-start gap-y-5">
        {aboutActivity ? null : (
          <Field label={copy.alternateDate} hint={t("common.optional")}>
            <DateField name="alternateDate" />
          </Field>
        )}
        {aboutActivity ? null : (
          <Field label={copy.whereYouAreUpTo}>
            <Select name="experience" className={controlClass}>
              <option value="">{copy.chooseOne}</option>
              {COURSE_INQUIRY_EXPERIENCE.map((option) => (
                <option key={option} value={option}>
                  {t(COURSE_INQUIRY_EXPERIENCE_KEYS[option])}
                </option>
              ))}
            </Select>
          </Field>
        )}
        <Field label={copy.anythingElse} hint={t("common.optional")} className="sm:col-span-2">
          <textarea
            name="message"
            rows={4}
            maxLength={1500}
            placeholder={copy.messagePlaceholder}
            className={textareaClassFor(4)}
          />
        </Field>
      </FieldGrid>
    </details>
  );
}

function useDateRequest({
  submitRequest,
  askInterest,
  offerCharter,
  recoveryActivity,
}: {
  submitRequest: SubmitRequest;
  askInterest: boolean;
  offerCharter: boolean;
  recoveryActivity: { id: string; title: string } | undefined;
}) {
  const [pending, startTransition] = useTransition();
  const [state, setState] = useState<InquiryFormState>({});
  const [missing, setMissing] = useState<readonly MissingAnswer[]>([]);
  const composer = useRef<HTMLFormElement>(null);
  useEffect(() => {
    if (!askInterest || recoveryActivity || !composer.current) return;
    const fields = groupRequestFields(window.location.search, offerCharter);
    if (fields) applyFormFields(composer.current, fields);
  }, [askInterest, offerCharter, recoveryActivity]);

  function answered(answer: MissingAnswer) {
    setMissing((current) => current.filter((gap) => gap !== answer));
  }

  function sendRequest() {
    if (!composer.current) return;
    const answers = givenAnswers(new FormData(composer.current));
    const gaps = missingAnswers(answers, askInterest);
    setMissing(gaps);
    if (gaps.length > 0) return;
    if (recoveryActivity) answers.set("recoveryActivityId", recoveryActivity.id);
    startTransition(async () => {
      setState(await submitRequest({}, answers));
    });
  }

  return { composer, pending, state, missing, answered, sendRequest };
}

function InterestField({
  copy,
  missing,
  onAnswered,
}: {
  copy: DateRequestCopy;
  missing: boolean;
  onAnswered: () => void;
}) {
  const t = useTranslations();
  return (
    <Field
      label={copy.whatToDive}
      className="sm:col-span-2"
      error={missing ? t("inquiry.errors.interestRequired") : null}
    >
      {/* Native `required` draws the asterisk; the `type="button"` send means `missingAnswers` stays the gate. */}
      <input
        name="interest"
        required
        maxLength={200}
        onChange={onAnswered}
        placeholder={copy.whatToDivePlaceholder}
        className={controlClass}
      />
    </Field>
  );
}
