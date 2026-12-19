import { NextResponse } from "next/server";
import { loadDiverExportBundleInput } from "@/db/export";
import { recordDiverActivity } from "@/db/platform/operations";
import { staffShopRoute } from "@/features/platform/staff-shop-route";
import { uuidParam } from "@/lib/platform/uuid";
import {
  buildDiverExportBundle,
  diverExportFileName,
  ExportResourceLimitError,
  exportMediaFiles,
  fetchExportPhotos,
  zipExportBundle,
} from "@/lib/records/export";
import { nowDate } from "@/lib/time/clock";

/**
 * One diver's own record, as a ZIP, the subject-access-request answer. Same shape as
 * `settings/export/download` (ADR 20260722-full-shop-export), same gate (`exportShopData`), scoped
 * to one `person_id` instead of the whole shop.
 */
export const GET = staffShopRoute<{ shopSlug: string; personId: string }>({
  before: (_request, { personId }) =>
    uuidParam(personId) ? undefined : new NextResponse("Not found", { status: 404 }),
  allow: "exportShopData",
  refusal: "The data export is limited to the shop's owner or manager.",
  run: async ({ params: { personId }, db, shop, session }) => {
    const now = nowDate();
    const input = await loadDiverExportBundleInput(db, shop.id, personId, now);
    if (!input) return new NextResponse("Diver not found", { status: 404 });

    const photos = await fetchExportPhotos(input.photoUrls);
    const files = [...buildDiverExportBundle(input, now), ...exportMediaFiles(photos)];
    let zip: Uint8Array;
    try {
      zip = zipExportBundle(files);
    } catch (error) {
      if (!(error instanceof ExportResourceLimitError)) throw error;
      return Response.json(
        { error: "export_resource_limit" },
        { status: 413, headers: { "Cache-Control": "no-store" } },
      );
    }
    const fileName = diverExportFileName(input.shopSlug, personId, now, input.timezone);

    // Recorded so a shop can show it responded to a subject-access request, and when — the same
    // reason every other consequential diver action writes to this trail.
    await recordDiverActivity(db, {
      shopId: shop.id,
      personId,
      actorPersonId: session.user.personId,
      code: "record_exported",
    });

    return new Response(new Uint8Array(zip), {
      headers: {
        "Content-Type": "application/zip",
        "Content-Disposition": `attachment; filename="${fileName}"`,
        "Cache-Control": "no-store",
      },
    });
  },
});
