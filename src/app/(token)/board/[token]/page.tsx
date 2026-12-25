import type { Metadata } from "next";
import { connection } from "next/server";
import { DeadLink } from "@/components/DeadLink";
import {
  BOARD_CLOCK_CLASS,
  BOARD_EMPTY_CLASS,
  BOARD_SHOP_CLASS,
  BOARD_TITLE_CLASS,
} from "@/components/ui/typography";
import { getDb } from "@/db/client";
import { openDockBoard, readDockBoard } from "@/features/boarding/dock-board";
import { diverTranslator } from "@/i18n/messages";
import { requestLocale } from "@/i18n/request";
import { nowDate } from "@/lib/time/clock";
import { formatTime, formatTimeTz, formatWeekday } from "@/lib/time/format";
import { BoardAwake } from "./_components/BoardAwake";
import { BoardDepartureRow } from "./_components/BoardDepartureRow";

export const metadata: Metadata = {
  title: "Dock Board — DiveDay",
  robots: { index: false, follow: false },
};

export const instant = true;

/**
 * **The Dock Board** (glossary): today's boats on a screen in the shop, opened once from a link the
 * owner makes in Settings.
 */
export default async function DockBoardPage({ params }: { params: Promise<{ token: string }> }) {
  await connection();
  const { token } = await params;
  const db = await getDb();
  const now = nowDate();
  const shopId = await openDockBoard(db, { token, now });
  const board = shopId ? await readDockBoard(db, { shopId, now }) : null;
  if (!board) return <DeadLink t={diverTranslator(await requestLocale())} diveDayDoor={false} />;
  const locale = await requestLocale(board.shop.defaultLocale);
  const t = diverTranslator(locale);
  const timeZone = board.shop.timezone;

  return (
    <div className="boat-mode min-h-dvh">
      <BoardAwake
        renderedAt={now.getTime()}
        stale={t("dockBoard.stale", { time: formatTime(now, locale, timeZone) })}
      />
      <header className="bg-primary text-primary-foreground">
        <div className="mx-auto flex max-w-[110rem] flex-wrap items-end justify-between gap-x-8 gap-y-2 px-4 py-5 sm:px-8 lg:px-12 lg:py-8">
          <div>
            <p className={BOARD_SHOP_CLASS}>{board.shop.name}</p>
            <h1 className={BOARD_TITLE_CLASS}>{t("dockBoard.title")}</h1>
          </div>
          <p className="text-end tabular-nums">
            <span className="block text-lg sm:text-xl 2xl:text-2xl">
              {formatWeekday(now, locale, timeZone)}
            </span>
            <span className={`block ${BOARD_CLOCK_CLASS}`}>
              {formatTimeTz(now, locale, timeZone)}
            </span>
          </p>
        </div>
      </header>
      <main className="mx-auto max-w-[110rem] px-4 pb-12 sm:px-8 lg:px-12">
        {board.departures.length === 0 ? (
          <p className={`py-24 text-center ${BOARD_EMPTY_CLASS}`}>{t("dockBoard.noneToday")}</p>
        ) : (
          <ol>
            {board.departures.map((departure) => (
              <BoardDepartureRow
                key={departure.id}
                departure={departure}
                t={t}
                locale={locale}
                timeZone={timeZone}
              />
            ))}
          </ol>
        )}
      </main>
    </div>
  );
}
