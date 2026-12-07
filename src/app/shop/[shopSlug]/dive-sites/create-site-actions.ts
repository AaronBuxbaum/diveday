"use server";

import { getShopById } from "@/db/shop-setup/shops";
import { createDiveSiteForForm, SITE_NAME_TAKEN } from "@/db/sites/dive-sites";
import { arrive, defineAnswer, land } from "@/features/platform/server-action";
import {
  abandonDiveSitePhotos,
  addedDiveSitePhotos,
  uploadDiveSitePhotos,
} from "@/features/platform/storage";
import {
  type DiveSiteFormError,
  parseDiveSiteForm,
  submittedValues,
} from "@/features/sites/dive-sites";
import { readRequiredSpecialties } from "@/features/waivers/requirement-form";
import { shopPath } from "@/lib/platform/staff-notices";
import type { SiteFormState } from "./_components/SiteFormShell";
import { siteFormExtras } from "./site-forms";
import { requireSiteEditor } from "./site-gate";

/**
 * Create a dive site from the new-site form, in the session's own shop, and open
 * it. A refusal does not navigate: it answers into the form with the whole
 * submission, so a staffer fixes the one field that was wrong (`SiteFormShell`).
 * The shop and the way back come from the session, never from the page's URL.
 */
export const createDiveSiteAction = defineAnswer({
  gate: "staff",
  takes: "state",
  run: async (ctx, _input): Promise<SiteFormState> => {
    const activeSession = ctx.session;
    await requireSiteEditor(activeSession);
    const back = shopPath(activeSession.user.shopSlug, "dive-sites");
    // Every refusal carries the whole submission back to the form, which is
    // what lets a staffer fix the one field that was wrong instead of retyping
    // a briefing (see `SiteFormShell`).
    const refuse = (errorCode: DiveSiteFormError): SiteFormState => ({
      errorCode,
      values: submittedValues(ctx.form),
    });
    // Depth arrives in whatever unit this shop works in; metres is what's
    // stored. Re-read the shop rather than trusting a form field for the unit —
    // a hidden input would let a crafted post store a depth 3.3× off.
    const activeShop = await getShopById(ctx.db, activeSession.user.shopId);
    const parsed = parseDiveSiteForm(
      Object.fromEntries(ctx.form),
      activeShop?.depthUnit ?? "meters",
    );
    if (!parsed.ok) return refuse(parsed.error);
    const specialties = readRequiredSpecialties(ctx.form);
    const extras = siteFormExtras(ctx.form);
    if (!specialties || !extras) return refuse("invalid");
    // Uploaded from the staffer's own device straight into first-party
    // storage — there is no pasted URL for a public page to fetch (CR-020).
    const db = ctx.db;
    const shopId = activeSession.user.shopId;
    const photos = await uploadDiveSitePhotos(ctx.form);
    if (!photos.ok) {
      await abandonDiveSitePhotos(db, shopId, photos.stored);
      return refuse(photos.reason === "not_configured" ? "imagesUnconfigured" : "images");
    }
    // `minDepth`, `maxDepth` and `expectedBottomTime` are the form's own fields,
    // not columns — they became `parsed.depthMinMeters` / `parsed.maxDepthMeters` /
    // `parsed.expectedBottomTimeMinutes`, so none may reach the spread.
    const {
      minDepth: _minDepth,
      maxDepth: _maxDepth,
      expectedBottomTime: _expectedBottomTime,
      // The note and its author are one value on the row.
      planningNote: planningNoteWords,
      ...siteFields
    } = parsed.fields;
    const site = await createDiveSiteForForm(db, {
      shopId: activeSession.user.shopId,
      ...siteFields,
      forecastLatitude:
        parsed.fields.forecastLatitude === "" ? null : parsed.fields.forecastLatitude,
      forecastLongitude:
        parsed.fields.forecastLongitude === "" ? null : parsed.fields.forecastLongitude,
      satelliteImageUrl: photos.photos.satelliteImageUrl,
      routeImageUrl: photos.photos.routeImageUrl,
      imageUrls: photos.photos.imageUrls,
      planningNote: { words: planningNoteWords, byPersonId: activeSession.user.personId },
      minimumCertificationLevel: parsed.fields.minimumCertificationLevel,
      requiredSpecialties: specialties,
      requiresNitrox: extras.requiresNitrox,
      difficultyLevel: parsed.difficultyLevel,
      snorkelSuitable: parsed.snorkelSuitable,
      depthRange: parsed.fields.depthRange,
      maxDepthMeters: parsed.maxDepthMeters,
      depthMinMeters: parsed.depthMinMeters,
      expectedBottomTimeMinutes: parsed.expectedBottomTimeMinutes,
      currentNote: parsed.fields.currentNote,
      divePlan: parsed.fields.divePlan,
      conservationNote: parsed.fields.conservationNote,
      fitTone: parsed.fields.fitTone,
      fitNote: parsed.fields.fitNote,
      fieldGuideTipsHeading: parsed.fields.fieldGuideTipsHeading,
      landmarks: photos.photos.landmarks,
      // The field guide is written on this same form now, so a brand-new site
      // can arrive with one — every species the staffer picked from the
      // catalog, in the order they put them.
      creatures: parsed.creatures,
      routePoints: parsed.route.points,
      routeLabel: parsed.route.label,
      routeNote: parsed.route.note,
      routeZoom: parsed.route.zoom,
    });
    // The name is the one rule the parse above could not check — it takes the
    // whole shop's library to know, and an archived site still holds its name —
    // so the database refuses it and the briefing comes back to the form.
    if (site === SITE_NAME_TAKEN) {
      await abandonDiveSitePhotos(db, shopId, addedDiveSitePhotos(undefined, photos.photos));
      return refuse("nameTaken");
    }
    arrive(land(`${back}/${site.id}`));
  },
});
