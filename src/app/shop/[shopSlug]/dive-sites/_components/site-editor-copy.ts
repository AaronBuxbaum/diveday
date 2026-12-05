import { marineLifeCatalogCards } from "@/i18n/marine-life-labels";
import type { DiverTranslator } from "@/i18n/messages";
import type { StaffTranslator } from "@/i18n/staff-messages";
import { MAX_IMAGE_MB } from "@/lib/platform/storage/limits";
import { MAX_SITE_CREATURES } from "@/lib/sites/dive-site-field-guide";
import { MAX_SITE_LANDMARKS } from "@/lib/sites/dive-site-landmarks";
import { capturePhoto } from "@/lib/sites/marine-life-tiles";
import type { FieldGuideCatalogEntry, FieldGuideEditorCopy } from "./FieldGuideEditor";
import type { LandmarkEditorCopy } from "./LandmarkEditor";

/**
 * Words for the two list editors on the dive-site form.
 *
 * Resolved here, on the server, for the same reason `route-editor-copy.ts`
 * exists beside it: both editors are Client Components, staff copy is
 * server-side only, and anything with a `{count}` in it has to be pluralised
 * where the bundle can see it (AGENTS.md).
 */
/**
 * What `{name}` is replaced back to, so the client can substitute the row's own
 * name into an otherwise fully translated sentence. Interpolating the token
 * *out* here and back in there keeps the whole sentence — word order, particles,
 * whatever a language needs around a name — in the bundle, where a translator
 * can move it; the component only ever swaps one placeholder.
 */
// i18n-exempt: a substitution token, not a word anyone reads.
const NAME_TOKEN = "{name}";

export function landmarkEditorCopy(t: StaffTranslator): LandmarkEditorCopy {
  return {
    nameLabel: t("diveSites.form.landmarks.nameLabel"),
    namePlaceholder: t("diveSites.form.landmarks.namePlaceholder"),
    kindLabel: t("diveSites.form.landmarks.kindLabel"),
    kindLabels: {
      pointOfInterest: t("diveSites.form.landmarks.kinds.pointOfInterest"),
      navigationMark: t("diveSites.form.landmarks.kinds.navigationMark"),
      reefFormation: t("diveSites.form.landmarks.kinds.reefFormation"),
      reefHistory: t("diveSites.form.landmarks.kinds.reefHistory"),
      wreckFeature: t("diveSites.form.landmarks.kinds.wreckFeature"),
      underwaterMonument: t("diveSites.form.landmarks.kinds.underwaterMonument"),
    },
    noteLabel: t("diveSites.form.landmarks.noteLabel"),
    optional: t("diveSites.form.optionalHint"),
    notePlaceholder: t("diveSites.form.landmarks.notePlaceholder"),
    photoLabel: t("diveSites.form.landmarks.photoLabel"),
    removePhoto: t("diveSites.form.landmarks.removePhoto"),
    imageInput: {
      choose: t("shared.imageInput.choose"),
      chooseAnother: t("shared.imageInput.chooseAnother"),
      wrongTypeSuffix: t("shared.imageInput.wrongTypeSuffix"),
      tooBigSuffix: t("shared.imageInput.tooBigSuffix", { maxMb: MAX_IMAGE_MB }),
    },
    add: t("diveSites.form.landmarks.add"),
    remove: t("diveSites.form.landmarks.remove"),
    removeAriaLabel: t("diveSites.form.landmarks.removeAriaLabel", { name: NAME_TOKEN }),
    empty: t("diveSites.form.landmarks.empty"),
    full: t("diveSites.form.landmarks.full", { max: MAX_SITE_LANDMARKS }),
  };
}

export function fieldGuideEditorCopy(t: StaffTranslator): FieldGuideEditorCopy {
  return {
    searchLabel: t("diveSites.form.fieldGuide.searchLabel"),
    searchPlaceholder: t("diveSites.form.fieldGuide.searchPlaceholder"),
    add: t("diveSites.form.fieldGuide.add"),
    empty: t("diveSites.form.fieldGuide.empty"),
    full: t("diveSites.form.fieldGuide.full", { max: MAX_SITE_CREATURES }),
    notFound: t("diveSites.form.fieldGuide.notFound"),
    requestSpecies: t("diveSites.form.fieldGuide.requestSpecies"),
    requestSent: t("diveSites.form.fieldGuide.requestSent", { name: NAME_TOKEN }),
    remove: t("diveSites.form.fieldGuide.remove"),
    removeAriaLabel: t("diveSites.form.fieldGuide.removeAriaLabel", { name: NAME_TOKEN }),
    moveUp: t("diveSites.form.fieldGuide.moveUp"),
    moveUpAriaLabel: t("diveSites.form.fieldGuide.moveUpAriaLabel", { name: NAME_TOKEN }),
    moveDown: t("diveSites.form.fieldGuide.moveDown"),
    moveDownAriaLabel: t("diveSites.form.fieldGuide.moveDownAriaLabel", { name: NAME_TOKEN }),
  };
}

/**
 * DiveDay's species catalog, resolved and flattened for the picker's
 * `<datalist>`.
 *
 * The **diver** translator, on a staff form, deliberately: this list is a
 * preview of what a diver will read, so showing the staffer different words
 * than the briefing renders would be the bug. Both dive-site pages already
 * resolve `requestLocale()`, so the staffer sees it in their own language.
 *
 * The whole catalog rides to the browser — about 330 short records, roughly
 * the weight of one of the photos on this same form — because a `<datalist>` is a
 * real autocomplete only when it holds the options. Searching over the network
 * per keystroke would trade that for a round trip and a spinner on a
 * configure-once form.
 */
export function marineLifeCatalogEntries(t: DiverTranslator): FieldGuideCatalogEntry[] {
  return marineLifeCatalogCards(t).map((card) => ({
    slug: card.slug,
    name: card.name,
    scientificName: card.scientificName,
    kind: card.kind,
    description: card.description,
    // Minted here, on the server, and passed into the `"use client"` editor as
    // data — which is what lets the capture rewrite read a server-only flag.
    // `h-16 w-20` is an 80px box; capture-only, see
    // `src/lib/sites/marine-life-tiles.ts`.
    imageUrl: capturePhoto(card.imageUrl, 80),
  }));
}
