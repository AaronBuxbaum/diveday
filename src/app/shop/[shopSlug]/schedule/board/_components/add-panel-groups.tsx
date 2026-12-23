"use client";

import { RepeatFields } from "@/app/shop/[shopSlug]/_components/RepeatFields";
import { DiveDayIcon } from "@/components/DiveDayIcon";
import { SubmitButton } from "@/components/SubmitButton";
import { buttonClass } from "@/components/ui/button";
import { INSET_NOTE_BOX } from "@/components/ui/card";
import { DisclosureCaret } from "@/components/ui/DisclosureCaret";
import {
  ChoiceRow,
  controlClass,
  Field,
  FieldGrid,
  legendClass,
  textareaClassFor,
} from "@/components/ui/form";
import type { StaffTranslator } from "@/i18n/staff-messages";
import { useStaffTranslations } from "@/i18n/use-staff-translations";
import {
  MAX_DECISION_HOURS,
  MAX_MINIMUM_BOOKINGS,
  MIN_DECISION_HOURS,
  MINIMUM_SEATS_DECISION_HOURS_DEFAULT,
} from "@/lib/trips/minimum-seats";

import type {
  BuilderCourseOption,
  BuilderInitialCourse,
  BuilderMoreOptions,
  BuilderOptions,
  BuilderPattern,
  BuilderPriceInput,
  BuilderRequestPlan,
  DiveMode,
} from "./builder-types";

/**
 * The frame of each group the add panel's "More options" opens: Pay at booking, the Dive plan and
 * Repeat.
 */
export const GROUP_FRAME = "rounded-lg border border-border bg-surface p-5";

/** Pay at booking: deposit, cancellation window and the minimum head count, hidden and disabled until "More options". */
export function PayAtBookingGroup({
  price,
  expanded,
}: {
  price: BuilderPriceInput;
  expanded: boolean;
}) {
  const t = useStaffTranslations();
  return (
    <>
      {/* `<fieldset disabled>` reaches every control inside it, so this whole
        block leaves the submission in one attribute while it is hidden.
        Its number boxes are capped at every width, a `max-w-*` beside
        `controlClass`'s `w-full` (two `w-*` would race by stylesheet
        order): `sm:w-*` alone let each box on a phone fill whatever its
        suffix left, four widths in one stack (K-332). */}
      <fieldset hidden={!expanded} disabled={!expanded} className={GROUP_FRAME}>
        <legend className={`${legendClass} text-sm font-medium`}>
          {t("schedule.builder.payAtBookingLegend")}
        </legend>
        <p className="text-sm text-muted">{t("schedule.builder.payAtBookingDescription")}</p>
        <FieldGrid columns={4} className="mt-4">
          <Field
            label={t("schedule.builder.depositLabel")}
            hint={t("schedule.builder.optional")}
            description={t("schedule.builder.depositDescription")}
          >
            <input
              defaultValue={price.defaults?.deposit ?? ""}
              name="depositDollars"
              type="number"
              step={price.step}
              min={0}
              max={price.max}
              placeholder={price.placeholder}
              title={t("schedule.builder.depositTitle")}
              className={`${controlClass} tabular-nums max-w-28`}
            />
          </Field>
          <Field
            label={t("schedule.builder.cancellationWindowLabel")}
            hint={t("schedule.builder.optional")}
            description={t("schedule.builder.cancellationWindowDescription")}
          >
            <div className="flex items-center gap-2">
              <input
                defaultValue={price.defaults?.cancellation ?? ""}
                name="cancellationWindowHours"
                type="number"
                step={1}
                min={0}
                max={720}
                placeholder="48"
                className={`${controlClass} tabular-nums max-w-28`}
              />
              <span className="whitespace-nowrap text-sm text-muted">
                {t("schedule.builder.hoursBeforeSuffix")}
              </span>
            </div>
          </Field>
          <Field
            label={t("schedule.builder.minimumBookingsLabel")}
            hint={t("schedule.builder.optional")}
            description={t("schedule.builder.minimumBookingsDescription")}
          >
            <div className="flex items-center gap-2">
              <input
                defaultValue={price.defaults?.minimum ?? ""}
                name="minimumBookings"
                type="number"
                step={1}
                min={1}
                max={MAX_MINIMUM_BOOKINGS}
                placeholder="4"
                className={`${controlClass} tabular-nums max-w-28`}
              />
              <span className="whitespace-nowrap text-sm text-muted">
                {t("schedule.builder.diversSuffix")}
              </span>
            </div>
          </Field>
          <Field
            label={t("schedule.builder.minimumDecisionLabel")}
            hint={t("schedule.builder.optional")}
            description={t("schedule.builder.minimumDecisionDescription")}
          >
            <div className="flex items-center gap-2">
              <input
                name="minimumDecisionHours"
                type="number"
                step={1}
                min={MIN_DECISION_HOURS}
                max={MAX_DECISION_HOURS}
                placeholder={String(MINIMUM_SEATS_DECISION_HOURS_DEFAULT)}
                className={`${controlClass} tabular-nums max-w-28`}
              />
              <span className="whitespace-nowrap text-sm text-muted">
                {t("schedule.builder.hoursBeforeSuffix")}
              </span>
            </div>
          </Field>
        </FieldGrid>
      </fieldset>
    </>
  );
}

