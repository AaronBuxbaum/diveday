/**
 * The segmented grammar's parts, shared by `SegmentedControl` (links) and the radio-group choices in
 * forms. A `rounded-inset` track or segment is never spelled at a call site.
 */

const TRACK_WELL = "gap-1 rounded-inset border border-border bg-surface-sunken p-1";

/** A sunken well, block-level `flex` (see `SegmentedControl` for why never `inline-flex`). */
export const segmentedTrackClass = `flex ${TRACK_WELL}`;

/** The wrapped shape, swapped as a class: an inline `display` would beat a caller's `hidden`. */
export const segmentedGridTrackClass = `grid ${TRACK_WELL}`;

/**
 * The track's corner less its 1px + 4px inset, so a segment's curve runs concentric with the track
 * (`segmented.test.ts`). `MENU_PANEL` takes the same inset, so menu rows share it (`menu.test.ts`).
 */
export const SEGMENT_CORNER = "rounded-[calc(var(--radius-inset)-var(--spacing)-1px)]";

export const SEGMENT_RAISED = "bg-surface shadow-sm";

/**
 * One segment's corner and ink, one weight in both states so choosing never reflows. A selected
 * segment draws the pill itself until `SegmentedControl`'s sliding pill has measured.
 */
export function segmentClass({
  selected,
  raised = true,
}: {
  selected: boolean;
  raised?: boolean;
}): string {
  if (!selected)
    return `${SEGMENT_CORNER} font-semibold text-muted hover:bg-surface hover:text-foreground`;
  return `${SEGMENT_CORNER} font-semibold text-primary${raised ? ` ${SEGMENT_RAISED}` : ""}`;
}
