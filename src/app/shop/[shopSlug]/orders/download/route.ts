import { listSeatPaymentsForExport } from "@/db/money/seat-payments";
import { listOrderLinesForExport, ORDER_EXPORT_MAX_LINES } from "@/features/money/order-export";
import { ordersCsv } from "@/features/money/orders-file";
import { staffShopRoute } from "@/features/platform/staff-shop-route";
import { exportDateStamp } from "@/lib/records/export";
import { nowDate } from "@/lib/time/clock";
import { orderIndexFilter } from "../order-index-filter";

/** CSV export uses the index filter and includes every matching page. */
export const GET = staffShopRoute({
  allow: "viewShopReports",
  refusal: "Order exports are limited to the shop's owner or manager.",
  run: async ({ request, db, shop }) => {
    const now = nowDate();
    const search = new URL(request.url).searchParams;
    const { filter } = orderIndexFilter(
      {
        status: search.get("status") ?? undefined,
        personId: search.get("personId") ?? undefined,
        q: search.get("q") ?? undefined,
        tripId: search.get("tripId") ?? undefined,
        seats: search.get("seats") ?? undefined,
        from: search.get("from") ?? undefined,
        to: search.get("to") ?? undefined,
        range: search.get("range") ?? undefined,
      },
      shop.timezone,
      now,
    );
    // Include online seat payments under the same filter.
    const [lines, seats] = await Promise.all([
      listOrderLinesForExport(db, shop.id, filter),
      listSeatPaymentsForExport(db, shop.id, filter, ORDER_EXPORT_MAX_LINES),
    ]);
    const fileName = `diveday-orders-${shop.slug}-${exportDateStamp(now, shop.timezone)}.csv`;
    return new Response(ordersCsv(lines, seats, shop.timezone), {
      headers: {
        "Content-Type": "text/csv; charset=utf-8",
        "Content-Disposition": `attachment; filename="${fileName}"`,
        "Cache-Control": "no-store",
      },
    });
  },
});
