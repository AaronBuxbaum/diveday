"use client";

import { MeetingDaysField } from "@/app/shop/[shopSlug]/_components/MeetingDaysField";
import { TripDiveFields } from "@/app/shop/[shopSlug]/_components/TripDiveFields";
import { FormDraft, type FormDraftActions, type FormDraftProps } from "@/components/FormDraft";
import { focusOnMount } from "@/components/focus-on-mount";
import { INSET_NOTE_BOX } from "@/components/ui/card";
import { ForgivingInput } from "@/components/ui/ForgivingInput";
import { ChoiceRow, controlClass, DateField, Field, FieldGrid } from "@/components/ui/form";
import { useStaffTranslations } from "@/i18n/use-staff-translations";
import { maxPlannedDives } from "@/lib/trips/trip-dive-limits";
import {
  CapacityField,
  CourseSelect,
  DayKindSelects,
  DescriptionAndPrivacy,
  GROUP_FRAME,
  PanelFooter,
  PatternCrew,
  PatternNote,
  PayAtBookingGroup,
  PriceInputGroup,
  RepeatGroup,
  RequestPlanBrief,
} from "./add-panel-groups";
import type {
  BuilderInitialCourse,
  BuilderInitialSite,
  BuilderMoreOptions,
  BuilderOptions,
  BuilderPattern,
  BuilderPriceInput,
  BuilderRequestPlan,
  BuilderTideWindowInput,
} from "./builder-types";
import { useAddPanel } from "./use-add-panel";

function diveFieldCountProps(courseId: string, plannedDives: number) {
  return { count: plannedDives, maxDives: maxPlannedDives(courseId !== "") };
}

function selectedCoursePriceLabel(
  courseId: string,
  courses: BuilderOptions["courses"] | undefined,
  initialCourse: BuilderInitialCourse | null,
) {
  return (
    courses?.find((course) => course.id === courseId)?.priceLabel ??
    (initialCourse?.id === courseId ? initialCourse.priceLabel : null)
  );
}

function selectedBoatOption(diveMode: string, boats: BuilderOptions["boats"], boatId: string) {
  return diveMode === "boat" ? boats?.find((boat) => boat.id === boatId) : undefined;
}

/** What every add panel on the board shares, built once by `ScheduleBuilder`: the draft, the loaders, the options and the words. */
export type AddPanelBuilder = {
  /** The reader's language, for the time fields' readings. */
  locale: string;
  returnWeek?: string;
  /** What this person had typed into the add panel when they last left it, if fresh. */
  addDraft: FormDraftProps["draft"];
  draftActions: FormDraftActions;
  /** The weekday's pattern, fetched when the panel opens with nothing else to say. */
  loadPattern?: (dateIso: string) => Promise<BuilderPattern | null>;
  /** The tide at the chosen site for this departure, worded; null renders nothing. */
  loadTideWindow?: (input: BuilderTideWindowInput) => Promise<string | null>;
  /** `null` until the panel's own fetch lands; the selects say so meanwhile. */
  options: BuilderOptions | null;
  price: BuilderPriceInput;
  more: BuilderMoreOptions;
  onAdd: (formData: FormData) => void | Promise<void>;
};

function AddPanelTimingFields({
  dateIso,
  expanded,
  locale,
  more,
  onStartDateChange,
}: {
  dateIso: string;
  expanded: boolean;
  locale: string;
  more: BuilderMoreOptions;
  onStartDateChange: (value: string) => void;
}) {
  const t = useStaffTranslations();
  return (
    <>
      <FieldGrid columns={3} className="gap-y-4">
        <Field label={t("schedule.builder.date")}>
          <DateField
            name="date"
            required
            defaultValue={dateIso}
            onChange={(event) => onStartDateChange(event.currentTarget.value)}
          />
        </Field>
        {/* "7" is 7:00 AM and "1p" is 1:00 PM (ADR 20260906-before-you-ask,
            decision 3): the box takes what the desk says and submits the HH:MM
            a native time control would have. */}
        <Field label={t("schedule.builder.departs")}>
          <ForgivingInput
            className={controlClass}
            kind="time"
            name="startTime"
            required
            defaultValue="08:30"
            locale={locale}
            copy={{ typedAs: t.raw("shared.forgiving.typedAs") }}
          />
        </Field>
        <Field label={t("schedule.builder.returns")}>
          <ForgivingInput
            className={controlClass}
            kind="time"
            name="endTime"
            required
            defaultValue="12:30"
            locale={locale}
            copy={{ typedAs: t.raw("shared.forgiving.typedAs") }}
          />
        </Field>
      </FieldGrid>
      <MeetingDaysField
        label={t("schedule.builder.daysLabel")}
        description={t("schedule.builder.daysDescription")}
        minDays={more.minDays}
        maxDays={more.maxDays}
        defaultCount={more.minDays}
        disabled={!expanded}
        className={expanded ? undefined : "hidden"}
      />
    </>
  );
}

