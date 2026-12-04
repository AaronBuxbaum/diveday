"use client";

import { useTranslations } from "next-intl";
import { useActionState, useEffect, useState } from "react";
import { AssistPhotoButton } from "@/components/assists/AssistPhotoButton";
import { SMS_CONSENT_ONCE_FILLED, SmsConsentNote } from "@/components/SmsConsentNote";

import { SubmitButton } from "@/components/SubmitButton";
import { buttonClass } from "@/components/ui/button";
import { controlClass, Field, FieldGrid, FormStatus } from "@/components/ui/form";
import { LEAD_TITLE_CLASS } from "@/components/ui/typography";
import { DIVER_CERT_LEVEL_KEYS } from "@/i18n/next-dive-labels";
import { DIVER_CERTIFICATION_AGENCY_KEYS } from "@/i18n/readiness-labels";
import { RENTAL_FIT_TEXT_LIMITS } from "@/lib/gear/rentals";
import {
  SELF_DECLARED_AGENCIES,
  SELF_DECLARED_LEVELS,
  SELF_REGISTRATION_DONE,
  type SelfRegistrationFormState,
} from "@/lib/people/self-registration";

import styles from "./RegisterForm.module.css";

/**
 * **The counter's QR, as a form** (issue #1236).
 *
 * A diver who has not booked anything types their name in, and the shop has a
 * person, a self-declared card and a set of sizes before they walk through the
 * door — the pre-arrival onboarding twelve of the 32 surveyed products sell and
 * DiveDay had no door for.
 *
 * **One ending, whatever happened.** The done state says the same sentence for
 * a diver the shop has never seen and for one who registered last season, and
 * for one whose medical answers will refer them to a physician. Anything else
 * would let an anonymous visitor type an address and learn who dives here —
 * the rule is stated in full in `src/lib/people/self-registration.ts`, and the reason
 * it lives there rather than in a comment on this file is that it constrains
 * the write, the action and this component together.
 *
 * The certification hint is the other load-bearing sentence: what the diver
 * types is filed as their own word, never as evidence, and the card is checked
 * on the day. Saying so here is what makes the honest thing the obvious thing.
 */
