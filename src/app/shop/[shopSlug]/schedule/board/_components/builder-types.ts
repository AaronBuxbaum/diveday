import type { FormDraftActions } from "@/components/FormDraft";

/**
 * **The schedule builder's shapes** — what the board page hands `ScheduleBuilder`, and what its add
 * panel (`AddPanel`) reads.
 */
type BuilderOption = { id: string; title: string };

/** What the add panel sends to ask about the tide at a chosen site. */
export type BuilderTideWindowInput = {
  diveSiteId: string;
  /** `YYYY-MM-DD`, the shop's own calendar. */
  date: string;
  /** `HH:MM` as the forgiving time box canonicalised it; anything else answers null. */
  startTime: string;
  diveMode: string;
};
export type BuilderCourseOption = BuilderOption & { agency: string; priceLabel: string | null };
type BuilderBoatOption = { id: string; name: string; capacity: number };

/**
 * What the add-a-departure panel's two selects offer. Fetched when the panel
 * opens (`loadOptions` below) rather than serialized into this component's
 * props on every board render: a shop's whole course catalogue and every dive
 * site it dives, shipped to a browser for two controls behind a closed panel.
 */
/** The three kinds of departure a shop can run, in the order the select offers them. */
export type { DiveMode } from "@/lib/sites/diver-planning";

export type BuilderOptions = {
  courses: BuilderCourseOption[];
  diveSites: BuilderOption[];
  boats?: BuilderBoatOption[];
  /** The shop's trip tags (ADR 20260904-reef-all-the-way-down). */
  lenses?: BuilderOption[];
  hasBoatDiving?: boolean;
  hasShoreDiving?: boolean;
  hasPoolDiving?: boolean;
};

/**
 * Everything the price box needs that is neither copy nor a value — all of it derived server-side
 * from the shop's currency and the reader's locale, since a Client Component may format neither.
 */
export type BuilderPriceInput = {
  /** `step`, from the currency's fraction digits: "1" for a zero-decimal one. */
  step: string;
  /** The largest figure the box accepts, in the shop's major units. */
  max: number;
  /** Zero, formatted for the shop's currency — the box's placeholder. */
  placeholder: string;
  defaults?: {
    deposit: number | string;
    cancellation: number | string;
    minimum: number | string;
    lensId: string;
  };
};

export type BuilderActions = {
  add: (formData: FormData) => void | Promise<void>;
  move: (formData: FormData) => void | Promise<void>;
  duplicate: (formData: FormData) => void | Promise<void>;
  remove: (formData: FormData) => void | Promise<void>;
  /** The add panel's draft, kept and discarded (ADR 20260906-before-you-ask, decision 3). */
  draft: FormDraftActions;
};

/**
 * A course the panel opens already pointed at, handed over by the staff course catalogue's
 * "schedule a session" control (`?course=<id>` on the board).
 */
export type BuilderInitialCourse = {
  id: string;
  title: string;
  /** The admission line the old full form showed under the select, pre-resolved. */
  requirement: string;
  /** The catalog total, if the course owns pricing. */
  priceLabel?: string | null;
};

export type BuilderInitialSite = {
  id: string;
  name: string;
};

/** Interest context handed from Requests to the one trip-creation form. */
export type BuilderRequestPlan = {
  estimatedDivers: number;
  suggestedCapacity: number;
  /** Divemasters these leads want at the shop's target, and the target itself. */
  suggestedDivemasters: number;
  diversPerDivemaster: number;
  suggestedBoatName?: string | null;
  exceedsKnownBoats?: boolean;
  requests: Array<{
    id: string;
    name: string;
    subject: string;
    divers: number;
    /** A private charter's whole-boat quote, worded; null when none was sent. */
    quote: string | null;
  }>;
};

/**
 * What the shop ran on this weekday over the last six weeks, shaped for the add panel's own
 * controls (ADR 20260906-before-you-ask, decision 3).
 */
export type BuilderPattern = {
  /** 0 = Sunday, as `BuilderMoreOptions.weekdayNames` is indexed. */
  weekday: number;
  sampledDays: number;
  /** Field name → the string its control would hold; a field the days disagreed on is absent. */
  fields: Record<string, string>;
  /** The people aboard on most of those days, most frequent first. */
  crew: Array<{ id: string; name: string }>;
  /** A second departure most of those days also carried, offered as one row. */
  alsoUsual: { startTime: string; timeLabel: string; title: string | null; days: number } | null;
};

/** Everything the panel needs that only matters once "More options" is open. */
export type BuilderMoreOptions = {
  /**
   * The seven weekday names, Sunday first, spelled for the request locale — the repeat fieldset's
   * day picker.
   */
  weekdayNames: string[];
  /** Meeting-day bounds for a multi-day departure (src/lib/trips/trip-days.ts). */
  minDays: number;
  maxDays: number;
};

/** One day the divers asked for, and the act that answers it. */
export type WeekAsk = {
  dateIso: string;
  /** "Wed, Sep 2 · four people" — the date and the heads, already pluralised. */
  lead: string;
  /** Who asked, in the reader's own list grammar. */
  who: string;
  /** The builder, opened on that day with these leads carried forward. */
  href: string;
};
