/** **The week board's geometry, for the board and its loading skeleton alike**. */

/** A day: the rail its label stands in, and the column its departures fill. */
export const WEEK_DAY_GRID_CLASS =
  "grid grid-cols-[4.5rem_minmax(0,1fr)] items-start gap-x-3 py-2 sm:gap-x-5";

/** A departure's box on a day: its lines, 8px in from the row's fill on every side. */
export const WEEK_ROW_BOX_CLASS = "flex items-start gap-2.5 rounded-lg px-2 py-2 sm:gap-3";

/**
 * **An empty day's "No boats": the same 32px first line, 8px down**, where the rail's weekday and a
 * departure's time sit.
 */
export const WEEK_EMPTY_DAY_CLASS = "my-2 flex min-h-8 items-center justify-between gap-3 px-2";
