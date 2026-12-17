import type { CrewReading } from "@/features/day/today";
import type { StaffTranslator } from "@/i18n/staff-messages";
import { formatMoneyScanned, monthNames } from "@/lib/time/format";

/**
 * The reader's share of the week's paid tips on boats they crewed (`crewTipShare`): the crew seeing
 * the shop pass
 * tips on. A plain line, never coral. The only shop money shown below the
 * money gate, and not precedent for more (H-20261015-crew-see-tips-on). Zero renders nothing.
 */
function CrewTipsLine({
  cents,
  currency,
  locale,
  t,
}: {
  cents: number;
  currency: string;
  locale: string;
  t: StaffTranslator;
}) {
  if (cents <= 0) return null;
  return (
    <p className="text-sm text-muted tabular-nums">
      {t("shopHome.spine.crewTips", { amount: formatMoneyScanned(cents, currency, locale) })}
    </p>
  );
}

/**
 * **The reader's month on the boats**: "October: 14 boats · 26 dives · 31 hours on the water."
 * Their own working record, counted from the departures they crewed (`crewMonth`).
 */
function CrewMonthLine({
  season,
  locale,
  t,
}: {
  season: { boats: number; dives: number; minutes: number; month: number } | null;
  locale: string;
  t: StaffTranslator;
}) {
  if (!season) return null;
  return (
    <p className="text-sm text-muted tabular-nums">
      {t("shopHome.spine.crewMonth", {
        month: monthNames(locale)[season.month - 1] ?? "",
        boats: season.boats,
        dives: season.dives,
        hours: Math.round(season.minutes / 60),
      })}
    </p>
  );
}

/**
 * **A diver said thanks**: the line a diver left under their review for this reader, in the diver's
 * words and without their name.
 */
function CrewThanksLines({ thanks, t }: { thanks: CrewReading["thanks"]; t: StaffTranslator }) {
  return (
    <>
      {thanks.map((line) => (
        <p key={`${line.startsAt.toISOString()}-${line.text}`} className="text-sm text-muted">
          {line.text
            ? t("shopHome.spine.crewThanks", { words: line.text, trip: line.tripTitle })
            : t("shopHome.spine.crewThanksBare", { trip: line.tripTitle })}
        </p>
      ))}
    </>
  );
}

/** All the crew lines, in the spine's order: the week's tips, thanks, then the month. */
export function CrewLines({
  crew,
  currency,
  locale,
  t,
}: {
  crew: CrewReading;
  currency: string;
  locale: string;
  t: StaffTranslator;
}) {
  if (crew.tipsCents <= 0 && crew.thanks.length === 0 && !crew.month) return null;
  return (
    <div className="space-y-1">
      <CrewTipsLine cents={crew.tipsCents} currency={currency} locale={locale} t={t} />
      <CrewThanksLines thanks={crew.thanks} t={t} />
      <CrewMonthLine season={crew.month} locale={locale} t={t} />
    </div>
  );
}
