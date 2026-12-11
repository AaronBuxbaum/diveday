/**
 * What the schedule board reads off its URL. Kept beside the page rather than
 * inline in its signature, so the route file stays a page.
 */
export type BoardSearchParams = {
  view?: string;
  day?: string;
  after?: string;
  builder?: string;
  count?: string; // the number a builder notice names (`builderNoticeMessage`)
  /** The shop-local day a builder notice names: a series' first week in the yard. */
  on?: string;
  /** The departure just created, named so the notice can say which. */
  created?: string;
  /** Short-lived signed marker for a real move result, removed after the notice is read. */
  result?: string;
  /** The reschedule notice a move held, and how many seats it tells. */
  held?: string;
  tell?: string;
  /** How many dates a repeating submission put up. */
  series?: string;
  /** Arrive with the add panel open: `1` quick, `full` already expanded. */
  add?: string;
  /** Pre-dates the add panel — the day a link meant, e.g. "another Saturday". */
  date?: string;
  /** Opens the add panel pointed at a course (the catalogue's own control). */
  course?: string;
  /** Comma-separated request ids carried from the Requests planning link. */
  requests?: string;
  /** The full departure whose wait list the new departure takes (its demand banner's add). */
  carryFrom?: string;
  /** Opens the add panel pointed at a dive site (the library's own control). */
  site?: string;
  /**
   * Which week the desktop grid draws, as any date inside it — normalised
   * to that week's Monday (`src/lib/crew-and-boats/week-board.ts`). Deliberately separate
   * from the stream's `after` cursor: the grid is a second *reading*
   * of the same departures, not a second stream, and the two never mix.
   * Slice 9e's staffing week reads the same parameter.
   */
  week?: string;
};

export const ADD_PANEL_PARAMS = [
  "add",
  "date",
  "course",
  "requests",
  "site",
  "carryFrom",
] as const satisfies readonly (keyof BoardSearchParams)[];

/** Result-only parameters are consumed by the board notice and scrubbed afterward. */
const BOARD_RESULT_PARAMS = ["builder", "count", "created", "on", "result", "series"] as const;

export function clearBoardResultParams(url: URL): URL {
  for (const key of BOARD_RESULT_PARAMS) url.searchParams.delete(key);
  return url;
}
