import type { ReactNode } from "react";
import { RequirementFields } from "@/components/RequirementFields";
import { DisclosureRowList } from "@/components/ui/disclosure";
import { controlClass, Field, FieldGrid, textareaClassFor } from "@/components/ui/form";
import { Select } from "@/components/ui/Select";
import type { DiveSiteFitTone, DiveSpecialty } from "@/db/schema";
import { MAX_PLANNING_NOTE_LENGTH, planningNoteIsFresh } from "@/features/sites/dive-site-memory";
import type { TideStationEcho } from "@/features/sites/tide-stations";
import type { StaffTranslator } from "@/i18n/staff-messages";
import type { CertificationLevel } from "@/lib/boarding/readiness";
import type { DepthUnit } from "@/lib/sites/depth-units";
import type { DiveSiteDifficulty } from "@/lib/sites/dive-site-difficulty";
import type { DiveSiteLandmark } from "@/lib/sites/dive-site-landmarks";
import { DEFAULT_ROUTE_ZOOM, type RoutePoint } from "@/lib/sites/dive-site-route";
import type { TidePreference } from "@/lib/sites/tides";
import { formatDateWithYear } from "@/lib/time/format";
import { ClosedEditorSection, OpenEditorSection } from "./EditorSections";
import { type FieldGuideCatalogEntry, FieldGuideEditor } from "./FieldGuideEditor";
import { LandmarkEditor } from "./LandmarkEditor";
import { RouteEditor } from "./RouteEditor";
import { SiteDiveFields } from "./SiteDiveFields";
import { SiteForecastFields } from "./SiteForecastFields";
import { SitePhotoFields } from "./SitePhotoFields";
import {
  SITE_FORM_OPEN_SECTIONS,
  SITE_FORM_SECTION_IDS,
  SITE_FORM_SPANISH_ID,
  type SiteFormSection,
  siteFormSectionLabels,
  siteFormSectionOrder,
} from "./site-form-sections";

/** The subset of a stored dive site the form needs to prefill. */
export type SiteFieldValues = {
  name: string;
  forecastLatitude: number | null;
  forecastLongitude: number | null;
  tideStationId: string | null;
  /** Whether the shop has already said it meant that station. */
  tideStationConfirmed: boolean;
  tidePreference: TidePreference;
  locationName: string | null;
  description: string | null;
  satelliteImageUrl: string | null;
  routeImageUrl: string | null;
  routePoints: RoutePoint[];
  routeLabel: string | null;
  routeNote: string | null;
  routeZoom: number;
  imageUrls: string[];
  marineLife: string | null;
  marineLifeDescription: string | null;
  difficultyLevel: DiveSiteDifficulty | null;
  snorkelSuitable: boolean | null;
  depthRange: string | null;
  depthMinMeters: number | null;
  maxDepthMeters: number | null;
  expectedBottomTimeMinutes: number | null;
  currentNote: string | null;
  divePlan: string | null;
  conservationNote: string | null;
  fitTone: DiveSiteFitTone | null;
  fitNote: string | null;
  fieldGuideTipsHeading: string | null;
  landmarks: DiveSiteLandmark[];
  /** The catalog slugs this site's field guide shows, in order. */
  creatures: string[];
  minimumCertificationLevel: CertificationLevel | null;
  requiredSpecialties: DiveSpecialty[];
  requiresNitrox: boolean;
  /** The shop's own staff-only note about running this site. */
  planningNote: string | null;
  /** When it was written, so the editor can say whether it is still on the site list. */
  planningNoteAt: Date | null;
};

/** Which sections say something the fields cannot say for themselves. */
type SectionParts = {
  body: ReactNode;
  description?: ReactNode;
  /** A run of controls that genuinely is one group announces itself as one. */
  grouped?: boolean;
};

