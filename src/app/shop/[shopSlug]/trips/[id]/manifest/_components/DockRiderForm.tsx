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
import type { StaffTranslator } from "@/i18n/staff-messages";
import { useStaffTranslations } from "@/i18n/use-staff-translations";
import { keysOf } from "@/lib/platform/typed-record";
import type { DockRiderState } from "../dock-rider-actions";

const REFUSAL_KEYS = {
  trip_full: "desk.dockRider.refusals.tripFull",
  trip_unavailable: "desk.dockRider.refusals.tripUnavailable",
  participant_type_unavailable: "desk.dockRider.refusals.courseSession",
  departed: "desk.dockRider.refusals.departed",
  already_aboard: "desk.dockRider.refusals.alreadyAboard",
  invalid: "desk.dockRider.refusals.invalid",
} as const;

function refusalText(t: StaffTranslator, reason: string): string {
  const known = keysOf(REFUSAL_KEYS).find((candidate) => candidate === reason);
  return t(known ? REFUSAL_KEYS[known] : "desk.dockRider.refusals.other");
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
}: {
  action: (state: DockRiderState | undefined, formData: FormData) => Promise<DockRiderState>;
}) {
  const t = useStaffTranslations();
  const [state, formAction] = useActionState(action, undefined);
  const added = state?.status === "added" ? state : null;
  return (
    <CompactDisclosureRow
      id="dock-rider"
      label={t("desk.dockRider.door")}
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
        <Field label={t("desk.dockRider.name")}>
          <input
            name="fullName"
            required
            maxLength={120}
            autoComplete="off"
            className={controlClass}
          />
        </Field>
        <Field label={t("desk.dockRider.phone")} hint={t("desk.dockRider.optional")}>
          <input
            name="phone"
            type="tel"
            maxLength={40}
            autoComplete="off"
            className={controlClass}
          />
        </Field>
        <Field label={t("desk.dockRider.emergencyName")}>
          <input
            name="emergencyContactName"
            required
            maxLength={120}
            autoComplete="off"
            className={controlClass}
          />
        </Field>
        <Field label={t("desk.dockRider.emergencyPhone")}>
          <input
            name="emergencyContactPhone"
            type="tel"
            required
            maxLength={40}
            autoComplete="off"
            className={controlClass}
          />
        </Field>
        <Field
          label={t("desk.dockRider.dateOfBirth")}
          hint={t("desk.dockRider.optional")}
          className="sm:col-span-2"
        >
          <DateField name="dateOfBirth" />
        </Field>
        <ChoiceFieldset legend={t("desk.dockRider.aboardAs")} className="sm:col-span-2">
          <div className="flex flex-wrap gap-2">
            <ChoicePill type="radio" name="participantType" value="rider" defaultChecked>
              {t("desk.dockRider.ridesAlong")}
            </ChoicePill>
            <ChoicePill type="radio" name="participantType" value="snorkeler">
              {t("desk.dockRider.snorkels")}
            </ChoicePill>
          </div>
        </ChoiceFieldset>
        <FieldActions>
          <SubmitButton
            pendingLabel={t("words.busy.adding")}
            className={buttonClass({ variant: "secondary" })}
          >
            {t("desk.dockRider.submit")}
          </SubmitButton>
          {added ? (
            <FormStatus tone={added.owes.length === 0 ? "success" : "warning"}>
              {t(
                added.owes.includes("release")
                  ? "desk.dockRider.addedOwesRelease"
                  : "desk.dockRider.added",
                { name: added.name },
              )}
              {added.owes.includes("release") && added.waiverPath ? (
                <>
                  {" "}
                  {t("desk.dockRider.releaseHandOver")}{" "}
                  <a
                    href={added.waiverPath}
                    target="_blank"
                    rel="noreferrer"
                    className={proseLinkClass}
                  >
                    {t("desk.dockRider.openRelease")}
                  </a>
                </>
              ) : null}
              {added.owes.includes("payment") ? ` ${t("desk.dockRider.owesPayment")}` : null}
              {added.owes.includes("other") ? ` ${t("desk.dockRider.owesOther")}` : null}
            </FormStatus>
          ) : state?.status === "refused" ? (
            <FormStatus>{refusalText(t, state.reason)}</FormStatus>
          ) : null}
        </FieldActions>
      </FieldGrid>
    </CompactDisclosureRow>
  );
}
