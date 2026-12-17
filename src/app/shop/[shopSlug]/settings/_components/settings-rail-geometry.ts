/**
 * **The settings rail's geometry, owned once** — for the rail (`SettingsRail`) and the skeleton
 * that stands in for it while its reads stream in (`SettingsRailSkeleton`).
 */

/** The rail is compact on narrow screens and a fixed-width sibling from `lg`. */
export const SETTINGS_RAIL_COLUMN_CLASS =
  "device-text-settings-column w-full lg:block lg:w-[264px] lg:shrink-0";

/**
 * The column's sticky box: pinned under the bar at the bar's own height token, no taller than the
 * viewport beside it.
 */
export const SETTINGS_RAIL_FRAME_CLASS =
  "device-text-settings-frame max-h-[60svh] overflow-x-auto overscroll-x-contain border-b border-border bg-background px-4 lg:sticky lg:top-(--chrome-h) lg:max-h-[calc(100svh-var(--chrome-h))] lg:overflow-x-hidden lg:rounded-none lg:border-b-0 lg:px-0 lg:pe-2";

/**
 * What the box holds: a one-line horizontal list on phones, and the groups `space-y-5` apart inside
 * `py-6` at desktop width.
 */
export const SETTINGS_RAIL_CONTENT_CLASS =
  "device-text-settings-content flex w-max items-center gap-1 py-2 lg:block lg:w-auto lg:space-y-5 lg:py-6 lg:pb-28";

/** A group label's gap to its first row. */
export const SETTINGS_RAIL_LABEL_CLASS = "mb-2";

/**
 * A group label's words: a 24px box, the text-xs line's 16px in `py-1`, inset
 * `px-3` onto the rows' text edge. A box of its own because it is what the
 * stuck label fills (`.settings-rail-label > span`, globals.css). Filled
 * always, not only when the scroll-state query says the label is stuck:
 * where that query is missing or late, a stuck label's words printed over
 * the row beneath them. On the rail's own
 * ground (`bg-background` on the frame) the fill shows only over a row.
 */
export const SETTINGS_RAIL_LABEL_WORDS_CLASS = "block bg-background! px-3 py-1";