function agencyLabel(t: StaffTranslator, agency: string): string {
  switch (agency) {
    case "padi":
      return t("schedule.builder.courseAgencies.padi");
    case "ssi":
      return t("schedule.builder.courseAgencies.ssi");
    case "other":
      return t("schedule.builder.courseAgencies.other");
    default:
      return agency.toUpperCase();
  }
}

/**
 * The course select, grouped by agency, with the course this panel was opened
 * for already present while the catalogue is still in flight.
 */
export function CourseSelect({
  options,
  initialCourse,
  onCourse,
  courseId,
  setCourseId,
}: {
  options: BuilderOptions | null;
  initialCourse: BuilderInitialCourse | null;
  /** Whether the picked course is the one the panel was opened for. */
  onCourse: boolean;
  courseId: string;
  setCourseId: (courseId: string) => void;
}) {
  const t = useStaffTranslations();
  return (
    <Field
      label={t("schedule.builder.course")}
      hint={t("schedule.builder.optional")}
      description={
        onCourse && initialCourse
          ? t("schedule.builder.courseNote", {
              requirement: initialCourse.requirement,
            })
          : undefined
      }
    >
      <select
        name="courseId"
        value={courseId}
        onChange={(event) => setCourseId(event.target.value)}
        aria-busy={options === null ? true : undefined}
        className={`${controlClass}${options === null ? " animate-pulse" : ""}`}
      >
        <option value="">{t("schedule.builder.ordinaryTrip")}</option>
        {options === null ? (
          <>
            {/* The catalogue is still in flight; the course this panel opened for must be here. */}
            {initialCourse ? <option value={initialCourse.id}>{initialCourse.title}</option> : null}
          </>
        ) : (
          Object.entries(
            options.courses.reduce<Record<string, BuilderCourseOption[]>>((groups, course) => {
              const key = course.agency.trim().toLowerCase() || "other";
              const group = groups[key] ?? [];
              group.push(course);
              groups[key] = group;
              return groups;
            }, {}),
          ).map(([agency, courses]) => (
            <optgroup key={agency} label={agencyLabel(t, agency)}>
              {courses.map((course) => (
                <option key={course.id} value={course.id}>
                  {course.title}
                </option>
              ))}
            </optgroup>
          ))
        )}
      </select>
    </Field>
  );
}

/** Repeat: the recurrence controls, hidden and disabled until "More options". */
export function RepeatGroup({
  more,
  startDate,
  expanded,
}: {
  more: BuilderMoreOptions;
  startDate: string;
  expanded: boolean;
}) {
  const t = useStaffTranslations();
  return (
    <>
      {/* A legend names this recurrence group; it must remain a fieldset, not a SectionCard. */}
      <fieldset hidden={!expanded} disabled={!expanded} className={GROUP_FRAME}>
        <legend className={`${legendClass} text-sm font-medium`}>
          {t("schedule.builder.repeatLegend")}
        </legend>
        <RepeatFields startDate={startDate} weekdayNames={more.weekdayNames} />
      </fieldset>
    </>
  );
}

/** The weekday pattern's usual crew, as removable chips that post with the form. */
export function PatternCrew({
  crew,
  setCrew,
  crewNames,
}: {
  crew: { id: string; name: string }[];
  setCrew: (
    update: (current: { id: string; name: string }[]) => { id: string; name: string }[],
  ) => void;
  crewNames: string;
}) {
  const t = useStaffTranslations();
  if (crew.length === 0) return null;
  return (
    <Field label={t("schedule.builder.crewLabel")}>
      <div className="flex flex-wrap items-center gap-2 text-sm">
        <ul className="contents">
          {crew.map((member) => (
            <li
              key={member.id}
              className="inline-flex items-center gap-1 rounded-full border border-border bg-surface px-3 py-1 font-medium"
            >
              <input type="hidden" name="crewPersonIds" value={member.id} />
              {member.name}
              <button
                type="button"
                aria-label={`${t("schedule.builder.remove")}: ${member.name}`}
                onClick={() => setCrew((current) => current.filter((c) => c.id !== member.id))}
                className="ms-1 rounded-full px-1 text-muted hover:text-foreground"
              >
                <DiveDayIcon name="close" className="size-3.5" />
              </button>
            </li>
          ))}
        </ul>
        <span className="text-muted">
          {t("schedule.builder.patternCrew", { names: crewNames })}
        </span>
      </div>
    </Field>
  );
}

