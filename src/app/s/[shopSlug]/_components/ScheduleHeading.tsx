import { PAGE_TITLE_CLASS } from "@/components/ui/typography";
import type { shopBySlugCached } from "@/features/platform/shops-cached";
import type { DiverTranslator } from "@/i18n/messages";
import { formatTime } from "@/lib/time/format";
import { NextBoatCard } from "./NextBoatCard";
import { OffSeasonPanel } from "./OffSeasonPanel";
import type { ScheduleBoard } from "./schedule-board";
import { seatPriceLabel } from "./schedule-rows";
import { scheduleSeatState, scheduleTripHref } from "./schedule-view";

type Shop = NonNullable<Awaited<ReturnType<typeof shopBySlugCached>>>;

/** The page's title, and the off-season line or the next boat under it. */
export function ScheduleHeading({
  board,
  shop,
  locale,
  t,
}: {
  board: ScheduleBoard;
  shop: Shop;
  locale: string;
  t: DiverTranslator;
}) {
  const { filteredView, firstSkippedBoat, nextBoat, quiet, quietLine, skippedBoats, zoneLine } =
    board;
  return (
    <header>
      <h1 className={`font-brand-display ${PAGE_TITLE_CLASS}`}>{t("schedule.title")}</h1>
      {zoneLine ? <p className="mt-2 max-w-xl text-sm text-muted">{zoneLine}</p> : null}

      {quiet.quiet || nextBoat ? (
        <div className="mt-4 max-w-xl space-y-4">
          {quiet.quiet ? (
            <OffSeasonPanel heading={t("schedule.offSeason.heading")} line={quietLine} />
          ) : null}
          {nextBoat ? (
            <NextBoatCard
              href={`${scheduleTripHref(shop.slug, nextBoat.id, board.partySize)}#book`}
              when={board.whenWord(nextBoat.startsAt)}
              time={formatTime(nextBoat.startsAt, locale, shop.timezone)}
              title={nextBoat.title}
              description={nextBoat.description}
              spots={scheduleSeatState(t, nextBoat).text}
              price={seatPriceLabel(nextBoat, board.currency, locale)}
              skipped={skippedBoats}
              firstSkippedTime={
                firstSkippedBoat
                  ? formatTime(firstSkippedBoat.startsAt, locale, shop.timezone)
                  : undefined
              }
              filtered={filteredView}
              flat={board.nextBoatFlat}
              t={t}
            />
          ) : null}
        </div>
      ) : null}
    </header>
  );
}
