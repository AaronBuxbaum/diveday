import { AutoOpenDetails } from "@/components/AutoOpenDetails";
import { KeepTypedOnRefusal } from "@/components/KeepTypedOnRefusal";
import { SubmitButton } from "@/components/SubmitButton";
import { buttonClass } from "@/components/ui/button";
import { controlClass, Field, FieldActions, FieldGrid } from "@/components/ui/form";
import { Select } from "@/components/ui/Select";
import { AGENCY_KEYS } from "@/i18n/agency-labels";
import type { StaffTranslator } from "@/i18n/staff-messages";
import {
  CERTIFICATION_LEVELS,
  type CertificationLevel,
} from "@/lib/certifications/certification-levels";
import { recordCounterRentalCardAction } from "../actions";

/**
 * **What the counter knows about this person's cards**, and the way to tell it more: the highest
 * verified level, the drysuit card, cards on file that do not count yet, and whether they are a
 * minor on the first day.
 */
export function RentalCardSeen({
  t,
  personId,
  from,
  until,
  summary,
  minor,
  drysuitOnOffer,
  refused,
  keptScope,
}: {
  t: StaffTranslator;
  personId: string;
  from: string;
  until: string;
  summary: { verifiedLevel: CertificationLevel | null; drysuit: boolean; unverified: number };
  minor: boolean;
  /** A drysuit is free for these days, so a missing drysuit card is worth offering to record. */
  drysuitOnOffer: boolean;
  refused: boolean;
  keptScope: string;
}) {
  const facts = [
    summary.verifiedLevel
      ? t("counterRentals.new.cards.verified", {
          level: t(`shared.readiness.certificationLevels.${summary.verifiedLevel}`),
        })
      : t("counterRentals.new.cards.none"),
    summary.drysuit ? t("counterRentals.new.cards.drysuit") : null,
    summary.unverified > 0
      ? t("counterRentals.new.cards.unverified", { count: summary.unverified })
      : null,
    minor ? t("counterRentals.new.cards.minor") : null,
  ].filter((fact): fact is string => fact !== null);
  const offer = !summary.verifiedLevel || (drysuitOnOffer && !summary.drysuit);

  return (
    <div className="mt-3 flex flex-col gap-3">
      <p className={`text-sm ${summary.verifiedLevel ? "text-muted" : "text-warning-strong"}`}>
        {facts.join(" · ")}
      </p>
      {offer ? (
        <AutoOpenDetails id="card-seen" openOnHash="card-seen" open={refused} className="group">
          <summary
            className={buttonClass({
              variant: "link",
              size: "sm",
              flush: true,
              className: "w-fit cursor-pointer list-none [&::-webkit-details-marker]:hidden",
            })}
          >
            {t("counterRentals.new.cards.seen")}
          </summary>
          <FieldGrid as="form" action={recordCounterRentalCardAction} columns={2} className="mt-3">
            <KeepTypedOnRefusal form="rental-card-seen" scope={keptScope} restore={refused} />
            <input type="hidden" name="personId" value={personId} />
            <input type="hidden" name="from" value={from} />
            <input type="hidden" name="until" value={until} />
            <Field label={t("divers.certifications.cardLabel")}>
              <Select
                name="certification"
                className={controlClass}
                defaultValue={summary.verifiedLevel ? "specialty:drysuit" : "level:open_water"}
              >
                {CERTIFICATION_LEVELS.map((value) => (
                  <option key={value} value={`level:${value}`}>
                    {t(`shared.readiness.certificationLevels.${value}`)}
                  </option>
                ))}
                <option value="specialty:drysuit">
                  {t("shared.readiness.specialties.drysuit")}
                </option>
              </Select>
            </Field>
            <Field label={t("divers.certifications.agency")}>
              <Select name="agency" className={controlClass}>
                {Object.entries(AGENCY_KEYS).map(([value, key]) => (
                  <option key={value} value={value}>
                    {t(key)}
                  </option>
                ))}
              </Select>
            </Field>
            <Field label={t("divers.certifications.cardNumber")}>
              <input name="identifier" required maxLength={120} className={controlClass} />
            </Field>
            <FieldActions>
              <SubmitButton
                pendingLabel={t("words.busy.recording")}
                className={buttonClass({ variant: "secondary" })}
              >
                {t("counterRentals.new.cards.record")}
              </SubmitButton>
            </FieldActions>
          </FieldGrid>
        </AutoOpenDetails>
      ) : null}
    </div>
  );
}
