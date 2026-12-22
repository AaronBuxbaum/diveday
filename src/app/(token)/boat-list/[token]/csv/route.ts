import { getDb } from "@/db/client";
import { readBoatList } from "@/features/groups/group-list";
import { tokenRoute } from "@/features/platform/token-route";
import { diverTranslator } from "@/i18n/messages";
import { requestLocale } from "@/i18n/request";
import { buildCsv } from "@/lib/platform/csv";
import { RATE_LIMITS } from "@/lib/platform/rate-limit";
import { BOAT_COLUMNS, boatColumnTitle, boatListCells } from "../boat-list-cells";

/**
 * **The boat's list as a CSV**, behind the same link as the page: the columns
 * the page draws, plus each diver's address for a boat that writes to them.
 */
export const GET = tokenRoute({
  throttle: [{ bucket: "boat-list-csv", limit: RATE_LIMITS.capabilityDownload, by: "address" }],
  open: async ({ token }) => readBoatList(await getDb(), token),
  refused: () =>
    new Response("This link has expired.", {
      status: 404,
      headers: { "Cache-Control": "no-store" },
    }),
  run: async ({ opened: boat }) => {
    const locale = await requestLocale();
    const t = diverTranslator(locale);
    const header = [
      ...BOAT_COLUMNS.map((column) => boatColumnTitle(t, column)),
      t("groupList.boat.column.email"),
    ];
    const rows = boat.divers.map((diver) => {
      const cells = boatListCells(diver, t, locale);
      return [...BOAT_COLUMNS.map((column) => cells[column]), cells.email];
    });
    const fileName = `${boat.list.tripDate}-${boat.list.name.replace(/[^\p{L}\p{N}]+/gu, "-").slice(0, 40)}.csv`;
    return new Response(buildCsv(header, rows), {
      headers: {
        "Content-Type": "text/csv; charset=utf-8",
        "Content-Disposition": `attachment; filename="${encodeURIComponent(fileName)}"`,
        "Cache-Control": "no-store",
        "Referrer-Policy": "no-referrer",
      },
    });
  },
});
