import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { useCallback, useRef, useState } from "react";
import { ADD_PANEL_PARAMS } from "./board-search-params";
import type { ScheduleBuilderContext } from "./ScheduleBuilder";
import type { BuilderWeek, RowActionKind, WeekDeparture } from "./WeekBoard";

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
export type PanelTrip = {
  id: string;
  title: string;
  dateIso: string;
  startTime: string;
  dayCount: number;
};

/** Which one of the board's panels is open: the add panel, a row's menu, or a row's act. */
export function useBoardPanels(
  openAdd: ScheduleBuilderContext["openAdd"],
  week: BuilderWeek | null | undefined,
) {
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
    kind: RowActionKind;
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
    (kind: RowActionKind, tripId: string) => {
      setOpen(`${kind}:${tripId}`);
    },
    [setOpen],
  );
  const closeRowMenu = useCallback(() => {
    setOpen((current) => (current?.startsWith("menu:") ? null : current));
  }, [setOpen]);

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

  return {
    open,
    sharedPanel,
    toggle,
    chooseRowAction,
    closeRowMenu,
    registerToggle,
    closePanel,
    cancelTopAdd,
  };
}
