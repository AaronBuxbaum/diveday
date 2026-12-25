/**
 * The heading ramps, named once (ADR 20260827-clearwater-surface-language); `pnpm check:repo styles`
 * refuses a new spelling. The app ramp is page → section → item, with `SHELL_TITLE_CLASS` for pages
 * reached from a link; the reading ramp (marketing, legal) wraps at display size, so its rungs
 * carry their own wrap rule and a call site adds none (`typography.test.ts`). A leaf module with no
 * imports, so a Client Component can read it.
 */

/**
 * 40px bold (ADR 20260901-diveday-reimagined); the 44px line box matches `<ShopPageHeader pending>`.
 * `min(…, 12vw)` keeps enlarged text from breaking a word past a phone's width.
 */
export const PAGE_TITLE_CLASS =
  "text-[min(2.5rem,12vw)] leading-[1.1] font-bold tracking-[-0.02em] text-balance";

/** The shop home's greeting, one step up, on the same 44px line box. */
export const GREETING_TITLE_CLASS =
  "text-[2.75rem] leading-none font-bold tracking-[-0.028em] text-balance";

/** Every page a person arrives at from a link, and the staff documents (ADR 20260827-the-divers-thread). */
export const SHELL_TITLE_CLASS = "text-3xl font-bold tracking-tight";

/** A marketing hero, stepped up at `sm:` by each page. */
export const DISPLAY_TITLE_CLASS = "text-4xl font-semibold tracking-[-0.045em] text-balance";

export const BANNER_TITLE_CLASS = "text-3xl font-semibold tracking-[-0.035em] text-balance";

/** The reading ramp's lead; a staff page never reaches for it (`pnpm check:repo styles`). */
export const LEAD_TITLE_CLASS = "text-2xl font-semibold tracking-tight";

export const SUB_TITLE_CLASS = "text-xl font-semibold tracking-tight text-pretty";

/** The section heading, 24px everywhere, whatever its container or tone. */
export const SECTION_TITLE_CLASS = "text-2xl font-semibold tracking-tight";

/** A named thing inside a section; never an `<h2>` (`pnpm check:repo styles`). */
export const ITEM_TITLE_CLASS = "text-lg font-semibold";

export const FIGURE_LARGE_CLASS = "text-3xl font-semibold tracking-tight tabular-nums";

export const FIGURE_CLASS = "text-2xl font-semibold tabular-nums";

export const FIGURE_INLINE_CLASS = "text-lg font-semibold tabular-nums";

/**
 * The number inside a dial: its own rung, since Tailwind emits `font-bold` and `font-semibold` in
 * source order and a call-site override is a coin flip.
 */
export const FIGURE_DIAL_CLASS = "text-2xl leading-none font-bold tabular-nums";

/** The reading ramp's 14px small-caps eyebrow; `LegalDocument.test.tsx` refuses a hand copy. */
export const MARKETING_EYEBROW_CLASS =
  "text-sm font-semibold tracking-widest text-primary uppercase";

export const FEE_TOTAL_CLASS = "text-lg font-semibold tracking-tight tabular-nums sm:text-3xl";

export const CALENDAR_DATE_CLASS = "text-lg font-semibold tabular-nums";

export const SHOP_WORDMARK_CLASS = "text-lg font-semibold tracking-tight";

export const DECK_LABEL_CLASS = "text-lg font-semibold";

export const BOARD_TITLE_CLASS = "text-4xl leading-tight font-bold sm:text-5xl 2xl:text-6xl";
export const BOARD_CLOCK_CLASS = "text-3xl font-bold sm:text-4xl 2xl:text-5xl";
export const BOARD_BOAT_CLASS = "text-3xl leading-tight font-bold sm:text-4xl 2xl:text-5xl";
export const BOARD_EMPTY_CLASS = "text-3xl font-bold sm:text-4xl";
export const BOARD_NOTICE_CLASS = "text-xl font-bold sm:text-2xl";
export const BOARD_SHOP_CLASS = "text-lg font-bold sm:text-xl 2xl:text-2xl";
