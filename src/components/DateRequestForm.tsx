"use client";

import { useTranslations } from "next-intl";
import { useEffect, useState, useTransition } from "react";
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
import { ITEM_TITLE_CLASS, LEAD_TITLE_CLASS } from "@/components/ui/typography";
import { telHref } from "@/lib/messages/contact-links";
import { isOneOf } from "@/lib/platform/is-one-of";
import {
  COURSE_INQUIRY_EXPERIENCE,
  COURSE_INQUIRY_EXPERIENCE_KEYS,
  type CourseInquiryExperience,
  type DateRequestCopy,
  type InquiryFormState,
} from "@/lib/training/course-inquiry";
import { MAX_PUBLIC_PARTY_SIZE } from "@/lib/trips/trips";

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
}: {
  submitRequest: (prevState: InquiryFormState, formData: FormData) => Promise<InquiryFormState>;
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
}) {
  const t = useTranslations();
  const [pending, startTransition] = useTransition();
  const [state, setState] = useState<InquiryFormState>({});
  const [interest, setInterest] = useState("");
  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [phone, setPhone] = useState("");
  const [preferredDate, setPreferredDate] = useState("");
  const [alternateDate, setAlternateDate] = useState("");
  const [timing, setTiming] = useState("");
  const [diversInput, setDiversInput] = useState("1");
  const [experience, setExperience] = useState<CourseInquiryExperience | "">("");
  const [message, setMessage] = useState("");
  const [charter, setCharter] = useState(false);
  const [flexible, setFlexible] = useState(false);
  useEffect(() => {
    if (!askInterest || recoveryActivity) return;
    const group = groupRequestContext(window.location.search);
    if (!group) return;
    setInterest(group.trip);
    if (group.date) setPreferredDate(group.date);
    if (group.count) setDiversInput(String(group.count));
    setCharter(offerCharter);
  }, [askInterest, offerCharter, recoveryActivity]);
  const [contactMissing, setContactMissing] = useState(false);
  const [interestMissing, setInterestMissing] = useState(false);

  const headingId = `${sectionId}-heading`;

  /**
   * Requires what it is about (when asked) and an email or a phone, never both;
   * evaluates all before returning so every refusal shows at once.
   */
  function requireAnswerable(): boolean {
    const hasInterest = !askInterest || Boolean(interest.trim());
    const hasContact = Boolean(email.trim() || phone.trim());
    setInterestMissing(!hasInterest);
    setContactMissing(!hasContact);
    return hasInterest && hasContact;
  }

  function sendRequest() {
    if (!requireAnswerable()) return;
    const formData = new FormData();
    if (askInterest && interest) formData.set("interest", interest);
    if (recoveryActivity) formData.set("recoveryActivityId", recoveryActivity.id);
    if (name) formData.set("name", name);
    if (email) formData.set("email", email);
    if (phone) formData.set("phone", phone);
    if (preferredDate) formData.set("preferredDate", preferredDate);
    if (alternateDate) formData.set("alternateDate", alternateDate);
    if (flexible) formData.set("dateFlexible", "on");
    if (timing) formData.set("timing", timing);
    if (diversInput) formData.set("divers", diversInput);
    if (experience) formData.set("experience", experience);
    if (message) formData.set("message", message);
    if (offerCharter && charter) formData.set("charter", "true");
    startTransition(async () => {
      setState(await submitRequest({}, formData));
    });
  }

  const contactLine = (
    <DateRequestContactLine contactEmail={contactEmail} contactPhone={contactPhone} copy={copy} />
  );

  const body = state.success ? (
    <div className="rise-in mt-6 rounded-panel border border-border bg-surface-sunken p-6">
      <p className="font-semibold">{copy.sentHeading}</p>
      <p className="mt-2 text-sm text-muted">{copy.sentBody}</p>
      {contactLine}
    </div>
  ) : (
    <>
      <p className="mt-3 max-w-2xl text-muted">{copy.intro}</p>
      {state.error ? <ErrorToast message={state.error} /> : null}

      <div className="mt-6 max-w-3xl">
        <FieldGrid columns={2} className="content-start gap-y-5">
          {askInterest ? (
            <Field
              label={copy.whatToDive}
              className="sm:col-span-2"
              error={interestMissing ? t("inquiry.errors.interestRequired") : null}
            >
              {/* Native `required` draws the asterisk; the `type="button"` send means `requireAnswerable` stays the gate. */}
              <input
                name="interest"
                required
                maxLength={200}
                value={interest}
                onChange={(event) => {
                  setInterest(event.target.value);
                  setInterestMissing(false);
                }}
                placeholder={copy.whatToDivePlaceholder}
                className={controlClass}
              />
            </Field>
          ) : null}
          {recoveryActivity ? null : (
            <DateOptions
              copy={copy}
              preferredDate={preferredDate}
              onPreferredDate={setPreferredDate}
              timing={timing}
              onTiming={setTiming}
              flexible={flexible}
              onFlexible={setFlexible}
            />
          )}
          <Field label={copy.yourName} hint={t("common.optional")}>
            <input
              name="name"
              autoComplete="name"
              maxLength={120}
              value={name}
              onChange={(event) => setName(event.target.value)}
              placeholder={copy.namePlaceholder}
              className={controlClass}
            />
          </Field>
          {/* `description`, not `hint`: a caption-slot sentence knocks this box out of line with the phone. */}
          <Field
            label={copy.yourEmail}
            hint={t("common.optional")}
            description={copy.contactHint}
            error={contactMissing ? t("inquiry.errors.contactRequired") : null}
          >
            <input
              name="email"
              type="email"
              inputMode="email"
              autoComplete="email"
              maxLength={200}
              value={email}
              onChange={(event) => {
                setEmail(event.target.value);
                setContactMissing(false);
              }}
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
              aria-invalid={contactMissing}
              value={phone}
              onChange={(event) => {
                setPhone(event.target.value);
                setContactMissing(false);
              }}
              placeholder={copy.phonePlaceholder}
              className={controlClass}
            />
          </Field>
          <Field label={copy.howManyDivers} hint={t("common.optional")}>
            <input
              name="divers"
              type="number"
              min={1}
              max={MAX_PUBLIC_PARTY_SIZE}
              value={diversInput}
              onChange={(event) => setDiversInput(event.target.value)}
              className={controlClass}
            />
          </Field>
        </FieldGrid>
        {offerCharter ? (
          <ChoiceRow
            type="checkbox"
            name="charter"
            checked={charter}
            onChange={(event) => setCharter(event.target.checked)}
            className="mt-5 text-sm font-medium"
          >
            <span className="block">{copy.charterLabel}</span>
            <span className="block text-xs font-normal text-muted">{copy.charterHint}</span>
          </ChoiceRow>
        ) : null}

        {/* The rare path, collapsed (principle 8); closed, these still submit. */}
        <details className="group/more mt-6">
          <summary className="-mx-2 inline-flex min-h-11 cursor-pointer list-none items-center gap-2 rounded-lg px-2 text-sm font-medium text-muted select-none transition-brand [&::-webkit-details-marker]:hidden hover:text-primary">
            <DisclosureCaret className="group-open/more:rotate-90" />
            {copy.moreDetails}
          </summary>
          <FieldGrid columns={2} className="mt-4 content-start gap-y-5">
            {recoveryActivity ? null : (
              <Field label={copy.alternateDate} hint={t("common.optional")}>
                <DateField
                  name="alternateDate"
                  value={alternateDate}
                  onChange={(event) => setAlternateDate(event.target.value)}
                />
              </Field>
            )}
            {recoveryActivity ? null : (
              <Field label={copy.whereYouAreUpTo}>
                <select
                  name="experience"
                  value={experience}
                  onChange={(event) => {
                    const next = event.target.value;
                    if (next === "" || isOneOf(COURSE_INQUIRY_EXPERIENCE, next)) {
                      setExperience(next);
                    }
                  }}
                  className={controlClass}
                >
                  <option value="">{copy.chooseOne}</option>
                  {COURSE_INQUIRY_EXPERIENCE.map((option) => (
                    <option key={option} value={option}>
                      {t(COURSE_INQUIRY_EXPERIENCE_KEYS[option])}
                    </option>
                  ))}
                </select>
              </Field>
            )}
            <Field label={copy.anythingElse} hint={t("common.optional")} className="sm:col-span-2">
              <textarea
                name="message"
                rows={4}
                maxLength={1500}
                value={message}
                onChange={(event) => setMessage(event.target.value)}
                placeholder={copy.messagePlaceholder}
                className={textareaClassFor(4)}
              />
            </Field>
          </FieldGrid>
        </details>

        <div className="mt-8 flex flex-wrap items-center gap-3">
          <button
            type="button"
            disabled={pending}
            aria-busy={pending}
            onClick={sendRequest}
            className={buttonClass()}
          >
            {pending ? copy.sending : copy.send}
          </button>
        </div>
        {contactLine}
      </div>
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
function DateOptions({
  copy,
  preferredDate,
  onPreferredDate,
  timing,
  onTiming,
  flexible,
  onFlexible,
}: {
  copy: DateRequestCopy;
  preferredDate: string;
  onPreferredDate: (value: string) => void;
  timing: string;
  onTiming: (value: string) => void;
  flexible: boolean;
  onFlexible: (value: boolean) => void;
}) {
  const t = useTranslations();
  return (
    <fieldset className="sm:col-span-2">
      <legend className={ITEM_TITLE_CLASS}>{copy.dateOptionsHeading}</legend>
      <FieldGrid columns={2} className="mt-3 gap-y-5">
        <Field label={copy.preferredDate} hint={t("common.optional")}>
          <DateField
            name="preferredDate"
            value={preferredDate}
            onChange={(event) => onPreferredDate(event.target.value)}
          />
        </Field>
        <Field label={copy.whenSuits} hint={t("common.optional")}>
          <input
            name="timing"
            maxLength={200}
            value={timing}
            onChange={(event) => onTiming(event.target.value)}
            placeholder={copy.whenSuitsPlaceholder}
            className={controlClass}
          />
        </Field>
      </FieldGrid>
      <ChoiceRow
        type="checkbox"
        name="dateFlexible"
        checked={flexible}
        onChange={(event) => onFlexible(event.target.checked)}
        className="mt-4 text-sm font-medium"
      >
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

/** URL context only prefills a request; it never identifies or reserves anyone. */
function groupRequestContext(search: string) {
  const query = new URLSearchParams(search);
  const trip = query.get("groupTrip")?.trim().slice(0, 120);
  if (!trip) return null;
  const date = query.get("groupDate");
  const count = Number(query.get("groupSize"));
  return {
    trip,
    date: date && /^\d{4}-\d{2}-\d{2}$/.test(date) ? date : null,
    count: Number.isInteger(count) && count >= 1 && count <= MAX_PUBLIC_PARTY_SIZE ? count : null,
  };
}
