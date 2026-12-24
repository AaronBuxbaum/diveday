import { useMemo, useReducer, useRef, useState } from "react";
import { applyFormFields } from "@/components/apply-form-fields";
import type { FormDraftProps } from "@/components/FormDraft";
import { useFillForm } from "@/components/use-fill-form";
import { useNewestAnswer } from "@/components/use-newest-answer";
import { cachedListFormat } from "@/lib/time/intl-cache";
import { diveDraftReducer, openingDiveDraft } from "./add-panel-dives";
import { crewAboard, type PatternFill, patternFillReducer } from "./add-panel-pattern";
import type {
  BuilderInitialCourse,
  BuilderInitialSite,
  BuilderOptions,
  BuilderPattern,
  BuilderRequestPlan,
  BuilderTideWindowInput,
  DiveMode,
} from "./builder-types";

export const OPENING_TIMES = { startTime: "08:30", endTime: "12:30" };

/**
 * **What the add panel holds while a departure is being written** — the disclosure, the controlled
 * selects, the two facts both depths share, the tide line and the weekday pattern (`AddPanel` draws
 * them).
 */
export function useAddPanel({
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
}: {
  locale: string;
  addDraft: FormDraftProps["draft"];
  loadPattern?: (dateIso: string) => Promise<BuilderPattern | null>;
  loadTideWindow?: (input: BuilderTideWindowInput) => Promise<string | null>;
  dateIso: string;
  options: BuilderOptions | null;
  initialCourse: BuilderInitialCourse | null;
  initialSite?: BuilderInitialSite | null;
  requestPlan?: BuilderRequestPlan | null;
  startExpanded: boolean;
}) {
  // Controlled, unlike every other select here: the catalogue arrives on its own
  // fetch, so an uncontrolled preselection from `?course=` would be reconciled
  // away the moment the real options replaced the stand-in row below.
  const [courseId, setCourseId] = useState(initialCourse?.id ?? "");

  // **What this shop actually runs, in the order the select offers it.** Boat is not assumed:
  // a shore-and-pool operation must not be able to put a departure on a hull it has told us it does
  // not have, and its form should open on the mode it does run rather than on one it has to change
  // away from every time.
  const offeredModes: DiveMode[] = useMemo(() => {
    if (!options) return ["boat"];
    const modes: (DiveMode | null)[] = [
      options.hasBoatDiving ? "boat" : null,
      options.hasShoreDiving ? "shore" : null,
      options.hasPoolDiving ? "pool" : null,
    ];
    return modes.filter((mode) => mode !== null);
  }, [options]);
  const [chosenMode, setDiveMode] = useState<DiveMode | null>(null);
  const diveMode: DiveMode =
    chosenMode && offeredModes.includes(chosenMode) ? chosenMode : (offeredModes[0] ?? "boat");
  const [selectedBoatId, setSelectedBoatId] = useState<string>("");
  const [capacity, setCapacity] = useState<number>(requestPlan?.suggestedCapacity ?? 12);

  const [dives, changeDives] = useReducer(
    diveDraftReducer,
    { startExpanded, siteId: initialSite?.id ?? "" },
    openingDiveDraft,
  );
  /** When it leaves, mirrored so the repeat fieldset can seed its weekday and the tide its hour. */
  const [start, setStart] = useState({ date: dateIso, time: OPENING_TIMES.startTime });
  const tideLine = useSiteTide({
    loadTideWindow,
    diveSiteId: dives.siteId,
    date: start.date,
    startTime: start.time,
    diveMode,
  });
  const weekday = useWeekdayPattern({
    locale,
    loadPattern,
    dateIso,
    options,
    plain: addDraft === null && !initialCourse && !initialSite && !requestPlan,
    openingMode: offeredModes[0] ?? "boat",
  });

  return {
    expanded: dives.view === "full",
    courseId,
    setCourseId,
    offeredModes,
    diveMode,
    setDiveMode,
    selectedBoatId,
    setSelectedBoatId,
    capacity,
    setCapacity,
    plannedDives: dives.count,
    setPlannedDives: (count: number) => changeDives({ type: "counted", count }),
    diveSiteId: dives.siteId,
    setDiveSiteId: (siteId: string) => changeDives({ type: "sited", siteId }),
    diveSeed: dives.seed,
    toggleExpanded: () => changeDives({ type: "toggled" }),
    startDate: start.date,
    setStartDate: (date: string) => setStart((current) => ({ ...current, date })),
    setStartTime: (time: string) => setStart((current) => ({ ...current, time })),
    tideLine,
    ...weekday,
  };
}

