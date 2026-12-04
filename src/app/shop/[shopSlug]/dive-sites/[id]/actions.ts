"use server";

import { notFound } from "next/navigation";
import { getDb } from "@/db/client";
import { queueAndAttemptMediaDeletion } from "@/db/platform/media-deletions";
import { getShopById } from "@/db/shop-setup/shops";
import { planDiveSitePhotoRelease } from "@/db/sites/dive-site-photos";
import {
  deleteDiveSite,
  editDiveSiteForForm,
  getDiveSite,
  pullDiveSiteTemplateUpdates,
  SITE_EDIT_CONFLICT,
  SITE_NAME_TAKEN,
  undoDiveSiteTemplateUpdate,
} from "@/db/sites/dive-sites";
import { requireStaffSession } from "@/features/accounts/session";
import { revalidateAndRedirect } from "@/features/platform/navigation";
import {
  abandonDiveSitePhotos,
  addedDiveSitePhotos,
  supersededDiveSitePhotos,
  uploadDiveSitePhotos,
} from "@/features/platform/storage";
import { recordDiveSiteClosure } from "@/features/sites/dive-site-closures";
import { parseDiveSiteForm, submittedValues } from "@/features/sites/dive-sites";
import { readRequiredSpecialties } from "@/features/waivers/requirement-form";
import { noticeUrl, shopPath } from "@/lib/platform/staff-notices";
import { uuidParam } from "@/lib/platform/uuid";
import type { DiveSiteTemplateUpdateMode } from "@/lib/sites/dive-site-template-sync";
import { parseServiceWindow } from "@/lib/trips/service-window";
import type { SiteFormState, SiteSaveRefusal } from "../_components/SiteFormShell";
import { siteFormExtras, templatePullMode } from "../site-forms";
import { requireSiteEditor } from "../site-gate";
import { planSpanishBoxes, writeSpanishBoxes } from "../spanish-boxes";

/**
 * The edit page's four doors: save the briefing, delete the site, and pull or undo an update
 * from the DiveDay template it was copied from. The page binds the site id, and each action
 * re-validates it and scopes every read and write to the session's own shop, so a tampered id can
 * only name another of the staffer's own sites.
 */

