"use client";

import { useActionState, useState } from "react";
import { SubmitButton } from "@/components/SubmitButton";
import { buttonClass } from "@/components/ui/button";
import { FieldErrorFocus } from "@/components/ui/FieldErrorFocus";
import { ChoicePill, controlClass, Field, FieldGrid, FormStatus } from "@/components/ui/form";
import {
  asksWhichSystem,
  SETUP_CURRENT_SYSTEMS,
  SETUP_HONEYPOT_FIELD,
  SETUP_PHONE_MAX,
  SETUP_TEXT_MAX,
  type SetupCurrentSystem,
  type SetupField,
  type SetupFieldError,
} from "@/lib/shop-setup/setup-requests";
import { submitSetupRequestAction } from "../actions";

/** Every word the form shows, resolved on the server in the reader's language. */
export type SetupRequestFormWords = {
  // copy-type-ok: there when the rule was set
  shopName: string;
  // copy-type-ok: there when the rule was set
  region: string;
  // copy-type-ok: there when the rule was set
  currentSystem: string;
  // copy-type-ok: there when the rule was set
  notSpecified: string;
  current: Record<SetupCurrentSystem, string>;
  // copy-type-ok: there when the rule was set
  whichSystem: string;
  // copy-type-ok: there when the rule was set
  anotherSystem: string;
  // copy-type-ok: there when the rule was set
  contactName: string;
  // copy-type-ok: there when the rule was set
  email: string;
  // copy-type-ok: there when the rule was set
  phone: string;
  // copy-type-ok: there when the rule was set
  optional: string;
  // copy-type-ok: there when the rule was set
  website: string;
  // copy-type-ok: there when the rule was set
  submit: string;
  // copy-type-ok: there when the rule was set
  sending: string;
  // copy-type-ok: there when the rule was set
  errors: { required: string; invalid: string; email: string };
  // copy-type-ok: there when the rule was set
  rateLimited: string;
};

/** The set-up request form (ADR 20261007-setup-request-form). */
export function SetupRequestForm({
  source,
  words,
  systems,
  preselect,
}: {
  /** The funnel tag the door carried, already clamped by `eventSource`. */
  source: string;
  words: SetupRequestFormWords;
  /** The systems "Which one?" offers: each switching guide's slug and name. */
  systems: readonly { slug: string; name: string }[];
  /** The answers a switching guide's door starts the form with. */
  preselect?: {
    currentSystem: SetupCurrentSystem;
    currentSystemGuide: string;
  } | null;
}) {
  const [state, formAction] = useActionState(submitSetupRequestAction, {});
  // What the reader typed wins once there is any; until then, the door's answers.
  const values: Partial<Record<SetupField, string>> = state.values ?? preselect ?? {};
  const [picked, setPicked] = useState<string | null>(null);
  const asksWhich = asksWhichSystem(picked ?? values.currentSystem);
  const errorFor = (field: SetupField): string | undefined => {
    const code: SetupFieldError | undefined = state.fieldErrors?.[field];
    if (!code) return undefined;
    if (code === "required") return words.errors.required;
    return field === "email" ? words.errors.email : words.errors.invalid;
  };
  // React resets an uncontrolled form once its action settles; keying on the
  // answer makes every field re-read the values the action handed back.
  const formKey = JSON.stringify(state);

  return (
    <form key={formKey} action={formAction} className="flex flex-col gap-5">
      {state.fieldErrors ? <FieldErrorFocus key={formKey} /> : null}
      <input type="hidden" name="source" value={source} />
      <div aria-hidden="true" className="absolute -start-[10000px] h-px w-px overflow-hidden">
        <label>
          {words.website}
          <input type="text" name={SETUP_HONEYPOT_FIELD} tabIndex={-1} autoComplete="off" />
        </label>
      </div>
      <FieldGrid columns={1} className="gap-y-5">
        <Field label={words.shopName} error={errorFor("shopName")}>
          <input
            name="shopName"
            type="text"
            required
            maxLength={SETUP_TEXT_MAX}
            autoComplete="organization"
            defaultValue={values.shopName}
            className={controlClass}
          />
        </Field>
        <Field label={words.region} error={errorFor("region")}>
          <input
            name="region"
            type="text"
            required
            maxLength={SETUP_TEXT_MAX}
            autoComplete="address-level2"
            defaultValue={values.region}
            className={controlClass}
          />
        </Field>
        <Field label={words.contactName} error={errorFor("contactName")}>
          <input
            name="contactName"
            type="text"
            required
            maxLength={SETUP_TEXT_MAX}
            autoComplete="name"
            defaultValue={values.contactName}
            className={controlClass}
          />
        </Field>
        <Field label={words.email} error={errorFor("email")}>
          <input
            name="email"
            type="email"
            required
            autoComplete="email"
            defaultValue={values.email}
            className={controlClass}
          />
        </Field>
        <Field label={words.phone} hint={words.optional} error={errorFor("phone")}>
          <input
            name="phone"
            type="tel"
            maxLength={SETUP_PHONE_MAX}
            autoComplete="tel"
            defaultValue={values.phone}
            className={controlClass}
          />
        </Field>
        <Field label={words.currentSystem} hint={words.optional} error={errorFor("currentSystem")}>
          <select
            name="currentSystem"
            defaultValue={values.currentSystem ?? ""}
            onChange={(event) => setPicked(event.target.value)}
            className={controlClass}
          >
            <option value="">{words.notSpecified}</option>
            {SETUP_CURRENT_SYSTEMS.map((system) => (
              <option key={system} value={system}>
                {words.current[system]}
              </option>
            ))}
          </select>
        </Field>
        {asksWhich ? (
          <Field label={words.whichSystem} group>
            <div className="grid grid-cols-2 gap-2">
              {[
                ...systems.map(({ slug, name }) => [slug, name] as const),
                ["", words.anotherSystem] as const,
              ].map(([slug, name]) => (
                <ChoicePill
                  key={slug}
                  type="radio"
                  size="md"
                  name="currentSystemGuide"
                  value={slug}
                  defaultChecked={slug !== "" && values.currentSystemGuide === slug}
                >
                  {name}
                </ChoicePill>
              ))}
            </div>
          </Field>
        ) : null}
      </FieldGrid>
      <div className="flex flex-col gap-3">
        <SubmitButton pendingLabel={words.sending} className={buttonClass({ className: "w-full" })}>
          {words.submit}
        </SubmitButton>
        <FormStatus>{state.formError === "rate_limited" ? words.rateLimited : null}</FormStatus>
      </div>
    </form>
  );
}
