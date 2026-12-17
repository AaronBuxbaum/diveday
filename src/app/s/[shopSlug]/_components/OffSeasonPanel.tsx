import { SectionCard } from "@/components/ui/card";
import type { OffSeason } from "@/features/trips/off-season";
import type { DiverTranslator } from "@/i18n/messages";
import { formatCalendarDate } from "@/lib/time/calendar-date";
import { formatShortDate } from "@/lib/time/format";

/** The one sentence the card is allowed, already zoned and already worded. */
export function offSeasonLine(
  t: DiverTranslator,
  quiet: Pick<OffSeason, "opensAt" | "reopensOn">,
  locale: string,
  timeZone: string,
): string | null {
  if (quiet.opensAt) {
    return t("schedule.offSeason.back", { date: formatShortDate(quiet.opensAt, locale, timeZone) });
  }
  if (quiet.reopensOn) {
    return t("schedule.offSeason.back", { date: formatCalendarDate(quiet.reopensOn, locale) });
  }
  return null;
}

/** **The off-season, said out loud** (N-45). */
export function OffSeasonPanel({
  heading,
  line,
}: {
  heading: string;
  /** "We're back out Mar 14." — already worded, already zoned, or null. */
  line: string | null;
}) {
  return (
    // No width and no margin of its own: the identity band's row owns both.
    <SectionCard as="section" title={heading} className="h-full">
      {line ? <p className="text-sm text-muted">{line}</p> : null}
    </SectionCard>
  );
}
