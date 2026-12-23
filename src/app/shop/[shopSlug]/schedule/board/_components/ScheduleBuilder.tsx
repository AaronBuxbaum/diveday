"use client";

import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { useCallback, useEffect, useEffectEvent, useRef, useState } from "react";
import type { FormDraftProps } from "@/components/FormDraft";
import { focusOnMount } from "@/components/focus-on-mount";
import { SubmitButton } from "@/components/SubmitButton";
import { buttonClass } from "@/components/ui/button";
import { ForgivingInput } from "@/components/ui/ForgivingInput";
import { ChoiceRow, controlClass, DateField, Field, FieldGrid } from "@/components/ui/form";
import { groupLabelClass } from "@/components/ui/group-label";
import type { MovePreflight, MovePreflightSection } from "@/features/bookings/move-preflight";
import type { StaffTranslator } from "@/i18n/staff-messages";
import { useStaffTranslations } from "@/i18n/use-staff-translations";
import { shiftCalendarDate } from "@/lib/time/calendar-date";
import { AddPanel, type AddPanelBuilder } from "./AddPanel";
import { ADD_PANEL_PARAMS } from "./board-search-params";
import type {
  BuilderActions,
  BuilderInitialCourse,
  BuilderInitialSite,
  BuilderMoreOptions,
  BuilderOptions,
  BuilderPattern,
  BuilderPriceInput,
  BuilderRequestPlan,
  BuilderTideWindowInput,
} from "./builder-types";
import type { BuilderWeek, WeekDeparture } from "./WeekBoard";
import { WeekBoard } from "./WeekBoard";

export type {
  BuilderInitialCourse,
  BuilderInitialSite,
  BuilderMoreOptions,
  BuilderOptions,
  BuilderPattern,
  BuilderPriceInput,
  BuilderRequestPlan,
  BuilderTideWindowInput,
} from "./builder-types";

/**
 * A week-grid departure as the shared move/copy/remove panels want it — a day cell or a spanning
 * course bar alike, which is why the grid states them as one type.
 */
function panelTripOf(departure: WeekDeparture): PanelTrip {
  return {
    id: departure.tripId,
    title: departure.title,
    dateIso: departure.dateIso,
    startTime: departure.startTime,
    dayCount: departure.dayCount,
  };
}

/** The little a move/copy/remove panel needs to know about its departure. */
type PanelTrip = {
  id: string;
  title: string;
  dateIso: string;
  startTime: string;
  dayCount: number;
};

/** Take a departure off the board. */
function RemovePanel({
  trip,
  action,
  onCancel,
}: {
  trip: PanelTrip;
  action: (formData: FormData) => void | Promise<void>;
  onCancel: () => void;
}) {
  const t = useStaffTranslations();
  return (
    <form
      action={action}
      className="mt-3 rounded-inset border border-danger/30 bg-danger/5 p-4 animate-scale-in"
    >
      <input type="hidden" name="tripId" value={trip.id} />
      <p className="text-sm" role="alert">
        {t("schedule.builder.removeConfirm", { title: trip.title })}
      </p>
      <div className="mt-3 flex flex-wrap items-center gap-3">
        <SubmitButton
          pendingLabel={t("schedule.builder.removePending")}
          className={buttonClass({ variant: "danger", size: "sm" })}
        >
          {t("schedule.builder.removeConfirmButton")}
        </SubmitButton>
        <button
          type="button"
          ref={focusOnMount}
          onClick={onCancel}
          className={buttonClass({ variant: "ghost" })}
        >
          {t("words.dismiss.neverMind")}
        </button>
      </div>
    </form>
  );
}