/**
 * The one form that creates a departure, pre-dated to whichever day header it
 * was opened from. Two depths, one form, one action: "More options" discloses
 * the rest of what a trip can be (ADR 20260806-one-trip-create-form).
 *
 * Hoisted to module scope (rather than defined inside `ScheduleBuilder`)
 * so its identity is stable across renders — a component defined in a parent's
 * render body gets a new identity every render, which makes React unmount and
 * remount it (and its uncontrolled `<input>`s) on any parent re-render,
 * silently discarding whatever a staff member had typed.
 */
export function AddPanel({
  builder,
  dateIso,
  initialCourse,
  initialSite,
  requestPlan,
  carryFrom,
  startExpanded,
  onCancel,
}: {
  builder: AddPanelBuilder;
  dateIso: string;
  initialCourse: BuilderInitialCourse | null;
  initialSite?: BuilderInitialSite | null;
  requestPlan?: BuilderRequestPlan | null;
  /** The full departure whose wait list the add carries to the new one. */
  carryFrom?: string;
  /** Opened straight into its full depth — a link that meant the whole form. */
  startExpanded: boolean;
  onCancel: () => void;
}) {
  const t = useStaffTranslations();
  const {
    locale,
    returnWeek,
    addDraft,
    draftActions,
    loadPattern,
    loadTideWindow,
    options,
    price,
    more,
    onAdd,
  } = builder;
  const {
    expanded,
    courseId,
    setCourseId,
    offeredModes,
    diveMode,
    setDiveMode,
    selectedBoatId,
    setSelectedBoatId,
    capacity,
    setCapacity,
    plannedDives,
    setPlannedDives,
    diveSiteId,
    setDiveSiteId,
    diveSeed,
    toggleExpanded,
    startDate,
    setStartDate,
    tideLine,
    tideAnchor,
    patternAnchor,
    pattern,
    patternApplied,
    markPatternEdited,
    lensId,
    setLensId,
    crew,
    setCrew,
    startBlank,
    crewNames,
  } = useAddPanel({
    locale,
    addDraft,
    loadPattern,
    loadTideWindow,
    dateIso,
    options,
    initialCourse,
    initialSite,
    requestPlan,
    startExpanded,
    defaultLensId: price.defaults?.lensId,
  });
  const onCourse = initialCourse !== null && courseId === initialCourse.id;
  const coursePriceLabel = selectedCoursePriceLabel(courseId, options?.courses, initialCourse);
  const selectedBoat = selectedBoatOption(diveMode, options?.boats, selectedBoatId);

  return (
    <FieldGrid
      as="form"
      action={onAdd}
      onInputCapture={markPatternEdited}
      onChangeCapture={markPatternEdited}
      columns={1}
      className="mt-3 rounded-inset border border-border bg-surface-sunken/50 p-4 gap-y-4 animate-scale-in"
    >
      {returnWeek ? <input type="hidden" name="boardWeek" value={returnWeek} /> : null}
      {carryFrom ? <input type="hidden" name="carryFrom" value={carryFrom} /> : null}
      <span ref={patternAnchor} className="contents" />
      <PatternNote
        pattern={patternApplied ? pattern : null}
        weekdayNames={more.weekdayNames}
        startBlank={startBlank}
      />
      {/* Nothing you typed is lost (ADR 20260906-before-you-ask, decision 3):
          the desk's half-filled panel picks up here, and the line says so. */}
      <FormDraft
        form="add_departure"
        draft={addDraft}
        actions={draftActions}
        copy={{
          pickedUp: t.raw("shared.formDraft.pickedUp"),
          startOver: t("shared.formDraft.startOver"),
        }}
      />
      {requestPlan ? <RequestPlanBrief requestPlan={requestPlan} /> : null}
      <Field label={t("schedule.builder.whatIsIt")}>
        <input
          name="title"
          type="text"
          required
          maxLength={120}
          placeholder={
            onCourse
              ? t("schedule.builder.titlePlaceholderCourse", { courseTitle: initialCourse.title })
              : t("schedule.builder.titlePlaceholder")
          }
          className={controlClass}
          ref={focusOnMount}
        />
      </Field>
      <DescriptionAndPrivacy expanded={expanded} />
      <AddPanelTimingFields
        dateIso={dateIso}
        expanded={expanded}
        locale={locale}
        more={more}
        onStartDateChange={setStartDate}
      />
      <DayKindSelects
        options={options}
        offeredModes={offeredModes}
        diveMode={diveMode}
        setDiveMode={setDiveMode}
        selectedBoatId={selectedBoatId}
        setSelectedBoatId={setSelectedBoatId}
        setCapacity={setCapacity}
        lensId={lensId}
        setLensId={setLensId}
      />
      <FieldGrid columns={2} className="gap-y-4">
        <CapacityField
          capacity={capacity}
          boatCapacity={selectedBoat?.capacity}
          assignedCrewCount={crew.length}
          setCapacity={setCapacity}
        />
        <Field label={t("schedule.builder.dives")} className={expanded ? "hidden" : undefined}>
          <input
            name="plannedDives"
            type="number"
            required={!expanded}
            disabled={expanded}
            min={1}
            max={maxPlannedDives(courseId !== "")}
            value={Math.min(plannedDives, maxPlannedDives(courseId !== ""))}
            onChange={(event) => setPlannedDives(Number(event.target.value))}
            className={`${controlClass} tabular-nums`}
          />
        </Field>
      </FieldGrid>
      <PriceInputGroup price={price} coursePriceLabel={coursePriceLabel} />
      <PayAtBookingGroup price={price} expanded={expanded} />
      <FieldGrid columns={2} className="gap-y-4">
        <CourseSelect
          options={options}
          initialCourse={initialCourse}
          onCourse={onCourse}
          courseId={courseId}
          setCourseId={setCourseId}
        />
        <div
          className={`grid min-w-0 sm:row-span-2 sm:grid-rows-subgrid sm:gap-y-1 ${expanded && courseId === "" ? "" : "hidden"}`}
        >
          <ChoiceRow
            type="checkbox"
            name="selfGuided"
            value="true"
            disabled={!expanded || courseId !== ""}
            className="self-start text-sm font-medium sm:row-start-2"
          >
            <span className="block">{t("schedule.builder.selfGuidedLabel")}</span>
            <span className="block text-xs font-normal text-muted">
              {t("schedule.builder.selfGuidedHint")}
            </span>
          </ChoiceRow>
        </div>
        <Field
          label={t("schedule.builder.diveSite")}
          hint={t("schedule.builder.optional")}
          description={tideLine}
          className={expanded ? "hidden" : undefined}
        >
          <select
            ref={tideAnchor}
            name="diveSiteId"
            value={diveSiteId}
            disabled={expanded}
            onChange={(event) => setDiveSiteId(event.target.value)}
            aria-busy={options === null ? true : undefined}
            className={`${controlClass}${options === null ? " animate-pulse" : ""}`}
          >
            <option value="">{t("schedule.builder.decideLater")}</option>
            {initialSite && options === null ? (
              <option value={initialSite.id}>{initialSite.name}</option>
            ) : null}
            {(options?.diveSites ?? []).map((site) => (
              <option key={site.id} value={site.id}>
                {site.title}
              </option>
            ))}
          </select>
        </Field>
      </FieldGrid>
      {diveSeed === null ? null : (
        <TripDiveFields
          diveSites={(options?.diveSites ?? []).map((site) => ({
            id: site.id,
            name: site.title,
          }))}
          {...diveFieldCountProps(courseId, plannedDives)}
          initialDives={[
            {
              title: null,
              diveSiteId: diveSeed.siteId || null,
              description: null,
              // A brand-new departure states no legs, so every one of them
              // reads the shop's own ride out until somebody types otherwise.
              travelMinutes: null,
            },
          ]}
          disabled={!expanded}
          onCountChange={setPlannedDives}
          onFirstDiveSiteChange={setDiveSiteId}
          firstDiveSiteDescription={tideLine}
          frameClassName={GROUP_FRAME}
        />
      )}
      <RepeatGroup more={more} startDate={startDate} expanded={expanded} />
      <PatternCrew crew={crew} setCrew={setCrew} crewNames={crewNames} />
      {pattern?.alsoUsual && patternApplied ? (
        <ChoiceRow
          type="checkbox"
          name="alsoUsualStart"
          value={pattern.alsoUsual.startTime}
          // The pattern line's box: the two sunken lines in this panel share one inset.
          className={`${INSET_NOTE_BOX} bg-surface-sunken`}
        >
          <span className="block">
            {t(
              pattern.alsoUsual.title
                ? "schedule.builder.patternAlsoUsual"
                : "schedule.builder.patternAlsoUsualUntitled",
              {
                time: pattern.alsoUsual.timeLabel,
                title: pattern.alsoUsual.title ?? "",
                count: pattern.alsoUsual.days,
              },
            )}
          </span>
          <span className="block font-medium">{t("schedule.builder.patternAddAlso")}</span>
        </ChoiceRow>
      ) : null}
      <PanelFooter expanded={expanded} toggleExpanded={toggleExpanded} onCancel={onCancel} />
    </FieldGrid>
  );
}
