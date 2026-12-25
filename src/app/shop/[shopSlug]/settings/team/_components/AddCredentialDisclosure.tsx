import { AutoOpenDetails } from "@/components/AutoOpenDetails";
import { SubmitButton } from "@/components/SubmitButton";
import { buttonClass } from "@/components/ui/button";
import { controlClass, DateField, Field, FieldActions, FieldGrid } from "@/components/ui/form";
import { Select } from "@/components/ui/Select";
import type { StaffMember } from "@/features/accounts/staff-accounts";
import type { StaffTranslator } from "@/i18n/staff-messages";
import { saveStaffCredentialAction } from "../actions";
import { CREDENTIAL_KIND_KEYS } from "../credential-kinds";

export function AddCredentialDisclosure({
  staff,
  credentialFor,
  t,
}: {
  staff: readonly StaffMember[];
  credentialFor: string | undefined;
  t: StaffTranslator;
}) {
  const credentialPerson =
    staff.find((member) => member.personId === credentialFor)?.personId ?? "";
  return (
    <div className="mt-4">
      <AutoOpenDetails
        id="add-credential"
        openOnHash="add-credential"
        open={Boolean(credentialPerson)}
        className="scroll-mt-8"
      >
        <summary
          className={buttonClass({
            variant: "link",
            flush: true,
            className: "list-none select-none [&::-webkit-details-marker]:hidden",
          })}
        >
          {t("staffing.credentials.add")}
        </summary>
        <div className="pt-1 pb-6">
          <FieldGrid as="form" action={saveStaffCredentialAction} columns={2}>
            <Field label={t("staffing.credentials.person")}>
              <Select
                key={credentialPerson}
                name="personId"
                required
                defaultValue={credentialPerson}
                className={controlClass}
              >
                <option value="">{t("staffing.credentials.choosePerson")}</option>
                {staff.map((member) => (
                  <option key={member.personId} value={member.personId}>
                    {member.fullName}
                  </option>
                ))}
              </Select>
            </Field>
            <Field label={t("staffing.credentials.kind")}>
              <Select name="kind" required className={controlClass}>
                {Object.entries(CREDENTIAL_KIND_KEYS).map(([kind, key]) => (
                  <option key={kind} value={kind}>
                    {t(key)}
                  </option>
                ))}
              </Select>
            </Field>
            <Field label={t("staffing.credentials.name")}>
              <input name="name" required maxLength={160} className={controlClass} />
            </Field>
            <Field label={t("staffing.credentials.issuer")} hint={t("staffing.optionalHint")}>
              <input name="issuingBody" maxLength={160} className={controlClass} />
            </Field>
            <Field label={t("staffing.credentials.identifier")} hint={t("staffing.optionalHint")}>
              <input name="identifier" maxLength={120} className={controlClass} />
            </Field>
            <Field label={t("staffing.credentials.issuedAt")} hint={t("staffing.optionalHint")}>
              <DateField name="issuedAt" />
            </Field>
            <Field label={t("staffing.credentials.renewsAt")} hint={t("staffing.optionalHint")}>
              <DateField name="renewsAt" />
            </Field>
            <FieldActions>
              <SubmitButton pendingLabel={t("words.busy.saving")} className={buttonClass()}>
                {t("staffing.credentials.add")}
              </SubmitButton>
            </FieldActions>
          </FieldGrid>
        </div>
      </AutoOpenDetails>
    </div>
  );
}