/** **What moving this departure will cost**, above the two fields that would do it. */
function MoveImpact({
  tripId,
  target,
  loadPreflight,
}: {
  tripId: string;
  /**
   * Where the fields say the departure is going, or null while they say where it already is (which
   * is how the panel opens) or hold no complete pair at all.
   */
  target: { date: string; startTime: string } | null;
  loadPreflight: (
    tripId: string,
    target: { date: string; startTime: string } | null,
  ) => Promise<MovePreflight | null>;
}) {
  const t = useStaffTranslations();
  const [preflight, setPreflight] = useState<MovePreflight | null>(null);
  // Destructured, because `target` is a fresh object on every render of the
  // panel: depending on it would re-read on each keystroke anywhere in the
  // form, and the two strings are the whole of what the answer turns on.
  const targetDate = target?.date ?? null;
  const targetTime = target?.startTime ?? null;
  // The newest `loadPreflight`, read when asking rather than subscribed to: every server action on
  // this page refreshes the route (the session read re-sets its cookie cache), which hands in a
  // fresh function object, so a dependency on it re-asked after each answer and a panel left open
  // polled the server without end.
  const ask = useEffectEvent((id: string, to: { date: string; startTime: string } | null) =>
    loadPreflight(id, to),
  );
  // effect-ok: over the limit when the rule was set
  useEffect(() => {
    let live = true;
    void ask(
      tripId,
      targetDate && targetTime ? { date: targetDate, startTime: targetTime } : null,
    ).then(
      (result) => {
        // `live` is what makes the re-read safe: a staff member picking three dates in a row has
        // three requests in flight, and without this the slowest one wins whichever it was.
        if (live) setPreflight(result);
      },
      // A failed read leaves the panel exactly as it was before this existed —
      // two fields and a button. A preview is a courtesy, never a gate.
      () => undefined,
    );
    return () => {
      live = false;
    };
  }, [tripId, targetDate, targetTime]);

  if (!preflight) return null;
  // Two lists, split by severity — and split here rather than in
  // `composeMovePreflight`, because the section union already says which kind
  // is a reason to stop and a `severity` field would restate it in data.
  //
  // The crew clash is the one consequence the move *manufactures*: a person on two overlapping
  // departures is a state `setTripCrew`/`changeTripCrew` both refuse, and the manifest the
  // coastguard reads prints it twice. The owner assigns crew, so it is no gate, but it wears the
  // blocked line's weight and is announced. `crewAway` stays in the muted list: a blackout is
  // the crew member's own note and informs.
  //
  // The boat clash (H-20260916-may-one-hull-carry) wears the same weight for the same
  // reason, and leads: one hull on two departures at once is the bigger fact.
  const isAlert = (section: MovePreflightSection) =>
    section.kind === "boat" || section.kind === "crew";
  const alertLines = preflight.sections.flatMap((section) =>
    isAlert(section) ? impactLines(section, t) : [],
  );
  const lines = preflight.sections.flatMap((section) =>
    isAlert(section) ? [] : impactLines(section, t),
  );
  // `data-move-preflight` marks a read that has landed, said or not: the
  // answer arriving over the wire is not the panel having drawn it, and a test
  // that reads the panel in between takes a sailed departure for a movable one.
  if (lines.length === 0 && alertLines.length === 0 && !preflight.blocked) {
    return <span hidden data-move-preflight={tripId} />;
  }

  return (
    <div className="sm:col-span-2 space-y-3" data-move-impact={tripId} data-move-preflight={tripId}>
      {preflight.blocked ? (
        <p className="text-sm font-medium text-warning" role="alert">
          {preflight.blocked === "already_sailed"
            ? t("schedule.notices.alreadySailed")
            : t("schedule.notices.notScheduled")}
        </p>
      ) : null}
      {alertLines.map((line) => (
        <p key={line} className="text-sm font-medium text-warning" role="alert">
          {line}
        </p>
      ))}
      {lines.length > 0 ? (
        <div>
          <p className={groupLabelClass("muted")}>{t("schedule.builder.impactTitle")}</p>
          <ul className="mt-2 space-y-1 text-sm text-muted">
            {lines.map((line) => (
              <li key={line}>{line}</li>
            ))}
          </ul>
        </div>
      ) : null}
    </div>
  );
}

