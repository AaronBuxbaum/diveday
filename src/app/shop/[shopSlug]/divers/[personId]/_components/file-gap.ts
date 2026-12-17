import type { DiverStatusRow } from "@/features/people/diver-status";
import type { StaffTranslator } from "@/i18n/staff-messages";
import { formatShortDate, formatTime } from "@/lib/time/format";
import { statusRowText } from "./DiverStatusLedger";

/** What a file row wears when the status has a gap for its kind. */
export type FileGap = {
  tone: "warning" | "danger";
  detail?: string;
  /** A gap that keeps the diver off a departure opens its door on arrival. */
  open: boolean;
};

/** **A status row, said by the file row for its kind** (`splitDiverStatus`). */
export function fileGap(
  row: DiverStatusRow | undefined,
  {
    t,
    locale,
    timezone,
    factSaysIt,
    says,
  }: {
    t: StaffTranslator;
    locale: string;
    timezone: string;
    factSaysIt: boolean;
    /**
     * The row's own short sentence, in place of the status row's full one,
     * for a group that spells the reasons out behind its door instead.
     */
    says?: string;
  },
): FileGap | undefined {
  if (!row) return undefined;
  const sentence = factSaysIt ? null : (says ?? statusRowText(t, row));
  const departure = row.tripContext
    ? // A danger gap is a consequence, not a deadline: a physician's "no"
      // will not clear before Friday, and "Needed for" would suggest it might.
      t(row.tone === "danger" ? "divers.file.cantBoard" : "divers.file.neededFor", {
        when: `${formatShortDate(row.tripContext.startsAt, locale, timezone)} · ${formatTime(
          row.tripContext.startsAt,
          locale,
          timezone,
        )}`,
      })
    : null;
  const detail = [sentence, departure].filter(Boolean).join(" ");
  return { tone: row.tone, detail: detail || undefined, open: row.tone === "danger" };
}
