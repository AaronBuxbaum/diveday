import type { Metadata } from "next";
import { connection } from "next/server";
import { DeadLink } from "@/components/DeadLink";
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
 * **The Dock Board** (glossary): today's boats on a screen in the shop, opened
 * once from a link the owner makes in Settings. Read by anyone in the lobby,
 * so it carries a first name and last initial and one mark per person, never
 * a reason (Aaron's call). Boat mode's palette, for a room with sun in it.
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
            {/* diveday:allow-type-ramp: a lobby screen read from across the room */}
            <p className="text-lg font-bold sm:text-xl 2xl:text-2xl">{board.shop.name}</p>
            {/* diveday:allow-type-ramp: a lobby screen read from across the room */}
            <h1 className="text-4xl leading-tight font-bold sm:text-5xl 2xl:text-6xl">
              {t("dockBoard.title")}
            </h1>
          </div>
          <p className="text-end tabular-nums">
            <span className="block text-lg sm:text-xl 2xl:text-2xl">
              {formatWeekday(now, locale, timeZone)}
            </span>
            {/* diveday:allow-type-ramp: the clock on the wall, read from the door */}
            <span className="block text-3xl font-bold sm:text-4xl 2xl:text-5xl">
              {formatTimeTz(now, locale, timeZone)}
            </span>
          </p>
        </div>
      </header>
      <main className="mx-auto max-w-[110rem] px-4 pb-12 sm:px-8 lg:px-12">
        {board.departures.length === 0 ? (
          // diveday:allow-type-ramp: a lobby screen read from across the room
          <p className="py-24 text-center text-3xl font-bold sm:text-4xl">
            {t("dockBoard.noneToday")}
          </p>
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