/** One section's sentences. */
function impactLines(section: MovePreflightSection, t: StaffTranslator): string[] {
  switch (section.kind) {
    // One line per person, which is why neither crew section has a plural pair: a joined list would
    // need a locale's list grammar, and a *count* of crew tells
    // a reader nothing.
    case "boat":
      return section.clashes.map((clash) =>
        t("schedule.builder.impactBoatClash", { boat: clash.boat, departure: clash.departure }),
      );
    case "crew":
      return section.clashes.map((clash) =>
        t("schedule.builder.impactCrewClash", { name: clash.name, departure: clash.departure }),
      );
    case "crewAway":
      return section.names.map((name) => t("schedule.builder.impactCrewAway", { name }));
    // Advice, never a gate: muted with the costs, under every
    // clash line, naming the other departure and the minutes between them.
    case "turnaround":
      return section.items.map((item) =>
        item.kind === "boat"
          ? t("schedule.builder.impactTurnaroundBoat", {
              boat: item.name,
              minutes: item.minutes,
              departure: item.departure,
            })
          : t("schedule.builder.impactTurnaroundCrew", {
              name: item.name,
              minutes: item.minutes,
              departure: item.departure,
            }),
      );
    case "told":
      return [
        t("schedule.builder.impactTold", {
          count: section.reminded,
        }),
      ];
    case "gear":
      return [
        t("schedule.builder.impactGear", {
          count: section.count,
        }),
      ];
    case "money": {
      const paid = t("schedule.builder.impactPaid", { count: section.paid });
      const hours = section.cancellationWindowHours;
      if (hours === null) return [paid];
      return [
        paid,
        t("schedule.builder.impactWindow", {
          count: hours,
        }),
      ];
    }
  }
}

/** Slide a departure to another day or time; a multi-day course moves as a block. */
function MovePanel({
  locale,
  timeZoneLabel,
  trip,
  action,
  loadPreflight,
  onCancel,
}: {
  /** The reader's language, for the time fields' readings. */
  locale: string;
  timeZoneLabel: string;
  trip: PanelTrip;
  action: (formData: FormData) => void | Promise<void>;
  loadPreflight: (
    tripId: string,
    target: { date: string; startTime: string } | null,
  ) => Promise<MovePreflight | null>;
  onCancel: () => void;
}) {
  const t = useStaffTranslations();
  // **The date and the time are state here only because two lines of the preview depend on them**:
  // whether this boat's crew are already on another whose window overlaps where this one is going,
  // and whether any of them said they are away then.
  const [date, setDate] = useState(trip.dateIso);
  const [startTime, setStartTime] = useState(trip.startTime);
  const unchanged = date === trip.dateIso && startTime === trip.startTime;
  const target = date && startTime && !unchanged ? { date, startTime } : null;
  return (
    <FieldGrid
      as="form"
      action={action}
      columns={2}
      className="mt-3 rounded-inset border border-border bg-surface-sunken/50 p-4 gap-y-4 animate-scale-in"
    >
      <input type="hidden" name="tripId" value={trip.id} />
      <MoveImpact tripId={trip.id} target={target} loadPreflight={loadPreflight} />
      <Field
        label={t("schedule.builder.newDate")}
        description={
          trip.dayCount > 1
            ? t("schedule.builder.multiDayNote", { count: trip.dayCount })
            : undefined
        }
      >
        <DateField
          name="date"
          required
          value={date}
          onChange={(event) => setDate(event.target.value)}
          ref={focusOnMount}
        />
      </Field>
      <Field label={t("schedule.builder.newDepartureTime", { timeZone: timeZoneLabel })}>
        <ForgivingInput
          className={controlClass}
          kind="time"
          name="startTime"
          required
          defaultValue={trip.startTime}
          locale={locale}
          copy={{ typedAs: t.raw("shared.forgiving.typedAs") }}
          onCanonicalChange={setStartTime}
        />
      </Field>
      <div className="flex items-center gap-3 sm:col-span-2">
        <SubmitButton pendingLabel={t("schedule.builder.moving")} className={buttonClass()}>
          {t("schedule.builder.moveIt")}
        </SubmitButton>
        <button type="button" onClick={onCancel} className={buttonClass({ variant: "ghost" })}>
          {t("schedule.builder.cancel")}
        </button>
      </div>
    </FieldGrid>
  );
}