/**
 * The dive-site briefing, shared between the blank `new/` form and the
 * prefilled `[id]/` edit form — the only difference between the two pages was
 * every field repeated with (or without) a `defaultValue`. Rendered on the
 * server and handed to `SiteFormShell` as children,
 * so a refused submit re-renders nothing here and every value the staffer typed
 * survives.
 *
 * **Three sections open, the rest closed behind their names** (after ADR
 * 20260827-the-shops-shelves' long-form editor pattern). The sections a briefing is edited for
 * stand open on hairlines; the
 * others are one list of disclosures under them, each closed and named, so the
 * page is the length of what a staffer came to change. A closed section's
 * controls stay in the form and post with Save. The sentence beside Save names
 * a section out of `site-form-sections.ts`, and the `Record<SiteFormSection, …>`
 * below is what makes a section with no fields under it a compile error.
 *
 * Nothing here is DiveDay's words about the site itself: every sentence a diver
 * reads off a briefing comes off the row a shop wrote (ADR
 * 20260813-dive-site-briefings-are-the-shops-own-words). The section names are
 * chrome on the shop's own editor, never copy that reaches a diver.
 */
export function SiteFields({
  t,
  depthUnit,
  values,
  tideStation,
  certificationDescription,
  requiredSpecialtiesLabel,
  marineLifeCatalog,
  siteId,
  locale,
  timezone,
  briefAssist,
  spanish,
  fieldGuideOn = true,
}: {
  t: StaffTranslator;
  /** How this shop reads depth; the stored figure is always metres. */
  depthUnit: DepthUnit;
  /** Omitted for a blank briefing; a site row prefills every field. */
  values?: SiteFieldValues;
  /** What NOAA calls the station this site already carries, looked up in the page's render. */
  tideStation?: TideStationEcho | null;
  /** The certification section's page-specific lead-in sentence. */
  certificationDescription: string;
  /** Edit-only heading above the specialty checkboxes; the new form has none. */
  requiredSpecialtiesLabel?: string;
  /** DiveDay's species catalog, as the field-guide picker's autocomplete source. */
  marineLifeCatalog: FieldGuideCatalogEntry[];
  /** The site being edited, so a species request carries what they were writing. */
  siteId?: string | null;
  /** The reader's negotiated locale, for the planning note's own date. */
  locale: string;
  /** The shop's zone, so that date reads as the day the shop lived. */
  timezone: string;
  /** Claude's "Draft from these fields" (site-brief), inside this form; absent while dark. */
  briefAssist?: ReactNode;
  /** The briefing's Spanish boxes (edit only), closed behind a disclosure of their own. */
  spanish?: ReactNode;
  /** The shop's field-guide switch (the Features page); off, its section is not drawn. */
  fieldGuideOn?: boolean;
  /**
   * Set, as the sentence saying why, when the reader may not change the level, specialties, nitrox
   * or max depth: those controls show the stored values read-only and post them back unchanged.
   */
}) {
  const sections: Record<SiteFormSection, SectionParts> = {
    about: {
      body: <SiteAboutFields t={t} values={values} briefAssist={briefAssist} />,
    },

    forecast: {
      grouped: true,
      description: t("diveSites.form.forecastDescription"),
      body: (
        <SiteForecastFields t={t} depthUnit={depthUnit} values={values} tideStation={tideStation} />
      ),
    },

    // Directly under the coordinates it depends on: the route is drawn as percentages of the frame
    // those two fields centre, and the editor watches them as they are typed.
    route: {
      grouped: true,
      description: t("diveSites.form.route.description"),
      body: (
        <RouteEditor
          initialPoints={values?.routePoints ?? []}
          initialLabel={values?.routeLabel ?? ""}
          initialNote={values?.routeNote ?? ""}
          initialZoom={values?.routeZoom ?? DEFAULT_ROUTE_ZOOM}
          latitude={values?.forecastLatitude ?? null}
          longitude={values?.forecastLongitude ?? null}
        />
      ),
    },

    // Photos arrive as files, never as pasted links.
    photos: {
      grouped: true,
      description: t("diveSites.form.photosDescription"),
      body: <SitePhotoFields t={t} values={values} />,
    },

    underwater: {
      body: <SiteUnderwaterFields t={t} values={values} />,
    },

    dive: {
      body: <SiteDiveFields {...{ t, depthUnit, values }} />,
    },

    // **What the shop wants to remember about running this site**, the one box on this form no
    // diver ever reads.
    planning: {
      body: <SitePlanningFields t={t} values={values} locale={locale} timezone={timezone} />,
    },

    // Who this site suits, in the shop's own words.
    fit: {
      grouped: true,
      description: t("diveSites.form.fitDescription"),
      body: <SiteFitFields t={t} values={values} />,
    },

    landmarks: {
      grouped: true,
      description: t("diveSites.form.landmarks.description"),
      body: <LandmarkEditor initialLandmarks={values?.landmarks ?? []} />,
    },

    fieldGuide: {
      grouped: true,
      description: t("diveSites.form.fieldGuide.description"),
      body: (
        <>
          <FieldGuideEditor
            initialSlugs={values?.creatures ?? []}
            catalog={marineLifeCatalog}
            siteId={siteId}
          />
          <SiteTipsHeadingField t={t} values={values} />
        </>
      ),
    },

    certification: {
      grouped: true,
      description: certificationDescription,
      body: (
        <RequirementFields
          t={t}
          requirement={values}
          defaultLevel=""
          labels={{
            minimumCertificationLabel: t("diveSites.form.minimumCertificationLabel"),
            noLevelRequired: t("diveSites.form.noLevelRequired"),
            nitroxCheckbox: t("diveSites.form.nitroxCheckbox"),
          }}
          legend={requiredSpecialtiesLabel}
        />
      ),
    },
  };

  return (
    <SiteFormSections
      {...{ t, sections, fieldGuideOn, spanish }}
      prefilled={values !== undefined}
    />
  );
}