/** The pattern line: what the weekday's usual departure filled in, and the way back to a blank form. */
export function PatternNote({
  pattern,
  weekdayNames,
  startBlank,
}: {
  /** The applied pattern, or null when none was applied. */
  pattern: BuilderPattern | null;
  weekdayNames: readonly string[];
  startBlank: () => void;
}) {
  const t = useStaffTranslations();
  if (!pattern) return null;
  return (
    <p
      role="status"
      className={`flex flex-wrap items-center gap-x-1 gap-y-1 ${INSET_NOTE_BOX} bg-surface-sunken`}
    >
      <span>
        {t("schedule.builder.patternFilled", {
          count: pattern.sampledDays,
          weekday: weekdayNames[pattern.weekday] ?? "",
        })}
      </span>
      <button
        type="button"
        onClick={startBlank}
        className={buttonClass({ variant: "link", size: "sm", flush: true })}
      >
        {t("schedule.builder.patternStartBlank")}
      </button>
    </p>
  );
}

/**
 * The brief a request-led panel opens with: how many divers the requests represent, the boat and
 * crew that fits them, and each request as a ticked box that posts with the departure.
 */
export function RequestPlanBrief({ requestPlan }: { requestPlan: BuilderRequestPlan }) {
  const t = useStaffTranslations();
  return (
    /* Pinned under the chrome bar, not at a hand-picked 16px: `top-4` put
         this brief *behind* the bar the moment the page scrolled, which is
         the same defect the day headers had. It reads `--chrome-h` like they
         do (ADR 20260827-clearwater-surface-language, decision 10). */
    <fieldset className="sticky top-(--chrome-h) z-10 rounded-lg border border-primary/30 bg-primary/5 p-4 shadow-sm">
      <legend className={`${legendClass} text-sm font-semibold text-primary`}>
        {t("schedule.builder.requestPlanHeading")}
      </legend>
      <p className="text-sm text-muted">{t("schedule.builder.requestPlanDescription")}</p>
      <p className="mt-2 text-sm font-medium">
        {t("schedule.builder.requestPlanRecommendation", {
          diversPart: t("schedule.builder.requestPlanRecommendationDivers", {
            divers: requestPlan.estimatedDivers,
          }),
          capacityPart: t("schedule.builder.requestPlanRecommendationCapacity", {
            capacity: requestPlan.suggestedCapacity,
          }),
        })}
      </p>
      {requestPlan.suggestedBoatName ? (
        <p className="mt-1 text-sm text-muted font-medium">
          {t("boats.requestPlanBoatRecommendation", {
            boatName: requestPlan.suggestedBoatName,
            capacity: requestPlan.suggestedCapacity,
          })}
        </p>
      ) : null}
      {requestPlan.exceedsKnownBoats ? (
        <p className="mt-1 text-sm text-warning font-medium">
          {t("boats.requestPlanBoatExceeded")}
        </p>
      ) : null}
      {requestPlan.suggestedDivemasters > 0 ? (
        <p className="mt-1 text-sm text-muted font-medium">
          {t("boats.requestPlanCrewSuggestion", {
            divemasters: requestPlan.suggestedDivemasters,
            ratio: requestPlan.diversPerDivemaster,
          })}
        </p>
      ) : null}
      <ul className="mt-3 grid gap-2">
        {requestPlan.requests.map((request) => (
          <li key={request.id}>
            <ChoiceRow
              type="checkbox"
              name="interestId"
              value={request.id}
              defaultChecked
              className="rounded-lg bg-surface px-3 py-2 text-sm"
            >
              <span className="block font-medium">
                {t("schedule.builder.requestPlanPerson", {
                  name: request.name,
                  divers: request.divers,
                })}
              </span>
              <span className="block text-muted">{request.subject}</span>
              {request.quote ? (
                <span className="block font-medium text-muted">{request.quote}</span>
              ) : null}
            </ChoiceRow>
          </li>
        ))}
      </ul>
    </fieldset>
  );
}