/** Mint the same departure on another day — same seats, same price, no roster. */
function CopyPanel({
  locale,
  trip,
  action,
  onCancel,
}: {
  /** The reader's language, for the time fields' readings. */
  locale: string;
  trip: PanelTrip;
  action: (formData: FormData) => void | Promise<void>;
  onCancel: () => void;
}) {
  const t = useStaffTranslations();
  return (
    <FieldGrid
      as="form"
      action={action}
      columns={2}
      className="mt-3 rounded-inset border border-border bg-surface-sunken/50 p-4 gap-y-4 animate-scale-in"
    >
      <input type="hidden" name="tripId" value={trip.id} />
      <Field
        label={t("schedule.builder.copyTo")}
        description={t("schedule.builder.copyDescription")}
      >
        <DateField
          name="date"
          required
          defaultValue={shiftCalendarDate(trip.dateIso, 7)}
          ref={focusOnMount}
        />
      </Field>
      <Field label={t("schedule.builder.departureTime")}>
        <ForgivingInput
          className={controlClass}
          kind="time"
          name="startTime"
          required
          defaultValue={trip.startTime}
          locale={locale}
          copy={{ typedAs: t.raw("shared.forgiving.typedAs") }}
        />
      </Field>
      <div className="sm:col-span-2">
        <ChoiceRow type="checkbox" name="sameCrew" value="on" defaultChecked>
          {t("schedule.builder.copySameCrew")}
        </ChoiceRow>
      </div>
      <div className="flex items-center gap-3 sm:col-span-2">
        <SubmitButton pendingLabel={t("schedule.builder.copying")} className={buttonClass()}>
          {t("schedule.builder.copyIt")}
        </SubmitButton>
        <button type="button" onClick={onCancel} className={buttonClass({ variant: "ghost" })}>
          {t("schedule.builder.cancel")}
        </button>
      </div>
    </FieldGrid>
  );
}

/** The staff schedule board, as a builder rather than a list. */

/** The header's add panel is the only add key: a day's "+ Add" opens it on that day (`?add=1&date=`). */
const isAddKey = (key: string | null) => key === "add:top";

/** Everything `ScheduleBuilder` draws, assembled once by its caller and handed over as one object. */
export type ScheduleBuilderContext = {
  shopSlug: string;
  /** The reader's language, for the forgiving time fields' readings. */
  locale: string;
  /** The reader's fresh add-panel draft, applied when a panel opens. */
  addDraft?: FormDraftProps["draft"];
  /** The weekday's usual departure, fetched when a panel opens with no draft. */
  loadPattern?: (dateIso: string) => Promise<BuilderPattern | null>;
  /** The add panel's tide line for a chosen site (ADR 20260907-noaa-tide-predictions). */
  loadTideWindow?: (input: BuilderTideWindowInput) => Promise<string | null>;
  /** Fetches the add panel's course and dive-site options, first time it opens. */
  loadOptions: () => Promise<BuilderOptions>;
  /**
   * The same options, read with the page when it arrives with the add panel
   * open (`?add=`), so its selects open filled rather than pulsing (A33).
   */
  initialOptions?: BuilderOptions | null;
  /** The move panel's impact preview, fetched per departure when one opens. */
  loadMovePreflight: (
    tripId: string,
    target: { date: string; startTime: string } | null,
  ) => Promise<MovePreflight | null>;
  price: BuilderPriceInput;
  actions: BuilderActions;
  /** The soonest day on the board, for the "Add a departure" button in the header. */
  defaultDateIso: string;
  canConfigure: boolean;
  timeZoneLabel: string;
  more: BuilderMoreOptions;
  /** Set when the board was reached from a course's "schedule a session" control. */
  initialCourse: BuilderInitialCourse | null;
  /** Set when the board was reached from a dive site's "schedule departure" control. */
  initialSite?: BuilderInitialSite | null;
  /** Requests selected from the Requests page, or null for an ordinary add. */
  requestPlan?: BuilderRequestPlan | null;
  /** The full departure whose wait list this add carries (its demand banner's link). */
  carryFrom?: string;
  /** Whether to arrive with the add panel already open, and how deep. */
  openAdd: "closed" | "quick" | "expanded";
  returnWeek?: string;
  /**
   * The same departures read as a seven-column week, for `xl` and up (ADR
   * 20260827-clearwater-surface-language, decision 5).
   */
  week?: BuilderWeek | null;
};

export function ScheduleBuilder({ context }: { context: ScheduleBuilderContext }) {
  return <ScheduleBuilderVisit key={useRouter().bfcacheId} context={context} />;
}