function SiteAboutFields({
  t,
  values,
  briefAssist,
}: {
  t: StaffTranslator;
  values: SiteFieldValues | undefined;
  briefAssist: ReactNode;
}) {
  return (
    <FieldGrid columns={1} className="gap-y-5">
      <Field label={t("diveSites.form.nameLabel")}>
        <input
          name="name"
          required
          maxLength={120}
          defaultValue={values?.name}
          placeholder={values ? undefined : t("diveSites.form.namePlaceholder")}
          className={controlClass}
        />
      </Field>
      <Field label={t("diveSites.form.locationLabel")} hint={t("diveSites.form.optionalHint")}>
        <input
          name="locationName"
          maxLength={160}
          defaultValue={values?.locationName ?? ""}
          placeholder={values ? undefined : t("diveSites.form.locationPlaceholder")}
          className={controlClass}
        />
      </Field>
      <Field
        label={t("diveSites.form.descriptionLabel")}
        below={briefAssist ? <div className="mt-2">{briefAssist}</div> : null}
        hint={t("diveSites.form.optionalHint")}
      >
        <textarea
          name="description"
          rows={3}
          maxLength={1200}
          defaultValue={values?.description ?? ""}
          className={textareaClassFor(3)}
        />
      </Field>
    </FieldGrid>
  );
}

function SiteUnderwaterFields({
  t,
  values,
}: {
  t: StaffTranslator;
  values: SiteFieldValues | undefined;
}) {
  return (
    <FieldGrid columns={1} className="gap-y-5">
      <Field label={t("diveSites.form.marineLifeLabel")} hint={t("diveSites.form.optionalHint")}>
        <input
          name="marineLife"
          maxLength={400}
          defaultValue={values?.marineLife ?? ""}
          placeholder={values ? undefined : t("diveSites.form.marineLifePlaceholder")}
          className={controlClass}
        />
      </Field>
      <Field label={t("diveSites.form.briefingLabel")} hint={t("diveSites.form.optionalHint")}>
        <textarea
          name="marineLifeDescription"
          rows={3}
          maxLength={1200}
          defaultValue={values?.marineLifeDescription ?? ""}
          className={textareaClassFor(3)}
        />
      </Field>
    </FieldGrid>
  );
}