export async function saveDiveSiteAction(
  siteId: string,
  _state: SiteFormState,
  formData: FormData,
): Promise<SiteFormState> {
  const activeSession = await requireStaffSession();
  await requireSiteEditor(activeSession);
  const id = uuidParam(siteId);
  if (!id) notFound();
  const back = shopPath(activeSession.user.shopSlug, "dive-sites");
  // Every refusal carries the whole submission back to the form, so an edit
  // in progress survives a rejected save (see `SiteFormShell`).
  const refuse = (errorCode: SiteSaveRefusal): SiteFormState => ({
    errorCode,
    values: submittedValues(formData),
  });
  // Depth arrives in whatever unit this shop works in; metres is what's
  // stored. Re-read the shop rather than trusting a form field for the unit —
  // a hidden input would let a crafted post store a depth 3.3x off.
  const activeShop = await getShopById(await getDb(), activeSession.user.shopId);
  const parsed = parseDiveSiteForm(Object.fromEntries(formData), activeShop?.depthUnit ?? "meters");
  if (!parsed.ok) return refuse(parsed.error);
  const specialties = readRequiredSpecialties(formData);
  if (!specialties) return refuse("invalid");
  // The site as stored, re-read rather than closed over: this action runs
  // long after the page rendered, and it decides what a blank file input
  // means (keep what is there) and which objects this save orphans.
  const activeDb = await getDb();
  const stored = await getDiveSite(activeDb, activeSession.user.shopId, id);
  if (!stored) notFound();
  // The generation this page was rendered from, as the staffer's tab last saw
  // it. A non-numeric value is treated as absent rather than thrown: this page
  // is the only thing that writes the field, so a bad one means an old release
  // or a hand-crafted post, and neither is worth a 500 over an input that can
  // only ever tighten the write.
  const extras = siteFormExtras(formData);
  if (!extras) return refuse("invalid");
  // **Checked before a single byte is uploaded**: refusing after storing four
  // photos leaves objects nothing references (`dive-site-photos.ts`). The
  // authoritative check is the one in the `where` of the write, which is atomic
  // with it; this only stops the wasted upload.
  if (extras.expectedVersion !== null && stored.rowVersion !== extras.expectedVersion) {
    return refuse("conflict");
  }
  // **The briefing's Spanish rides the same Save** (visual review 2026-10-24,
  // A11), asked before anything is written: a box that would be refused has
  // to refuse the whole save while the briefing is still as it was.
  const spanish = await planSpanishBoxes(
    activeDb,
    activeSession.user.shopId,
    { kind: "dive_site", id },
    {
      description: { text: parsed.fields.description ?? "", maxLength: 1200 },
      marineLifeDescription: { text: parsed.fields.marineLifeDescription ?? "", maxLength: 1200 },
    },
    formData,
  );
  if (!spanish.ok) return refuse(spanish.reason === "stale" ? "spanishStale" : "spanishRefused");
  // Uploaded from the staffer's own device straight into first-party
  // storage — there is no pasted URL for a public page to fetch (CR-020).
  const photos = await uploadDiveSitePhotos(formData, stored);
  if (!photos.ok) {
    await abandonDiveSitePhotos(activeDb, activeSession.user.shopId, photos.stored);
    return refuse(photos.reason === "not_configured" ? "imagesUnconfigured" : "images");
  }
  // Stored before the row is written: whichever way the write refuses, these
  // objects have no row, and the form comes back with its file inputs empty.
  const addedPhotos = addedDiveSitePhotos(stored, photos.photos);
  // `minDepth`, `maxDepth` and `expectedBottomTime` are the form's own fields,
  // not columns — they became `parsed.depthMinMeters` / `parsed.maxDepthMeters` /
  // `parsed.expectedBottomTimeMinutes`, so none may reach the spread.
  const {
    minDepth: _minDepth,
    maxDepth: _maxDepth,
    expectedBottomTime: _expectedBottomTime,
    // The note and its author are one value on the row, so the form's plain
    // string is rebuilt into it below rather than carried by the spread.
    planningNote: planningNoteWords,
    ...siteFields
  } = parsed.fields;
  // Issue #2078: which superseded photos are this shop's, asked before the write.
  const releasable = await planDiveSitePhotoRelease(
    activeDb,
    activeSession.user.shopId,
    id,
    supersededDiveSitePhotos(stored, photos.photos),
  );
  const updated = await editDiveSiteForForm(
    activeDb,
    activeSession.user.shopId,
    id,
    {
      shopId: activeSession.user.shopId,
      ...siteFields,
      forecastLatitude:
        parsed.fields.forecastLatitude === "" ? null : parsed.fields.forecastLatitude,
      forecastLongitude:
        parsed.fields.forecastLongitude === "" ? null : parsed.fields.forecastLongitude,
      satelliteImageUrl: photos.photos.satelliteImageUrl,
      routeImageUrl: photos.photos.routeImageUrl,
      imageUrls: photos.photos.imageUrls,
      planningNote: {
        words: planningNoteWords,
        byPersonId: activeSession.user.personId,
      },
      minimumCertificationLevel: parsed.fields.minimumCertificationLevel,
      requiredSpecialties: [...specialties],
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
      creatures: parsed.creatures,
      routePoints: parsed.route.points,
      routeLabel: parsed.route.label,
      routeNote: parsed.route.note,
      routeZoom: parsed.route.zoom,
    },
    { expectedVersion: extras.expectedVersion },
  );
  // Somebody else saved the briefing between this page rendering and this
  // post. Refused rather than merged, and `refuse` hands back everything that
  // was typed, so the message announcing that nothing was lost is not itself
  // what loses it (issue #820).
  if (updated === SITE_EDIT_CONFLICT) {
    await abandonDiveSitePhotos(activeDb, activeSession.user.shopId, addedPhotos);
    return refuse("conflict");
  }
  // The name is the one rule the parse above could not check — it takes the
  // whole shop's library to know — so the database refuses it and the
  // briefing comes back to the form like any other refusal.
  if (updated === SITE_NAME_TAKEN) {
    await abandonDiveSitePhotos(activeDb, activeSession.user.shopId, addedPhotos);
    return refuse("nameTaken");
  }
  if (!updated) {
    await abandonDiveSitePhotos(activeDb, activeSession.user.shopId, addedPhotos);
    notFound();
  }
  await writeSpanishBoxes(
    activeDb,
    activeSession.user.shopId,
    { kind: "dive_site", id },
    spanish.boxes,
  );
  // Only once the row is durably saved: a photo this save replaced or
  // removed is queued for provider deletion, never blocked on storage and
  // owner-visible if it fails (CR-012), and only once no other site shows it.
  for (const url of await releasable()) {
    await queueAndAttemptMediaDeletion(activeDb, {
      shopId: activeSession.user.shopId,
      kind: "dive_site_photo",
      url,
    });
  }
  revalidateAndRedirect(`${back}/${id}`, noticeUrl(`${back}/${id}`, "saved"));
}

