import { z } from "zod";
import type { DiveSpecialty } from "@/db/schema";
import type { CertificationLevel } from "@/lib/boarding/readiness";
import { CERTIFICATION_LEVELS } from "@/lib/certifications/certification-levels";
import { DIVE_SPECIALTIES } from "@/lib/certifications/certification-options";
import type { SiteFitTone } from "@/lib/sites/diver-planning";
import { SITE_FIT_TONES } from "@/lib/sites/diver-planning";
import {
  isMarineLifeSlug,
  MARINE_LIFE_CATALOG,
  type MarineLifeSlug,
} from "@/lib/sites/marine-life-catalog";
import { DIVE_SITE_DIFFICULTIES, type DiveSiteDifficulty } from "./dive-site-difficulty";
import { diveSiteLandmark } from "./dive-site-landmark-shape";
import { parseDiveSiteLandmarks } from "./dive-site-landmarks";
import { sameTemplateValue } from "./template-value-comparison";

/** Fields a template snapshot can compare. Conservation guidance is compared but stays local. */
const DIVE_SITE_TEMPLATE_SYNC_FIELDS = [
  "description",
  "locationName",
  "forecastLatitude",
  "forecastLongitude",
  "marineLife",
  "marineLifeDescription",
  "difficultyLevel",
  "snorkelSuitable",
  "depthMinMeters",
  "maxDepthMeters",
  "expectedBottomTimeMinutes",
  "currentNote",
  "divePlan",
  "fitTone",
  "fitNote",
  "conservationNote",
  "fieldGuideTipsHeading",
  "landmarks",
  "minimumCertificationLevel",
  "requiredSpecialties",
  "requiresNitrox",
  "creatures",
] as const;

export type DiveSiteTemplateField = (typeof DIVE_SITE_TEMPLATE_SYNC_FIELDS)[number];

const diveSiteTemplateSnapshotShape = z.strictObject({
  description: z.string().nullable(),
  locationName: z.string().nullable(),
  forecastLatitude: z.number().nullable(),
  forecastLongitude: z.number().nullable(),
  marineLife: z.string().nullable(),
  marineLifeDescription: z.string().nullable(),
  difficultyLevel: z.enum(DIVE_SITE_DIFFICULTIES).nullable(),
  snorkelSuitable: z.boolean().nullable(),
  depthMinMeters: z.number().nullable(),
  maxDepthMeters: z.number().nullable(),
  expectedBottomTimeMinutes: z.number().nullable(),
  currentNote: z.string().nullable(),
  divePlan: z.string().nullable(),
  fitTone: z.enum(SITE_FIT_TONES).nullable(),
  fitNote: z.string().nullable(),
  conservationNote: z.string().nullable(),
  fieldGuideTipsHeading: z.string().nullable(),
  landmarks: z.array(diveSiteLandmark),
  minimumCertificationLevel: z.enum(CERTIFICATION_LEVELS).nullable(),
  requiredSpecialties: z.array(z.enum(DIVE_SPECIALTIES)),
  requiresNitrox: z.boolean(),
  creatures: z.array(z.enum(MARINE_LIFE_CATALOG.map((species) => species.slug))),
});
export type DiveSiteTemplateSnapshot = z.infer<typeof diveSiteTemplateSnapshotShape>;

/** One-time inverse of the most recent template pull, kept on the site row. */
export const diveSiteTemplateUndo = z.strictObject({
  sourceTemplateVersion: z.number(),
  snapshot: diveSiteTemplateSnapshotShape,
});
export type DiveSiteTemplateUndo = z.infer<typeof diveSiteTemplateUndo>;

/** Structural shape accepted from an immutable catalog version. */
export type DiveSiteTemplateSource = {
  description?: string;
  locationName?: string;
  forecastLatitude?: number;
  forecastLongitude?: number;
  marineLife?: string;
  marineLifeDescription?: string;
  difficultyLevel?: DiveSiteDifficulty;
  snorkelSuitable?: boolean;
  depthMinMeters?: number;
  maxDepthMeters?: number;
  expectedBottomTimeMinutes?: number;
  currentNote?: string;
  divePlan?: string;
  fitTone?: SiteFitTone;
  fitNote?: string;
  conservationNote?: string;
  fieldGuideTipsHeading?: string;
  landmarks?: unknown;
  minimumCertificationLevel?: CertificationLevel;
  requiredSpecialties?: DiveSpecialty[];
  requiresNitrox?: boolean;
  creatureSlugs?: string[];
};

/** Structural shape accepted from a shop-owned site row plus its current guide. */
export type DiveSiteTemplateSiteRecord = {
  description: string | null;
  locationName: string | null;
  forecastLatitude: number | null;
  forecastLongitude: number | null;
  marineLife: string | null;
  marineLifeDescription: string | null;
  difficultyLevel: DiveSiteDifficulty | null;
  snorkelSuitable: boolean | null;
  depthMinMeters: number | null;
  maxDepthMeters: number | null;
  expectedBottomTimeMinutes: number | null;
  currentNote: string | null;
  divePlan: string | null;
  fitTone: SiteFitTone | null;
  fitNote: string | null;
  conservationNote: string | null;
  fieldGuideTipsHeading: string | null;
  landmarks: unknown;
  minimumCertificationLevel: CertificationLevel | null;
  requiredSpecialties: DiveSpecialty[];
  requiresNitrox: boolean;
  creatures: readonly MarineLifeSlug[];
};

