import { SEGMENT_CORNER } from "@/components/ui/segmented";

/**
 * A disclosed menu's panel and rows, never spelled at a call site (`menu.test.ts`). The panel takes
 * the segmented track's inset, so rows take `SEGMENT_CORNER`.
 */
export const MENU_PANEL = "rounded-inset border border-border bg-surface p-1 shadow-lg";

/** One text edge whether or not a row carries a tick: padding, since Sign out's words change as it arms. */
export const MENU_TICK_GUTTER = "ps-8 pe-3";

/** Needs `menuRowClass`'s `relative`. */
export const MENU_TICK = "pointer-events-none absolute inset-y-0 start-3 flex w-3 items-center";

const MENU_ROW_TONES = {
  quiet: "text-muted hover:bg-surface-sunken hover:text-foreground disabled:opacity-60",
  current: "bg-surface-sunken text-foreground",
  /** Sign out asking again: a ring, since a border would shift the words when it arms. */
  armed: "text-danger ring-1 ring-danger/40 ring-inset hover:bg-danger-tint disabled:opacity-60",
  /** A destructive row that opens its own confirm. */
  danger: "text-danger hover:bg-danger-tint disabled:opacity-60",
} as const;

export type MenuRowTone = keyof typeof MENU_ROW_TONES;

/**
 * One 44px menu row on the tick gutter. Not `buttonClass`, whose `rounded-lg` would win over a
 * derived `rounded-[…]` by emission order.
 */
export function menuRowClass(
  tone: MenuRowTone = "quiet",
  { gutter = true }: { gutter?: boolean } = {},
): string {
  return `relative flex min-h-11 w-full cursor-pointer items-center ${gutter ? MENU_TICK_GUTTER : MENU_NO_GUTTER} text-sm font-medium transition-colors disabled:cursor-wait ${SEGMENT_CORNER} ${MENU_ROW_TONES[tone]}`;
}

/** For a menu of acts with no ticks: the gutter's 12px end inset on both sides. */
export const MENU_NO_GUTTER = "px-3";