/**
 * What kind of day this is: the dive mode (only when the shop offers more than one), the hull (only
 * with boats), and the shop's own trip tag (only with a vocabulary).
 */
export function DayKindSelects({
  options,
  offeredModes,
  diveMode,
  setDiveMode,
  selectedBoatId,
  setSelectedBoatId,
  setCapacity,
  lensId,
  setLensId,
}: {
  options: BuilderOptions | null;
  offeredModes: readonly DiveMode[];
  diveMode: DiveMode;
  setDiveMode: (mode: DiveMode) => void;
  selectedBoatId: string;
  setSelectedBoatId: (id: string) => void;
  setCapacity: (capacity: number) => void;
  lensId: string;
  setLensId: (id: string) => void;
}) {
  const t = useStaffTranslations();
  return offeredModes.length > 1 ||
    (options?.boats && options.boats.length > 0) ||
    (options?.lenses && options.lenses.length > 0) ? (
    <FieldGrid columns={2} className="gap-y-4">
      {offeredModes.length > 1 ? (
        <Field label={t("boats.diveModeLabel")}>
          <select
            name="diveMode"
            value={diveMode}
            onChange={(event) => {
              const next = offeredModes.find((mode) => mode === event.target.value);
              if (next) setDiveMode(next);
            }}
            className={controlClass}
          >
            {offeredModes.includes("boat") ? (
              <option value="boat">{t("boats.modeBoat")}</option>
            ) : null}
            {offeredModes.includes("shore") ? (
              <option value="shore">{t("boats.modeShore")}</option>
            ) : null}
            {offeredModes.includes("pool") ? (
              <option value="pool">{t("boats.modePool")}</option>
            ) : null}
          </select>
        </Field>
      ) : (
        // One mode on offer is not a choice — it is submitted, not asked.
        <input type="hidden" name="diveMode" value={offeredModes[0] ?? "boat"} />
      )}
      {diveMode === "boat" && options?.boats && options.boats.length > 0 ? (
        <Field label={t("boats.boatSelectLabel")} hint={t("schedule.builder.optional")}>
          <select
            name="boatId"
            value={selectedBoatId}
            onChange={(event) => {
              const id = event.target.value;
              setSelectedBoatId(id);
              const boat = options?.boats?.find((b) => b.id === id);
              if (boat) setCapacity(boat.capacity);
            }}
            className={controlClass}
          >
            <option value="">{t("boats.unassignedBoat")}</option>
            {options.boats.map((boat) => (
              <option key={boat.id} value={boat.id}>
                {boat.name} ({t("schedule.builder.boatCapacity", { capacity: boat.capacity })})
              </option>
            ))}
          </select>
        </Field>
      ) : null}
      {/* The shop's own word for this kind of day (ADR
          20260904-reef-all-the-way-down, decision 2). Rendered only when
          the shop has written a vocabulary, the same silence the hull
          select keeps with no boats. */}
      {options?.lenses && options.lenses.length > 0 ? (
        <Field label={t("lenses.tripFieldLabel")} hint={t("schedule.builder.optional")}>
          <select
            name="lensId"
            value={lensId}
            onChange={(event) => {
              setLensId(event.target.value);
            }}
            className={controlClass}
          >
            <option value="">{t("lenses.tripFieldNone")}</option>
            {options.lenses.map((lens) => (
              <option key={lens.id} value={lens.id}>
                {lens.title}
              </option>
            ))}
          </select>
        </Field>
      ) : null}
    </FieldGrid>
  ) : (
    <input type="hidden" name="diveMode" value={offeredModes[0] ?? "boat"} />
  );
}

/**
 * The expanded-only description and the private mark, `hidden` and disabled
 * while collapsed so the quick payload stays exactly the quick one.
 */
export function DescriptionAndPrivacy({ expanded }: { expanded: boolean }) {
  const t = useStaffTranslations();
  return (
    <>
      {/* Every expanded-only block below is `hidden`, never unmounted, and
            `disabled` while hidden — React drops an unmounted subtree's state,
            and a disabled control submits nothing, so the collapsed payload is
            exactly the quick one. Expanding and collapsing is a change of view,
            never a loss of work. */}
      <Field
        label={t("schedule.builder.descriptionLabel")}
        hint={t("schedule.builder.optional")}
        // `hidden` on the field itself, never a wrapper `<div>`: `FieldGrid` aligns a row's
        // captions and controls by making each `Field` a direct grid item, and a wrapper steals
        // that place and drops the row out of alignment (docs/design/forms-and-controls.md).
        className={expanded ? undefined : "hidden"}
      >
        <textarea
          name="description"
          rows={2}
          maxLength={500}
          disabled={!expanded}
          placeholder={t("schedule.builder.descriptionPlaceholder")}
          className={textareaClassFor(2)}
        />
      </Field>
      <ExpandedBox
        expanded={expanded}
        name="isPrivate"
        label={t("schedule.builder.isPrivateLabel")}
        detail={t("schedule.builder.isPrivateHint")}
      />
      <ExpandedBox
        expanded={expanded}
        name="isRehearsal"
        label={t("schedule.builder.isRehearsalLabel")}
        detail={t("schedule.builder.isRehearsalHint")}
      />
    </>
  );
}

