import { loadShopExportBundleInput } from "@/db/export";
import { recordMedicalAnswersExported } from "@/db/platform/operations";
import { stepUpChallengeUrl } from "@/features/accounts/security-step-up";
import { hasRequiredStepUp } from "@/features/accounts/step-up";
import { staffShopRoute } from "@/features/platform/staff-shop-route";
import {
  buildExportBundle,
  ExportResourceLimitError,
  exportFileName,
  exportMediaFiles,
  fetchExportPhotos,
  zipExportBundle,
} from "@/lib/records/export";
import { nowDate } from "@/lib/time/clock";

/** Returns the full-shop export ZIP (ADR 20260722-full-shop-export). */
export const GET = staffShopRoute({
  allow: "exportShopData",
  refusal: "The data export is limited to the shop's owner or manager.",
  run: async ({ request, db, shop, session }) => {
    const returnTo = new URL(request.url).pathname;
    if (!(await hasRequiredStepUp(db, session, "export"))) {
      return Response.redirect(
        new URL(stepUpChallengeUrl(session.user.shopSlug, "export", returnTo), request.url),
        303,
      );
    }
    const now = nowDate();
    const input = await loadShopExportBundleInput(db, shop.id, now);
    if (!input) return new Response("Shop not found", { status: 404 });

    // The file hands out every release's medical answers at once, so each
    // diver's trail says so first. Not swallowed: no line, no ZIP.
    await recordMedicalAnswersExported(db, {
      shopId: shop.id,
      actorPersonId: session.user.personId,
      personIds: input.medicalAnswerPersonIds,
    });

    const photos = await fetchExportPhotos(input.photoUrls);
    const files = [...buildExportBundle(input, now), ...exportMediaFiles(photos)];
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
    const fileName = exportFileName(input.shopSlug, now, input.timezone);
    return new Response(new Uint8Array(zip), {
      headers: {
        "Content-Type": "application/zip",
        "Content-Disposition": `attachment; filename="${fileName}"`,
        "Cache-Control": "no-store",
      },
    });
  },
});
