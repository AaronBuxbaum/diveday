"use client";

import { useActionState } from "react";
import { SubmitButton } from "@/components/SubmitButton";
import { buttonClass, proseLinkClass } from "@/components/ui/button";
import { CompactDisclosureRow } from "@/components/ui/disclosure";
import {
  ChoiceFieldset,
  ChoicePill,
  controlClass,
  DateField,
  Field,
  FieldActions,
  FieldGrid,
  FormStatus,
} from "@/components/ui/form";
import { fill } from "@/i18n/fill";
import { keysOf } from "@/lib/platform/typed-record";
import type { DockRiderState } from "../dock-rider-actions";

export type DockRiderCopy = {
  // copy-type-ok: there when the rule was set
  door: string;
  // copy-type-ok: there when the rule was set
  name: string;
  // copy-type-ok: there when the rule was set
  phone: string;
  // copy-type-ok: there when the rule was set
  optional: string;
  // copy-type-ok: there when the rule was set
  emergencyName: string;
  // copy-type-ok: there when the rule was set
  emergencyPhone: string;
  // copy-type-ok: there when the rule was set
  dateOfBirth: string;
  // copy-type-ok: there when the rule was set
  aboardAs: string;
  // copy-type-ok: there when the rule was set
  ridesAlong: string;
  // copy-type-ok: there when the rule was set
  snorkels: string;
  // copy-type-ok: there when the rule was set
  submit: string;
  // copy-type-ok: there when the rule was set
  pending: string;
  /** Templates: `{name}` is filled here with whoever was just added. */
  // copy-type-ok: there when the rule was set
  added: string;
  // copy-type-ok: there when the rule was set
  addedOwesRelease: string;
  /** The hand-over when no email took the release: sign on paper, or here. */
  // copy-type-ok: there when the rule was set
  releaseHandOver: string;
  // copy-type-ok: there when the rule was set
  openRelease: string;
  // copy-type-ok: there when the rule was set
  owesPayment: string;
  // copy-type-ok: there when the rule was set
  owesOther: string;
  refusals: {
    // copy-type-ok: there when the rule was set
    trip_full: string;
    // copy-type-ok: there when the rule was set
    trip_unavailable: string;
    // copy-type-ok: there when the rule was set
    participant_type_unavailable: string;
    // copy-type-ok: there when the rule was set
    departed: string;
    // copy-type-ok: there when the rule was set
    already_aboard: string;
    // copy-type-ok: there when the rule was set
    invalid: string;
    // copy-type-ok: there when the rule was set
    other: string;
  };
};

function refusalText(copy: DockRiderCopy, reason: string): string {
  const known = keysOf(copy.refusals).find((candidate) => candidate === reason);
  return known ? copy.refusals[known] : copy.refusals.other;
}

/**
 * **Add somebody who turned up at the boat** (batch 4, D6). A quiet disclosure
 * under the crew list: it is the rare case at the rail, and the roll call
 * above it stays the page's subject. Riding along or snorkeling only — a diver
 * who walks on goes through the desk, where the certification checks are.
 *
 * A seat is not boarding: the notice says what they still owe before the rail
 * takes them (the release, payment), and where the release can be signed
 * right here, on the crew's own phone.
 */
export function DockRiderForm({
  action,
  copy,
}: {
  action: (state: DockRiderState | undefined, formData: FormData) => Promise<DockRiderState>;
  copy: DockRiderCopy;
}) {
  const [state, formAction] = useActionState(action, undefined);
  const added = state?.status === "added" ? state : null;
  return (
    <CompactDisclosureRow
      id="dock-rider"
      label={copy.door}
      holdOpen={state ? true : undefined}
      className="scroll-mt-24"
    >
      {/* Keyed on the last success so the fields empty after an add and stay
          filled after a refusal, for the crew to correct. */}
      <FieldGrid
        as="form"
        action={formAction}
        columns={2}
        key={added ? added.bookingId : "form"}
        data-testid="dock-rider-form"
      >
        <Field label={copy.name}>
          <input
            name="fullName"
            required
            maxLength={120}
            autoComplete="off"
            className={controlClass}
          />
        </Field>
        <Field label={copy.phone} hint={copy.optional}>
          <input
            name="phone"
            type="tel"
            maxLength={40}
            autoComplete="off"
            className={controlClass}
          />
        </Field>
        <Field label={copy.emergencyName}>
          <input
            name="emergencyContactName"
            required
            maxLength={120}
            autoComplete="off"
            className={controlClass}
          />
        </Field>
        <Field label={copy.emergencyPhone}>
          <input
            name="emergencyContactPhone"
            type="tel"
            required
            maxLength={40}
            autoComplete="off"
            className={controlClass}
          />
        </Field>
        <Field label={copy.dateOfBirth} hint={copy.optional} className="sm:col-span-2">
          <DateField name="dateOfBirth" />
        </Field>
        <ChoiceFieldset legend={copy.aboardAs} className="sm:col-span-2">
          <div className="flex flex-wrap gap-2">
            <ChoicePill type="radio" name="participantType" value="rider" defaultChecked>
              {copy.ridesAlong}
            </ChoicePill>
            <ChoicePill type="radio" name="participantType" value="snorkeler">
              {copy.snorkels}
            </ChoicePill>
          </div>
        </ChoiceFieldset>
        <FieldActions>
          <SubmitButton
            pendingLabel={copy.pending}
            className={buttonClass({ variant: "secondary" })}
          >
            {copy.submit}
          </SubmitButton>
          {added ? (
            <FormStatus tone={added.owes.length === 0 ? "success" : "warning"}>
              {fill(added.owes.includes("release") ? copy.addedOwesRelease : copy.added, {
                name: added.name,
              })}
              {added.owes.includes("release") && added.waiverPath ? (
                <>
                  {" "}
                  {copy.releaseHandOver}{" "}
                  <a
                    href={added.waiverPath}
                    target="_blank"
                    rel="noreferrer"
                    className={proseLinkClass}
                  >
                    {copy.openRelease}
                  </a>
                </>
              ) : null}
              {added.owes.includes("payment") ? ` ${copy.owesPayment}` : null}
              {added.owes.includes("other") ? ` ${copy.owesOther}` : null}
            </FormStatus>
          ) : state?.status === "refused" ? (
            <FormStatus>{refusalText(copy, state.reason)}</FormStatus>
          ) : null}
        </FieldActions>
      </FieldGrid>
    </CompactDisclosureRow>
  );
}