export type DiveSiteTemplateDiff = {
  field: DiveSiteTemplateField;
  shopChanged: boolean;
  current: DiveSiteTemplateSnapshot[DiveSiteTemplateField];
  latest: DiveSiteTemplateSnapshot[DiveSiteTemplateField];
};

export type DiveSiteTemplateUpdateMode = "preserve-shop-edits" | "replace-template-copy";

/** Normalize an immutable source version into the comparable shop-row shape. */
export function diveSiteTemplateSnapshot(source: DiveSiteTemplateSource): DiveSiteTemplateSnapshot {
  return {
    description: source.description ?? null,
    locationName: source.locationName ?? null,
    forecastLatitude: source.forecastLatitude ?? null,
    forecastLongitude: source.forecastLongitude ?? null,
    marineLife: source.marineLife ?? null,
    marineLifeDescription: source.marineLifeDescription ?? null,
    difficultyLevel: source.difficultyLevel ?? null,
    snorkelSuitable: source.snorkelSuitable ?? null,
    depthMinMeters: source.depthMinMeters ?? null,
    maxDepthMeters: source.maxDepthMeters ?? null,
    expectedBottomTimeMinutes: source.expectedBottomTimeMinutes ?? null,
    currentNote: source.currentNote ?? null,
    divePlan: source.divePlan ?? null,
    fitTone: source.fitTone ?? null,
    fitNote: source.fitNote ?? null,
    conservationNote: source.conservationNote ?? null,
    fieldGuideTipsHeading: source.fieldGuideTipsHeading ?? null,
    landmarks: parseDiveSiteLandmarks(source.landmarks),
    minimumCertificationLevel: source.minimumCertificationLevel ?? null,
    requiredSpecialties: source.requiredSpecialties ?? [],
    requiresNitrox: source.requiresNitrox ?? false,
    creatures: (source.creatureSlugs ?? []).filter(isMarineLifeSlug),
  };
}

/** Normalize a live shop row into the same shape without importing the DB layer. */
export function diveSiteTemplateSnapshotFromSite(
  site: DiveSiteTemplateSiteRecord,
): DiveSiteTemplateSnapshot {
  return {
    description: site.description,
    locationName: site.locationName,
    forecastLatitude: site.forecastLatitude,
    forecastLongitude: site.forecastLongitude,
    marineLife: site.marineLife,
    marineLifeDescription: site.marineLifeDescription,
    difficultyLevel: site.difficultyLevel,
    snorkelSuitable: site.snorkelSuitable,
    depthMinMeters: site.depthMinMeters,
    maxDepthMeters: site.maxDepthMeters,
    expectedBottomTimeMinutes: site.expectedBottomTimeMinutes,
    currentNote: site.currentNote,
    divePlan: site.divePlan,
    fitTone: site.fitTone,
    fitNote: site.fitNote,
    conservationNote: site.conservationNote,
    fieldGuideTipsHeading: site.fieldGuideTipsHeading,
    landmarks: parseDiveSiteLandmarks(site.landmarks),
    minimumCertificationLevel: site.minimumCertificationLevel,
    requiredSpecialties: site.requiredSpecialties,
    requiresNitrox: site.requiresNitrox,
    creatures: [...site.creatures],
  };
}

/** Show fields where the latest published version actually differs. */
export function diveSiteTemplateDiff(
  current: DiveSiteTemplateSnapshot,
  baseline: DiveSiteTemplateSnapshot,
  latest: DiveSiteTemplateSnapshot,
): DiveSiteTemplateDiff[] {
  return DIVE_SITE_TEMPLATE_SYNC_FIELDS.flatMap((field) => {
    const currentValue = current[field];
    const latestValue = latest[field];
    if (sameTemplateValue(currentValue, latestValue)) return [];
    return [
      {
        field,
        shopChanged: !sameTemplateValue(currentValue, baseline[field]),
        current: currentValue,
        latest: latestValue,
      },
    ];
  });
}

/** Merge a new template version while leaving shop edits intact by default. */
export function mergedDiveSiteTemplateSnapshot(
  current: DiveSiteTemplateSnapshot,
  baseline: DiveSiteTemplateSnapshot,
  latest: DiveSiteTemplateSnapshot,
  mode: DiveSiteTemplateUpdateMode,
): DiveSiteTemplateSnapshot {
  if (mode === "replace-template-copy") {
    return { ...latest, conservationNote: current.conservationNote };
  }
  const merged = { ...latest };
  const keepShopEdit = <K extends DiveSiteTemplateField>(field: K) => {
    if (!sameTemplateValue(current[field], baseline[field])) merged[field] = current[field];
  };
  for (const field of DIVE_SITE_TEMPLATE_SYNC_FIELDS) keepShopEdit(field);
  // Site-specific conservation guidance stays with the shop, even on replacement.
  merged.conservationNote = current.conservationNote;
  // Two ends taken from two authors can cross: a shop's shallow end kept under a
  // deeper point the template has since shortened. The row refuses that pair
  // (`dive_sites_depth_range_ordered`), so the shallow end is dropped, not the update.
  const { depthMinMeters, maxDepthMeters } = merged;
  if (depthMinMeters !== null && (maxDepthMeters === null || depthMinMeters > maxDepthMeters)) {
    merged.depthMinMeters = null;
  }
  return merged;
}