export function RegisterForm({
  action,
  shopName,
  readCardPhoto,
}: {
  // i18n-exempt: type annotation, not copy.
  action: (
    prev: SelfRegistrationFormState,
    formData: FormData,
  ) => Promise<SelfRegistrationFormState>;
  shopName: string;
  /** Claude reads a card photo into the three card boxes; absent while assists are dark. */
  readCardPhoto?: (image: {
    data: string;
    mediaType: string;
  }) => Promise<Record<string, string> | null>;
}) {
  const t = useTranslations();
  const [state, formAction] = useActionState<SelfRegistrationFormState, FormData>(action, {});

  const [agency, setAgency] = useState("");
  const [level, setLevel] = useState("");
  const [identifier, setIdentifier] = useState("");
  const [hydrated, setHydrated] = useState(false);
  useEffect(() => setHydrated(true), []);

  if (state.status === SELF_REGISTRATION_DONE) {
    return (
      <div className="mt-8">
        <h2 className={LEAD_TITLE_CLASS}>{t("register.doneTitle")}</h2>
        <p className="mt-2 text-muted">{t("register.doneBody", { shop: shopName })}</p>
      </div>
    );
  }

  return (
    <form
      action={formAction}
      data-hydrated={hydrated ? "true" : undefined}
      // An action refusal must retain the native selects as well as typed fields.
      // Success replaces the form above, so there is no successful form to reset.
      onReset={(event) => event.preventDefault()}
      className="mt-8 flex flex-col gap-8"
    >
      <FieldGrid columns={2}>
        <Field label={t("register.nameLabel")} htmlFor="fullName">
          <input
            id="fullName"
            name="fullName"
            required
            maxLength={120}
            autoComplete="name"
            className={controlClass}
          />
        </Field>
        <Field
          hint={t("common.optional")}
          label={t("register.emailLabel")}
          // `description`, not `hint`: `hint` is the inline "(optional)" slot, and a
          // whole sentence there wraps the caption row and knocks this box out of
          // line with the one beside it.
          description={t("register.contactHint")}
          htmlFor="email"
        >
          <input
            id="email"
            name="email"
            type="email"
            maxLength={200}
            autoComplete="email"
            className={controlClass}
          />
        </Field>
        <Field
          hint={t("common.optional")}
          label={t("register.phoneLabel")}
          htmlFor="phone"
          // Shown once the field holds a number, the moment the words start
          // to apply (visual review 2026-10-24, B22). Always in the server
          // HTML, hidden by CSS while the box is empty, so a no-JS submit
          // still carried them (H-20260724-channel-sends-booking-waiver). The words never change.
          description={<SmsConsentNote t={t} />}
          className={SMS_CONSENT_ONCE_FILLED}
        >
          <input
            id="phone"
            name="phone"
            type="tel"
            maxLength={30}
            autoComplete="tel"
            placeholder=" "
            className={controlClass}
          />
        </Field>
      </FieldGrid>

      <fieldset className={styles.certificationFields}>
        <legend className={LEAD_TITLE_CLASS}>{t("register.certHeading")}</legend>
        <p className="mt-1 mb-4 text-sm text-muted">{t("register.certHint")}</p>
        <FieldGrid columns={2}>
          <Field label={t("register.agencyLabel")} htmlFor="agency">
            <select
              id="agency"
              name="agency"
              value={agency}
              onChange={(event) => setAgency(event.target.value)}
              className={controlClass}
            >
              <option value="">{t("register.agencyNone")}</option>
              {SELF_DECLARED_AGENCIES.map((agency) => (
                <option key={agency} value={agency}>
                  {t(DIVER_CERTIFICATION_AGENCY_KEYS[agency])}
                </option>
              ))}
            </select>
          </Field>
          <Field
            label={t("register.levelLabel")}
            htmlFor="level"
            className={styles.certificationDetails}
          >
            <select
              id="level"
              name="level"
              value={level}
              onChange={(event) => setLevel(event.target.value)}
              className={controlClass}
            >
              <option value="">{t("register.levelPlaceholder")}</option>
              {SELF_DECLARED_LEVELS.map((level) => (
                <option key={level} value={level}>
                  {t(DIVER_CERT_LEVEL_KEYS[level])}
                </option>
              ))}
            </select>
          </Field>
          <Field
            hint={t("common.optional")}
            label={t("register.identifierLabel")}
            htmlFor="identifier"
            className={styles.certificationDetails}
          >
            <input
              id="identifier"
              name="identifier"
              value={identifier}
              onChange={(event) => setIdentifier(event.target.value)}
              maxLength={120}
              className={controlClass}
            />
          </Field>
        </FieldGrid>
        <p className={`mt-3 text-base text-muted ${styles.uncertified}`}>
          {t("register.uncertified")}
        </p>
        {readCardPhoto ? (
          <AssistPhotoButton
            read={readCardPhoto}
            label={t("register.cardPhoto")}
            pendingLabel={t("register.cardPhotoPending")}
            emptyLabel={t("register.cardPhotoNothing")}
            className="mt-3"
          />
        ) : null}
      </fieldset>

      <fieldset>
        <legend className={LEAD_TITLE_CLASS}>{t("register.sizesHeading")}</legend>
        <p className="mt-1 mb-4 text-sm text-muted">{t("register.sizesHint")}</p>
        {/* The same cap the action parses with and every later fit form reads
            (`RENTAL_FIT_TEXT_LIMITS.size`), never a literal: a box wider than
            the schema's own bound accepts a size the diver's gear form could
            not save back, which is issue #1754 from this door. */}
        <FieldGrid columns={3}>
          <Field
            hint={t("common.optional")}
            label={t("register.wetsuitLabel")}
            htmlFor="wetsuitSize"
          >
            <input
              id="wetsuitSize"
              name="wetsuitSize"
              maxLength={RENTAL_FIT_TEXT_LIMITS.size}
              className={controlClass}
            />
          </Field>
          <Field hint={t("common.optional")} label={t("register.bootLabel")} htmlFor="bootSize">
            <input
              id="bootSize"
              name="bootSize"
              maxLength={RENTAL_FIT_TEXT_LIMITS.size}
              className={controlClass}
            />
          </Field>
          <Field hint={t("common.optional")} label={t("register.finLabel")} htmlFor="finSize">
            <input
              id="finSize"
              name="finSize"
              maxLength={RENTAL_FIT_TEXT_LIMITS.size}
              className={controlClass}
            />
          </Field>
        </FieldGrid>
      </fieldset>

      <div className="flex flex-wrap items-center gap-3">
        <SubmitButton pendingLabel={t("words.busy.sending")} className={buttonClass()}>
          {t("register.submit")}
        </SubmitButton>
        <FormStatus tone={state.error ? "danger" : undefined}>{state.error}</FormStatus>
      </div>
    </form>
  );
}