/** One of More options' boxes. */
function ExpandedBox({
  expanded,
  name,
  label,
  detail,
}: {
  expanded: boolean;
  name: string;
  label: string;
  detail: string;
}) {
  return (
    <div className={expanded ? undefined : "hidden"}>
      <ChoiceRow
        type="checkbox"
        name={name}
        value="true"
        disabled={!expanded}
        className="text-sm font-medium"
      >
        <span className="block">{label}</span>
        <span className="block text-xs font-normal text-muted">{detail}</span>
      </ChoiceRow>
    </div>
  );
}

/** "More options" with what is behind it, then the panel's one submit and Cancel. */
export function PanelFooter({
  expanded,
  toggleExpanded,
  onCancel,
}: {
  expanded: boolean;
  toggleExpanded: () => void;
  onCancel: () => void;
}) {
  const t = useStaffTranslations();
  return (
    <>
      <div className="flex flex-wrap items-center gap-x-6 gap-y-1">
        <button
          type="button"
          onClick={toggleExpanded}
          aria-expanded={expanded}
          className={buttonClass({ variant: "link", size: "sm", flush: true })}
        >
          <DisclosureCaret className={expanded ? "rotate-90" : ""} />{" "}
          {expanded ? t("schedule.builder.fewerOptions") : t("schedule.builder.moreOptions")}
        </button>
        {expanded ? null : (
          <span className="text-sm text-muted">{t("schedule.builder.moreOptionsDescription")}</span>
        )}
      </div>
      <div className="flex items-center gap-3">
        <SubmitButton pendingLabel={t("words.busy.adding")} className={buttonClass()}>
          {t("schedule.builder.putOnBoard")}
        </SubmitButton>
        <button type="button" onClick={onCancel} className={buttonClass({ variant: "ghost" })}>
          {t("schedule.builder.cancel")}
        </button>
      </div>
    </>
  );
}

/** The passenger ceiling after crew places is advisory; it never disables the field. */
export function CapacityField({
  capacity,
  boatCapacity,
  assignedCrewCount,
  setCapacity,
}: {
  capacity: number;
  boatCapacity: number | undefined;
  assignedCrewCount: number;
  setCapacity: (capacity: number) => void;
}) {
  const t = useStaffTranslations();
  const passengerLimit =
    boatCapacity === undefined ? undefined : Math.max(0, boatCapacity - assignedCrewCount);
  return (
    <Field
      label={t("schedule.builder.seats")}
      description={
        passengerLimit !== undefined && capacity > passengerLimit
          ? t("schedule.builder.boatCapacityWarning", { count: passengerLimit })
          : undefined
      }
    >
      <input
        name="capacity"
        type="number"
        required
        min={1}
        max={60}
        value={capacity}
        onChange={(event) => setCapacity(Number(event.target.value))}
        className={`${controlClass} tabular-nums`}
      />
    </Field>
  );
}

/** The public price is optional, with a currency-shaped input. */
export function PriceInputGroup({
  price,
  coursePriceLabel,
}: {
  price: BuilderPriceInput;
  coursePriceLabel: string | null | undefined;
}) {
  const t = useStaffTranslations();
  const hasCoursePrice = Boolean(coursePriceLabel);
  return (
    <FieldGrid columns={1}>
      <Field
        label={t("schedule.builder.price")}
        hint={hasCoursePrice ? undefined : t("schedule.builder.optional")}
        description={coursePriceLabel ?? t("schedule.builder.priceDescription")}
      >
        <input
          name="priceDollars"
          type="number"
          step={price.step}
          min={0}
          max={price.max}
          placeholder={price.placeholder}
          hidden={hasCoursePrice}
          disabled={hasCoursePrice}
          className={`${controlClass} max-w-28 tabular-nums`}
        />
      </Field>
    </FieldGrid>
  );
}
