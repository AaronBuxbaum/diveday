import type { Metadata } from "next";
import Link from "next/link";
import { connection } from "next/server";
import { DeadLink } from "@/components/DeadLink";
import { Wordmark } from "@/components/Logo";
import { PrintButton } from "@/components/PrintButton";
import { PaperSheet } from "@/components/paper/PaperSheet";
import { buttonClass } from "@/components/ui/button";
import { FIGURE_INLINE_CLASS, SUB_TITLE_CLASS } from "@/components/ui/typography";
import { getDb } from "@/db/client";
import { readBoatList } from "@/features/groups/group-list";
import { diverTranslator } from "@/i18n/messages";
import { requestLocale } from "@/i18n/request";
import { PACKET_PAPER, printSheetPageRule } from "@/lib/platform/print-sheets";
import { formatCalendarDate } from "@/lib/time/calendar-date";
import { nowDate } from "@/lib/time/clock";
import { formatDateTimeTz } from "@/lib/time/format";
import { BOAT_COLUMNS, boatColumnTitle, boatListCells } from "./boat-list-cells";

export const metadata: Metadata = {
  title: "Group list for the boat — DiveDay",
  robots: { index: false, follow: false },
  referrer: "no-referrer",
};

export const instant = true;

/**
 * **The list a trip leader sends the boat** (glossary, "Group list"): the
 * figures a crew plans from, then every diver with their card, nitrox, last
 * dive, sizes and emergency contact. The page is the sheet, so Print gives
 * the crew the same paper they read on screen.
 *
 * Under the sheet, and only there, the door: one line to a boat that wants
 * every group to arrive like this. It sits outside the sheet so it never
 * prints.
 */
export default async function BoatListPage({ params }: { params: Promise<{ token: string }> }) {
  await connection();
  const { token } = await params;
  const locale = await requestLocale();
  const t = diverTranslator(locale);
  const boat = await readBoatList(await getDb(), token);
  if (!boat) return <DeadLink t={t} next={t("groupList.boat.deadLinkNext")} />;
  const { list, summary, divers } = boat;
  const figures = [
    {
      label: t("groupList.boat.figures.cards"),
      value: `${summary.cardsOnFile} / ${summary.total}`,
    },
    { label: t("groupList.boat.figures.nitrox"), value: summary.nitrox },
    { label: t("groupList.boat.figures.renting"), value: summary.rentingGear },
    { label: t("groupList.boat.figures.lastDive"), value: summary.lastDoveOverAYear },
  ];
  return (
    <main className="mx-auto flex w-full max-w-5xl flex-1 flex-col gap-6 px-4 py-8">
      <div className="flex flex-wrap items-center gap-3">
        <Wordmark href="/" />
        <div className="ms-auto flex flex-wrap gap-2">
          <a
            href={`/boat-list/${token}/csv`}
            download
            className={buttonClass({ variant: "secondary" })}
          >
            {t("groupList.boat.download")}
          </a>
          <PrintButton label={t("groupList.boat.print")} />
        </div>
      </div>

      <div className="paper-sheet-frame">
        <style data-print-sheet="">{printSheetPageRule(PACKET_PAPER)}</style>
        <div>
          <PaperSheet
            paper={PACKET_PAPER}
            band={
              <>
                <span className="font-brand-display text-sm font-bold">{list.name}</span>
                <span className="ms-auto text-sm font-semibold">{t("groupList.boat.band")}</span>
              </>
            }
            foldLeft={t("groupList.boat.asOf", {
              when: formatDateTimeTz(nowDate(), locale, list.timeZone),
            })}
            foldRight={t("groupList.boat.leader", {
              name: list.leaderName,
              email: list.leaderEmail,
            })}
          >
            <h1 className="font-brand-display text-xl leading-tight font-extrabold">
              {list.boatName
                ? t("groupList.boat.titleWithBoat", { boat: list.boatName })
                : t("groupList.boat.title")}
            </h1>
            <p className="mt-1 text-base">
              {[formatCalendarDate(list.tripDate, locale), list.place].join(" · ")}
            </p>
            <p className="mt-1 text-base font-semibold" data-testid="boat-divers-count">
              {t("groupList.boat.count", { divers: summary.total })}
            </p>
            <p className="mt-1 text-sm text-muted">{t("groupList.boat.selfReported")}</p>
            <dl className="mt-4 grid grid-cols-2 gap-3 border-t border-border pt-3 sm:grid-cols-4">
              {figures.map((figure) => (
                <div key={figure.label}>
                  <dt className="text-xs font-medium text-muted">{figure.label}</dt>
                  <dd className={FIGURE_INLINE_CLASS}>{figure.value}</dd>
                </div>
              ))}
            </dl>
            {divers.length === 0 ? (
              <p className="mt-5 border-t border-border pt-3">{t("groupList.boat.empty")}</p>
            ) : (
              <div className="mt-5 overflow-x-auto border-t border-border pt-3">
                <table className="w-full border-collapse text-start text-sm">
                  <thead>
                    <tr className="border-b border-border">
                      {BOAT_COLUMNS.map((column) => (
                        <th
                          key={column}
                          scope="col"
                          className="py-2 pe-3 align-bottom font-semibold"
                        >
                          {boatColumnTitle(t, column)}
                        </th>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    {divers.map((diver) => {
                      const cells = boatListCells(diver, t, locale);
                      return (
                        <tr
                          key={diver.id}
                          className="border-b border-border align-top"
                          data-testid="boat-diver-row"
                        >
                          {BOAT_COLUMNS.map((column) =>
                            column === "name" ? (
                              <th key={column} scope="row" className="py-2 pe-3 font-semibold">
                                {cells.name}
                              </th>
                            ) : (
                              <td key={column} className="py-2 pe-3">
                                {cells[column]}
                              </td>
                            ),
                          )}
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}
          </PaperSheet>
        </div>
      </div>

      <aside className="mx-auto mt-6 flex max-w-md flex-col items-center gap-2 text-center">
        <h2 className={SUB_TITLE_CLASS}>{t("groupList.boat.doorTitle")}</h2>
        <p className="text-muted">{t("groupList.boat.doorBody")}</p>
        <Link href="/?from=group-list" className="font-semibold text-primary underline">
          {t("groupList.boat.doorLink")}
        </Link>
      </aside>
    </main>
  );
}
