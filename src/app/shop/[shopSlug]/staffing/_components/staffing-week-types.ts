export type StaffingWeekLinks = {
  rangeLabel: string;
  previousHref: string;
  nextHref: string;
  /** Null while the week on screen is the one the shop is in. */
  thisWeekHref: string | null;
  /** The week's URL up to and including `day=`; the phone calendar's cells append a date. */
  dayHrefPrefix: string;
};
