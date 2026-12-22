import { connection, type NextRequest, NextResponse } from "next/server";
import { getDb } from "@/db/client";
import { diveSpecialty } from "@/db/schema";
import { listShopsForSitemap } from "@/db/shop-setup/shops";
import { publicRoute } from "@/features/platform/public-route";
import { renderLlmsTxt } from "@/features/public-site/llms-txt";
import { publicAppUrl } from "@/lib/messages/notifications";

/**
 * `/llms.txt` — the site-level overview an agent reads first. `connection()` before the read: the
 * shop list is live data, and a prerendered copy would list whoever was signed up at the last
 * deploy.
 */
export const GET = publicRoute({
  openBecause: "an agent reads it first, and it lists only shops that chose to be found",
  run: async (request: NextRequest) => {
    await connection();
    const origin = publicAppUrl() ?? new URL(request.url).origin;
    const shops = await listShopsForSitemap(await getDb());
    return new NextResponse(
      renderLlmsTxt({ origin, shops, specialtyCodes: diveSpecialty.enumValues }),
      {
        headers: {
          "Content-Type": "text/plain; charset=utf-8",
          "Cache-Control": "public, max-age=3600",
        },
      },
    );
  },
});
