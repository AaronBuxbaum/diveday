import type { AppDb } from "@/db/client";
import { loadShopExportBundleInput } from "@/db/export";
import { recordMedicalAnswersExported } from "@/db/platform/operations";
import {
  type FeedLabels,
  feedDocument,
  listFeedTrips,
} from "@/features/crew-and-boats/calendar-sync";
import {
  buildExportBundle,
  type ExportFile,
  exportMediaFiles,
  fetchExportPhotos,
  zipExportBundle,
} from "@/lib/records/export";

/**
 * One shop's backup bundle: the staff export zip plus `trips.ics`. Shared by both runners so the restore
 * procedure (docs/engineering/backup-and-restore-runbook.md §4) applies to either copy. Not exported from
 * `index.ts`: only this feature may place a bundle.
 */

export type BuildBackupBundleInput = {
  shopId: string;
  icsLabels: FeedLabels;
  origin: string;
  now: Date;
  /** The bundle carries medical answers, so each diver's trail gets the download route's line first. */
  readerPersonId?: string;
  fetchImpl?: typeof fetch;
};

export type BuildBackupBundleResult =
  | {
      ok: true;
      zip: Uint8Array;
      shopSlug: string;
      mediaComplete: boolean;
      /** A scheduled run writes its trail lines only once the upload has landed. */
      medicalAnswerPersonIds: readonly string[];
    }
  | { ok: false; reason: "shop_missing" };

/** Throws only on a bug: both callers record a throw as a failure so one shop never takes a pass down. */
export async function buildBackupBundle(
  db: AppDb,
  input: BuildBackupBundleInput,
): Promise<BuildBackupBundleResult> {
  const bundleInput = await loadShopExportBundleInput(db, input.shopId, input.now);
  if (!bundleInput) return { ok: false, reason: "shop_missing" };
  // Fail closed: nothing leaves.
  if (input.readerPersonId) {
    await recordMedicalAnswersExported(db, {
      shopId: input.shopId,
      actorPersonId: input.readerPersonId,
      personIds: bundleInput.medicalAnswerPersonIds,
    });
  }

  // The departures document never contains a diver.
  const trips = await listFeedTrips(db, {
    shopId: input.shopId,
    personId: "",
    scope: "shop_trips",
    now: input.now,
  });
  const ics = feedDocument({
    trips,
    origin: input.origin,
    shopSlug: bundleInput.shopSlug,
    labels: input.icsLabels,
    now: input.now,
  });

  const photos = await fetchExportPhotos(bundleInput.photoUrls, input.fetchImpl);
  const files: ExportFile[] = [
    ...buildExportBundle(bundleInput, input.now),
    { name: "trips.ics", content: ics },
    ...exportMediaFiles(photos),
  ];

  return {
    ok: true,
    zip: zipExportBundle(files),
    shopSlug: bundleInput.shopSlug,
    mediaComplete: photos.manifest.complete,
    medicalAnswerPersonIds: bundleInput.medicalAnswerPersonIds,
  };
}
