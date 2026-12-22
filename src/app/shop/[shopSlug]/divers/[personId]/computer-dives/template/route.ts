import { staffShopRoute } from "@/features/platform/staff-shop-route";
import { COMPUTER_CSV_TEMPLATE } from "@/lib/after-the-dive/computer-import";

export const GET = staffShopRoute({
  run: async ({ shop }) => {
    if (!shop.computerDivesEnabled) return new Response(null, { status: 404 });
    return new Response(COMPUTER_CSV_TEMPLATE, {
      headers: {
        "Content-Type": "text/csv; charset=utf-8",
        "Content-Disposition": "attachment; filename=computer-dives-template.csv",
        "Cache-Control": "private, no-store",
      },
    });
  },
});