function SitePlanningFields({
  t,
  values,
  locale,
  timezone,
}: {
  t: StaffTranslator;
  values: SiteFieldValues | undefined;
  locale: string;
  timezone: string;
}) {
  return (
    <FieldGrid columns={1} className="gap-y-5">
      <Field
        label={t("diveSites.form.planningNoteLabel")}
        description={t("diveSites.form.planningNoteDescription")}
        // The one thing the box cannot say for itself: when the note was written, and whether
        // it has dropped off the site list.
        hint={
          values?.planningNote && values.planningNoteAt
            ? t(
                planningNoteIsFresh(values.planningNoteAt)
                  ? "diveSites.planningNote.noted"
                  : "diveSites.planningNote.expired",
                { date: formatDateWithYear(values.planningNoteAt, locale, timezone) },
              )
            : undefined
        }
      >
        <textarea
          name="planningNote"
          rows={3}
          maxLength={MAX_PLANNING_NOTE_LENGTH}
          defaultValue={values?.planningNote ?? ""}
          placeholder={t("diveSites.form.planningNotePlaceholder")}
          className={textareaClassFor(3)}
        />
      </Field>
    </FieldGrid>
  );
}

function SiteFitFields({ t, values }: { t: StaffTranslator; values: SiteFieldValues | undefined }) {
  return (
    <FieldGrid columns={1} className="gap-y-5">
      <Field label={t("diveSites.form.fitToneLabel")}>
        <Select name="fitTone" defaultValue={values?.fitTone ?? ""} className={controlClass}>
          <option value="">{t("diveSites.form.fitToneDerive")}</option>
          <option value="welcoming">{t("diveSites.form.fitToneWelcoming")}</option>
          <option value="demanding">{t("diveSites.form.fitToneDemanding")}</option>
          <option value="unknown">{t("diveSites.form.fitToneAskCrew")}</option>
        </Select>
      </Field>
      <Field label={t("diveSites.form.fitNoteLabel")} hint={t("diveSites.form.optionalHint")}>
        <textarea
          name="fitNote"
          rows={2}
          maxLength={400}
          defaultValue={values?.fitNote ?? ""}
          placeholder={t("diveSites.form.fitNotePlaceholder")}
          className={textareaClassFor(2)}
        />
      </Field>
    </FieldGrid>
  );
}

function SiteTipsHeadingField({
  t,
  values,
}: {
  t: StaffTranslator;
  values: SiteFieldValues | undefined;
}) {
  return (
    <FieldGrid columns={1}>
      <Field
        label={t("diveSites.form.tipsHeadingLabel")}
        hint={t("diveSites.form.optionalHint")}
        description={t("diveSites.form.tipsHeadingHint")}
      >
        <input
          name="fieldGuideTipsHeading"
          maxLength={80}
          defaultValue={values?.fieldGuideTipsHeading ?? ""}
          placeholder={t("diveSites.form.tipsHeadingPlaceholder")}
          className={controlClass}
        />
      </Field>
    </FieldGrid>
  );
}

function SiteFormSections({
  t,
  sections,
  fieldGuideOn,
  spanish,
  prefilled,
}: {
  t: StaffTranslator;
  sections: Record<SiteFormSection, SectionParts>;
  fieldGuideOn: boolean;
  spanish: ReactNode;
  prefilled: boolean;
}) {
  const labels = siteFormSectionLabels(t);
  const order = siteFormSectionOrder(fieldGuideOn);
  const open = order.filter((section) => SITE_FORM_OPEN_SECTIONS.has(section));
  const closed = order.filter((section) => !SITE_FORM_OPEN_SECTIONS.has(section));
  return (
    <>
      {open.map((section, index) => {
        const parts = sections[section];
        return (
          <OpenEditorSection
            key={section}
            id={SITE_FORM_SECTION_IDS[section]}
            label={labels[section]}
            description={parts.description}
            grouped={parts.grouped}
            first={index === 0}
            unsavedTag={t("shared.formDraft.unsavedSection")}
          >
            {parts.body}
          </OpenEditorSection>
        );
      })}
      <DisclosureRowList className={prefilled ? "" : undefined}>
        {closed.map((section) => {
          const parts = sections[section];
          return (
            <ClosedEditorSection
              key={section}
              id={SITE_FORM_SECTION_IDS[section]}
              label={labels[section]}
              description={parts.description}
              grouped={parts.grouped}
            >
              {parts.body}
            </ClosedEditorSection>
          );
        })}
        {spanish ? (
          <ClosedEditorSection
            id={SITE_FORM_SPANISH_ID}
            label={t("diveSites.form.sections.spanish")}
          >
            {spanish}
          </ClosedEditorSection>
        ) : null}
      </DisclosureRowList>
    </>
  );
}
