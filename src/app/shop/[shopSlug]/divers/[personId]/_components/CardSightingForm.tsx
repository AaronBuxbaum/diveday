import { KeepAnswers } from "@/components/KeepAnswers";
import { SubmitButton } from "@/components/SubmitButton";
import { buttonClass } from "@/components/ui/button";
import { sectionCardClass } from "@/components/ui/card";
import { FieldErrorFocus } from "@/components/ui/FieldErrorFocus";
import { controlClass, Field, FieldGrid } from "@/components/ui/form";
import { Select } from "@/components/ui/Select";
import { AGENCY_KEYS } from "@/i18n/agency-labels";
import type { StaffTranslator } from "@/i18n/staff-messages";
import type { CertificationLevel } from "@/lib/boarding/readiness";
import { CERTIFICATION_LEVELS } from "@/lib/certifications/certification-levels";

/** **The card in the staffer's hand, for a row that is so far only a diver's word.** */
export function CardSightingForm({
  t,
  action,
  certificationId,
  cardType,
  claimedLevel,
  numberError,
}: {
  t: StaffTranslator;
  action: (formData: FormData) => void;
  certificationId: string;
  /** `nitrox` routes the shared specialty action to the nitrox cards (`cards`, kind = nitrox). */
  cardType?: "nitrox";
  /** The rung the diver claimed, prefilling the level select. */
  claimedLevel?: CertificationLevel;
  /**
   * Why the number they typed was refused, in the shop's language — the `card-number-implausible`
   * refusal, routed here rather than to the section's action row because it is about one box.
   */
  numberError: string | undefined;
}) {
  return (
    <details className="min-w-0" open={Boolean(numberError)}>
      <summary
        className={buttonClass({
          variant: "secondary",
          size: "sm",
          className: "cursor-pointer list-none",
        })}
      >
        {t("divers.certifications.sightCard")}
      </summary>
      <FieldGrid
        as="form"
        action={action}
        columns={1}
        className={sectionCardClass({ className: "mt-2 gap-y-3 sm:w-72" })}
      >
        <KeepAnswers />
        <input type="hidden" name="certificationId" value={certificationId} />
        {cardType ? <input type="hidden" name="cardType" value={cardType} /> : null}
        <Field
          label={t("divers.certifications.agency")}
          /* A nitrox card needs its own sentence, not a shorter version of this one. */
          description={t(
            cardType === "nitrox"
              ? "divers.certifications.sightNitroxCardHint"
              : "divers.certifications.sightCardHint",
          )}
        >
          <Select name="sightedAgency" className={controlClass}>
            {Object.entries(AGENCY_KEYS).map(([value, key]) => (
              <option key={value} value={value}>
                {t(key)}
              </option>
            ))}
          </Select>
        </Field>
        {claimedLevel ? (
          <Field
            label={t("divers.certifications.sightCardLevel")}
            description={t("divers.certifications.sightCardLevelHint")}
          >
            <Select name="sightedLevel" defaultValue={claimedLevel} className={controlClass}>
              {CERTIFICATION_LEVELS.map((value) => (
                <option key={value} value={value}>
                  {t(`shared.readiness.certificationLevels.${value}`)}
                </option>
              ))}
            </Select>
          </Field>
        ) : null}
        <Field
          label={t("divers.certifications.cardNumber")}
          // Visible, not only the input's `title`.
          description={t("divers.certifications.cardNumberShapeHint")}
          error={numberError}
        >
          <input
            name="sightedIdentifier"
            required
            title={t("divers.certifications.cardNumberShapeHint")}
            className={controlClass}
          />
        </Field>
        <SubmitButton
          pendingLabel={t("divers.certifications.markingCertified")}
          className={buttonClass({ variant: "secondary", size: "sm" })}
        >
          {t("divers.certifications.markCertified")}
        </SubmitButton>
        {numberError ? <FieldErrorFocus key={numberError} /> : null}
      </FieldGrid>
    </details>
  );
}