/**
 * **The tide at the chosen site**, one line under the site select (ADR
 * 20260907-noaa-tide-predictions): that select's own description, and dive one's once the form is
 * expanded, so it is set and read the way every field's description is.
 */
function useSiteTide({
  loadTideWindow,
  ...departure
}: BuilderTideWindowInput & {
  loadTideWindow?: (input: BuilderTideWindowInput) => Promise<string | null>;
}) {
  const { diveSiteId, date, startTime, diveMode } = departure;
  const [tide, setTide] = useState<{ diveSiteId: string; line: string | null } | null>(null);
  useNewestAnswer({
    question:
      loadTideWindow && diveSiteId ? [diveSiteId, date, startTime, diveMode].join("|") : null,
    ask: async () => loadTideWindow?.(departure) ?? null,
    onAnswer: (line) => setTide({ diveSiteId, line }),
    onFailure: () => setTide(null),
  });
  return tide?.diveSiteId === diveSiteId ? tide.line : null;
}

/** **The add panel already knows the weekday** (ADR 20260906-before-you-ask, decision 3). */
function useWeekdayPattern({
  locale,
  loadPattern,
  dateIso,
  options,
  plain,
  openingMode,
}: {
  locale: string;
  loadPattern?: (dateIso: string) => Promise<BuilderPattern | null>;
  dateIso: string;
  options: BuilderOptions | null;
  /** Opened with nothing of its own to say: no draft, course, site or request. */
  plain: boolean;
  openingMode: DiveMode;
}) {
  // The form is `FieldGrid as="form"`, which takes no ref; the anchor below is
  // its first child, and `closest("form")` is the form.
  const patternAnchor = useRef<HTMLSpanElement>(null);
  const ownForm = () => patternAnchor.current?.closest("form") ?? null;
  const [fill, changeFill] = useReducer(patternFillReducer, { at: "none" } satisfies PatternFill);
  // A slow pattern must never replace something the desk has started to edit.
  const patternEdited = useRef(false);
  const markPatternEdited = () => {
    patternEdited.current = true;
  };
  useNewestAnswer({
    question: plain && loadPattern ? dateIso : null,
    ask: async () => loadPattern?.(dateIso) ?? null,
    onAnswer: (found) => {
      if (found) changeFill({ type: "found", pattern: found });
    },
  });
  useFillForm({
    anchor: patternAnchor,
    fields: fill.at === "found" && options ? fill.pattern.fields : null,
    unless: () => patternEdited.current,
    onFilled: () => changeFill({ type: "filled" }),
  });
  const pattern = fill.at === "filled" ? fill.pattern : null;
  const startBlank = () => {
    const element = ownForm();
    if (element) {
      applyFormFields(element, {
        ...Object.fromEntries(Object.keys(pattern?.fields ?? {}).map((name) => [name, ""])),
        ...OPENING_TIMES,
        capacity: "12",
        diveMode: openingMode,
        lensId: "",
      });
    }
    changeFill({ type: "blanked" });
  };
  const crew = crewAboard(fill);
  const crewNames = cachedListFormat(locale, { style: "long", type: "conjunction" }).format(
    crew.map((member) => member.name),
  );

  return {
    patternAnchor,
    pattern,
    markPatternEdited,
    crew,
    removeCrew: (id: string) => changeFill({ type: "crewRemoved", id }),
    startBlank,
    crewNames,
  };
}
