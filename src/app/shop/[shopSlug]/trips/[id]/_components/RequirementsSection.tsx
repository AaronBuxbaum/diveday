import { RequirementFields } from "@/components/RequirementFields";
import { SubmitButton } from "@/components/SubmitButton";
import { buttonClass } from "@/components/ui/button";
import { INSET_NOTE_CLASS } from "@/components/ui/card";
import { ChoiceRow, FormStatus } from "@/components/ui/form";
import { staffTranslator } from "@/i18n/staff-messages";
import type { FormNotice } from "@/lib/platform/staff-notices";
import { cachedListFormat } from "@/lib/time/intl-cache";
import type { Requirement, SiteRequirement, Trip } from "./types";

/**
 * The four wordings of "the site also asks for this", spelled out rather than built with a template
 * literal so every key stays statically visible to the staff bundle's type checking.
 */
function siteNoteKey(kind: "trip" | "course", multipleSites: boolean) {
  if (kind === "course") {
    return multipleSites
      ? ("trips.requirements.sitesAlsoRequireCourse" as const)
      : ("trips.requirements.siteAlsoRequiresCourse" as const);
  }
  return multipleSites
    ? ("trips.requirements.sitesAlsoRequire" as const)
    : ("trips.requirements.siteAlsoRequires" as const);
}

export function RequirementsSection({
  action,
  status,
  trip,
  requirement,
  siteRequirement,
  siteNames,
  locale,
}: {
  action: (formData: FormData) => void;
  /** This form's own outcome, rendered beside its Save button. */
  status?: FormNotice;
  trip: Trip;
  requirement: Requirement;
  siteRequirement: SiteRequirement;
  /** Every distinct site this trip visits, in dive order — the same list the header shows. */
  siteNames: string[];
  locale: string;
}) {
  const t = staffTranslator(locale);
  // The site's extra rules read as one locale-appropriate list ("X, Y and Z"),
  // not an English-only comma join — each part is itself a translated phrase.
  const siteRequirementParts = [
    siteRequirement?.minimumCertificationLevel
      ? t("trips.requirements.certOrHigher", {
          level: t(
            `shared.readiness.certificationLevels.${siteRequirement.minimumCertificationLevel}`,
          ),
        })
      : null,
    ...(siteRequirement?.requiredSpecialties.map((specialty) =>
      t("trips.requirements.specialtyRequired", {
        specialty: t(`shared.readiness.specialties.${specialty}`),
      }),
    ) ?? []),
    siteRequirement?.requiresNitrox ? t("trips.requirements.nitroxCardRequired") : null,
  ].filter((part): part is string => Boolean(part));
  const siteRequirementList = cachedListFormat(locale, {
    style: "long",
    type: "conjunction",
  }).format(siteRequirementParts);
  const hasSiteRequirement = siteRequirementParts.length > 0;
  /** The itinerary's own gate, said out loud. */
  const multipleSites = siteNames.length > 1;
  const siteNoteSubject = multipleSites
    ? cachedListFormat(locale, { style: "long", type: "conjunction" }).format(siteNames)
    : (siteNames[0] ?? t("trips.requirements.thisSite"));
  const siteNote = (kind: "trip" | "course") => (
    <p className={`mt-4 ${INSET_NOTE_CLASS}`}>
      {t.rich(siteNoteKey(kind, multipleSites), {
        site: siteNoteSubject,
        list: siteRequirementList,
        strong: (chunks) => <strong className="font-medium text-foreground">{chunks}</strong>,
      })}
    </p>
  );
  return (
    /* The About row above is this section's heading, its summary and its
       disclosure control all at once, so what is left here is the part the row
       cannot carry: the site's own extra gate, the fail-closed warning, and the
       form (`TripAboutSection`). */
    <div className="flex flex-col gap-2 pt-1">
      {trip.course ? (
        <>
          <p className="text-sm text-muted">{t("trips.requirements.courseDescription")}</p>
          {hasSiteRequirement ? siteNote("course") : null}
        </>
      ) : (
        <>
          {requirement === null ? (
            <p className="text-sm font-medium text-warning-strong">
              {t("trips.requirements.notConfigured")}
            </p>
          ) : null}
          {hasSiteRequirement ? siteNote("trip") : null}
          {requirement?.minimumCertificationIsDefault ? (
            <p className="text-sm text-muted">{t("trips.requirements.levelIsDefault")}</p>
          ) : null}
          <form action={action}>
            <RequirementFields
              t={t}
              requirement={requirement}
              defaultLevel="open_water"
              labels={{
                minimumCertificationLabel: t("trips.requirements.minimumCertificationLabel"),
                noLevelRequired: t("trips.requirements.noCardRequired"),
                nitroxCheckbox: t("trips.requirements.nitrox"),
              }}
              legend={t("trips.requirements.requiredSpecialtiesLegend")}
              legendClassName="mt-5"
              leading={
                <>
                  <ChoiceRow
                    name="requiresWaiver"
                    type="checkbox"
                    defaultChecked={requirement?.requiresWaiver ?? true}
                    className="text-sm font-medium"
                  >
                    {t("trips.requirements.requireWaiver")}
                  </ChoiceRow>
                  <ChoiceRow
                    name="requiresPayment"
                    type="checkbox"
                    defaultChecked={requirement?.requiresPayment ?? false}
                    className="text-sm font-medium"
                  >
                    {t("trips.requirements.requirePayment")}
                  </ChoiceRow>
                </>
              }
            />
            {requirement?.minimumCertificationIsDefault ? (
              <ChoiceRow
                name="keepLevelAsChosen"
                type="checkbox"
                className="mt-3 text-sm font-medium"
              >
                {t("trips.requirements.keepLevel")}
              </ChoiceRow>
            ) : null}
            <div className="mt-5 flex flex-wrap items-center gap-3">
              <SubmitButton pendingLabel={t("words.busy.saving")} className={buttonClass()}>
                {t("trips.requirements.save")}
              </SubmitButton>
              <FormStatus tone={status?.tone}>{status?.text}</FormStatus>
            </div>
          </form>
        </>
      )}
    </div>
  );
}