// length-ok: over the limit when the rule was set
function ScheduleBuilderVisit({ context }: { context: ScheduleBuilderContext }) {
  const t = useStaffTranslations();
  const {
    shopSlug,
    locale,
    addDraft = null,
    loadPattern,
    loadTideWindow,
    loadMovePreflight,
    loadOptions,
    initialOptions = null,
    price,
    actions,
    defaultDateIso,
    canConfigure,
    timeZoneLabel,
    more,
    initialCourse,
    initialSite,
    requestPlan,
    carryFrom,
    openAdd,
    returnWeek,
    week,
  } = context;
  // One of `add:<dateIso>`, `move:<tripId>`, `copy:<tripId>`, or null.
  const askedByUrl = openAdd === "closed" ? null : "add:top";
  const [choice, setChoice] = useState<{
    open: string | null;
    underOpenAdd: ScheduleBuilderContext["openAdd"];
  } | null>(null);
  if (choice !== null && choice.underOpenAdd !== openAdd) {
    setChoice(
      openAdd === "closed"
        ? { open: choice.open === "add:top" ? null : choice.open, underOpenAdd: openAdd }
        : null,
    );
  }
  const open = choice !== null && choice.underOpenAdd === openAdd ? choice.open : askedByUrl;
  const setOpen = useCallback(
    (next: string | null | ((current: string | null) => string | null)) =>
      setChoice((previous) => {
        const current =
          previous !== null && previous.underOpenAdd === openAdd ? previous.open : askedByUrl;
        return { open: typeof next === "function" ? next(current) : next, underOpenAdd: openAdd };
      }),
    [openAdd, askedByUrl],
  );

  // Cancelling that panel mirrors the link that opened it: clear the opening params so the same
  // link opens it again, and hand focus back to the header control (server-rendered, so reached by
  // its data attribute rather than a ref).
  const router = useRouter();
  const pathname = usePathname();
  const searchParams = useSearchParams();
  const cancelTopAdd = () => {
    setOpen(null);
    const params = new URLSearchParams(searchParams);
    for (const key of ADD_PANEL_PARAMS) params.delete(key);
    router.replace(`${pathname}${params.size > 0 ? `?${params}` : ""}`, { scroll: false });
    document.querySelector<HTMLElement>("[data-board-add]")?.focus();
  };

  // The week grid's own disclosures, read back out of the one `open` key.
  const weekDepartures: WeekDeparture[] = week
    ? [...week.days.flatMap((day) => day.entries), ...week.spans]
    : [];
  /**
   * **The panel a disclosure opens, resolved once.** It renders under the row that opened it
   * (`WeekBoard`'s `panel`), never at the foot of the week.
   */
  const sharedPanel = ((): {
    kind: "move" | "copy" | "remove";
    trip: PanelTrip;
    /** The menu key the panel returns focus to when it closes. */
    closeKey: string;
  } | null => {
    if (!open) return null;
    for (const kind of ["move", "copy", "remove"] as const) {
      const prefix = `${kind}:`;
      if (!open.startsWith(prefix)) continue;
      const tripId = open.slice(prefix.length);
      const entry = weekDepartures.find((candidate) => candidate.tripId === tripId);
      if (entry) return { kind, trip: panelTripOf(entry), closeKey: `menu:${tripId}` };
    }
    return null;
  })();

  const toggle = (panel: string) => {
    setOpen((current) => (current === panel ? null : panel));
  };
  // A row's "⋯" list: choosing an act swaps the list for that act's panel, and the list closes
  // itself (outside tap, Escape) through `useMenuDismissal` in `WeekBoard`.
  const chooseRowAction = useCallback(
    (kind: "move" | "copy" | "remove", tripId: string) => {
      setOpen(`${kind}:${tripId}`);
    },
    [setOpen],
  );
  const closeRowMenu = useCallback(() => {
    setOpen((current) => (current?.startsWith("menu:") ? null : current));
  }, [setOpen]);

  // The add panel's selects, fetched the first time any add panel opens and kept for the rest of
  // the visit — the catalogue does not change while a staff member schedules a week.
  const [options, setOptions] = useState<BuilderOptions | null>(initialOptions);
  const optionsRequested = useRef(initialOptions !== null);
  // effect-ok: over the limit when the rule was set
  useEffect(() => {
    if (!isAddKey(open) || optionsRequested.current) return;
    optionsRequested.current = true;
    void loadOptions().then(setOptions, () => {
      optionsRequested.current = false;
    });
  }, [open, loadOptions]);

  // Every toggle button that can open a panel, keyed the same way `open` is,
  // so Cancel can hand keyboard focus back to the exact control that opened
  // it instead of leaving it on `<body>` when the panel unmounts.
  const toggleRefs = useRef<Record<string, HTMLButtonElement | null>>({});
  const registerToggle = (key: string) => (el: HTMLButtonElement | null) => {
    toggleRefs.current[key] = el;
  };
  const closePanel = (key: string) => {
    setOpen(null);
    toggleRefs.current[key]?.focus();
  };

  // What the top panel and every week-row panel share; each adds its own day.
  const addPanelBuilder: AddPanelBuilder = {
    locale,
    returnWeek,
    addDraft,
    draftActions: actions.draft,
    loadPattern,
    loadTideWindow,
    options,
    price,
    more,
    onAdd: actions.add,
  };

  return (
    // `data-schedule-builder` is the copy-free hook a test asks "has the board finished streaming?"
    // with — true whether or not the week has anything on it, which `data-week-board` is not.
    <section data-schedule-builder="" aria-label={t("schedule.builder.ariaLabel")} className="mb-8">
      {/* Creating a departure is owner/manager/instructor work (H-20260724-staff-role-reach); crew
          still read the board, so it says whose job this is rather than
          silently omitting every add control. */}
      {canConfigure ? null : (
        <p className="mb-3 rounded-inset border border-border bg-surface-sunken/50 p-4 text-sm text-muted">
          {t("schedule.builder.viewOnlyNotice")}
        </p>
      )}

      {canConfigure && open === "add:top" ? (
        <AddPanel
          builder={addPanelBuilder}
          dateIso={defaultDateIso}
          initialCourse={initialCourse}
          initialSite={initialSite}
          requestPlan={requestPlan}
          carryFrom={carryFrom}
          startExpanded={openAdd === "expanded"}
          onCancel={cancelTopAdd}
        />
      ) : null}

      {/* **The standing "Usual crew: …" line is gone** — docs/design/surfaces.md
          listed it under the board's "Remove first" from the day the week grid
          shipped, and the `20260908-one-hand` canvas deletes it outright. It
          was a sentence at the top of the phone stream that named two people
          and was true of most rows, on a surface a manager opens to find the
          row it is *not* true of. `usualCrew` survives as what it always
          really was: the predicate that keeps a matching row's crew line off
          the row (`isUsualCrew` below), so what any row still prints about crew
          is, by construction, the exception. */}

      {week ? (
        <div className="mt-4">
          <WeekBoard
            week={week}
            canConfigure={canConfigure}
            shopSlug={shopSlug}
            openKey={open}
            onToggle={toggle}
            onChoose={chooseRowAction}
            onCloseMenu={closeRowMenu}
            registerToggle={registerToggle}
            panel={
              !canConfigure
                ? null
                : sharedPanel
                  ? {
                      under: "departure",
                      tripId: sharedPanel.trip.id,
                      node: (
                        <>
                          {sharedPanel.kind === "move" ? (
                            <MovePanel
                              locale={locale}
                              timeZoneLabel={timeZoneLabel}
                              trip={sharedPanel.trip}
                              action={actions.move}
                              loadPreflight={loadMovePreflight}
                              onCancel={() => closePanel(sharedPanel.closeKey)}
                            />
                          ) : null}
                          {sharedPanel.kind === "copy" ? (
                            <CopyPanel
                              locale={locale}
                              trip={sharedPanel.trip}
                              action={actions.duplicate}
                              onCancel={() => closePanel(sharedPanel.closeKey)}
                            />
                          ) : null}
                          {sharedPanel.kind === "remove" ? (
                            <RemovePanel
                              trip={sharedPanel.trip}
                              action={actions.remove}
                              onCancel={() => closePanel(sharedPanel.closeKey)}
                            />
                          ) : null}
                        </>
                      ),
                    }
                  : null
            }
          />
        </div>
      ) : null}
    </section>
  );
}