export async function deleteDiveSiteAction(siteId: string) {
  const activeSession = await requireStaffSession();
  await requireSiteEditor(activeSession);
  const id = uuidParam(siteId);
  if (!id) notFound();
  const back = shopPath(activeSession.user.shopSlug, "dive-sites");
  const deleted = await deleteDiveSite(await getDb(), activeSession.user.shopId, id);
  revalidateAndRedirect(back, deleted ? noticeUrl(back, "deleted") : `${back}/${id}?error=invalid`);
}

/**
 * **Close a site for a while, or open it again** (loop 5, row 5). Two days and
 * a reason, both days blank to open it. Any staffer may close it, since a closure is
 * something logged, not the briefing: the write is scoped to the session's shop, and a tampered id names
 * only another of its own sites.
 */
export async function closeDiveSiteAction(siteId: string, formData: FormData) {
  const activeSession = await requireStaffSession();
  const id = uuidParam(siteId);
  if (!id) notFound();
  const page = `${shopPath(activeSession.user.shopSlug, "dive-sites")}/${id}`;
  const text = (name: string) => {
    const value = formData.get(name);
    return typeof value === "string" ? value : "";
  };
  const parsed = parseServiceWindow({
    from: text("closedFrom"),
    until: text("closedUntil"),
    reason: text("closureReason"),
  });
  if (!parsed.ok) {
    revalidateAndRedirect(page, `${noticeUrl(page, "closure-invalid")}#site-closure-heading`);
    return;
  }
  const saved = await recordDiveSiteClosure(await getDb(), {
    shopId: activeSession.user.shopId,
    siteId: id,
    window: parsed.window,
  });
  if (!saved) notFound();
  revalidateAndRedirect(page, `${noticeUrl(page, "closure-saved")}#site-closure-heading`);
}

export async function pullDiveSiteTemplateAction(siteId: string, formData: FormData) {
  const activeSession = await requireStaffSession();
  const id = uuidParam(siteId);
  if (!id) notFound();
  const back = shopPath(activeSession.user.shopSlug, "dive-sites");
  await requireSiteEditor(activeSession);
  const mode = templatePullMode(formData);
  if (mode !== "preserve-shop-edits" && mode !== "replace-template-copy") {
    revalidateAndRedirect(
      `${back}/${id}`,
      noticeUrl(`${back}/${id}`, "template-update-unavailable"),
    );
  }
  const result = await pullDiveSiteTemplateUpdates(
    await getDb(),
    activeSession.user.shopId,
    id,
    mode as DiveSiteTemplateUpdateMode,
  );
  revalidateAndRedirect(
    `${back}/${id}`,
    noticeUrl(
      `${back}/${id}`,
      result.status === "updated"
        ? result.mode === "replace-template-copy"
          ? "template-replaced"
          : "template-updated"
        : "template-update-unavailable",
      result.status === "updated" ? { undo: "true" } : undefined,
    ),
  );
}

export async function undoDiveSiteTemplateAction(siteId: string) {
  const activeSession = await requireStaffSession();
  const id = uuidParam(siteId);
  if (!id) notFound();
  const back = shopPath(activeSession.user.shopSlug, "dive-sites");
  await requireSiteEditor(activeSession);
  const result = await undoDiveSiteTemplateUpdate(await getDb(), activeSession.user.shopId, id);
  revalidateAndRedirect(
    `${back}/${id}`,
    noticeUrl(
      `${back}/${id}`,
      result.status === "undone" ? "template-undone" : "template-update-unavailable",
    ),
  );
}
