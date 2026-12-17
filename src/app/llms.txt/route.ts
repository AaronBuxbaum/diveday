import { connection, type NextRequest, NextResponse } from "next/server";
import { getDb } from "@/db/client";
import { diveSpecialty } from "@/db/schema";
import { listShopsForSitemap } from "@/db/shop-setup/shops";
import { renderLlmsTxt } from "@/features/public-site/llms-txt";
import { publicAppUrl } from "@/lib/messages/notifications";

/**
 * `/llms.txt` — the site-level overview an agent reads first. `connection()` before the read: the
 * shop list is live data, and a prerendered copy would list whoever was signed up at the last
 * deploy.
 */
export async function GET(request: NextRequest) {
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
}
