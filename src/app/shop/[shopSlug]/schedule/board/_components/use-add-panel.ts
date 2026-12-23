import {
  type RefObject,
  useEffect,
  useEffectEvent,
  useMemo,
  useReducer,
  useRef,
  useState,
} from "react";
import { applyFormFields } from "@/components/apply-form-fields";
import type { FormDraftProps } from "@/components/FormDraft";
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
  /** The departure's date, mirrored so the repeat fieldset can seed its weekday. */
  const [startDate, setStartDate] = useState(dateIso);

  /** The quick row's site select: always mounted, so the effect reaches the form through it. */
  const tideAnchor = useRef<HTMLSelectElement>(null);
  const tideLine = useSiteTide({
    loadTideWindow,
    diveSiteId: dives.siteId,
    startDate,
    anchor: tideAnchor,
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
    startDate,
    setStartDate,
    tideLine,
    tideAnchor,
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
  diveSiteId,
  startDate,
  anchor,
}: {
  loadTideWindow?: (input: BuilderTideWindowInput) => Promise<string | null>;
  diveSiteId: string;
  startDate: string;
  anchor: RefObject<HTMLSelectElement | null>;
}) {
  const [tideLine, setTideLine] = useState<string | null>(null);
  // Both server reads in this file arrive as fresh functions on every refresh of the route.
  const canAskTide = loadTideWindow !== undefined;
  const askTide = useEffectEvent((input: BuilderTideWindowInput) =>
    loadTideWindow ? loadTideWindow(input) : Promise.resolve(null),
  );
  // allow-effects: over the limit when the rule was set
  useEffect(() => {
    if (!canAskTide || !diveSiteId) {
      setTideLine(null);
      return;
    }
    const form = anchor.current?.form ?? null;
    let live = true;
    // Typing a time fires `change` per keystroke-committed box, so two asks can be in flight at
    // once and the network decides which lands last.
    let latest = 0;
    const ask = () => {
      const fields = form ? new FormData(form) : null;
      latest += 1;
      const asked = latest;
      void askTide({
        diveSiteId,
        date: startDate,
        startTime: String(fields?.get("startTime") ?? ""),
        diveMode: String(fields?.get("diveMode") ?? "boat"),
      }).then(
        (line) => {
          if (live && asked === latest) setTideLine(line);
        },
        () => {
          if (live && asked === latest) setTideLine(null);
        },
      );
    };
    ask();
    form?.addEventListener("change", ask);
    return () => {
      live = false;
      form?.removeEventListener("change", ask);
    };
  }, [canAskTide, diveSiteId, startDate, anchor]);
  return tideLine;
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
  const askPattern = useEffectEvent((date: string) =>
    loadPattern ? loadPattern(date) : Promise.resolve(null),
  );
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
  const canAskPattern = loadPattern !== undefined;
  // allow-effects: over the limit when the rule was set
  useEffect(() => {
    if (!plain || !canAskPattern) return;
    let live = true;
    void askPattern(dateIso).then((found) => {
      if (live && found) changeFill({ type: "found", pattern: found });
    });
    return () => {
      live = false;
    };
  }, [plain, canAskPattern, dateIso]);
  // allow-effects: over the limit when the rule was set
  useEffect(() => {
    const element = patternAnchor.current?.closest("form");
    if (fill.at !== "found" || !options || !element || patternEdited.current) return;
    applyFormFields(element, fill.pattern.fields);
    changeFill({ type: "filled" });
  }, [fill, options]);
  const pattern = fill.at === "filled" ? fill.pattern : null;
  const startBlank = () => {
    const element = ownForm();
    if (element) {
      applyFormFields(element, {
        ...Object.fromEntries(Object.keys(pattern?.fields ?? {}).map((name) => [name, ""])),
        startTime: "08:30",
        endTime: "12:30",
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
