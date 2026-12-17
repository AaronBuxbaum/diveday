import { and, eq, isNull, lte, or, sql } from "drizzle-orm";
import type { AppDb, DbExecutor } from "@/db/client";
import { boundLockWaits, isLockWaitRefusal } from "@/db/platform/lock-bounds";
import { platformBackupProgress, shops } from "@/db/schema";
import type { FeedLabels } from "@/features/crew-and-boats/calendar-sync";
import { type Environment, liveEnvironment } from "@/lib/platform/env";
import { nowDate } from "@/lib/time/clock";
import { buildBackupBundle } from "./bundle";
import {
  backupRunDate,
  type PlatformBackupCensus,
  platformBackupCensusKey,
  platformBackupObjectKey,
} from "./period";
import { type BackupUploadErrorCode, putS3Object } from "./s3-client";

/**
 * DiveDay's own scheduled export (docs/engineering/backup-and-restore-runbook.md §2), the sibling of
 * `run-backup.ts` with DiveDay's write-only uploader and bucket. The checkpoint rotates the bounded cron
 * and fences overlapping invocations; it does not prove remote presence, which only the watchdog sees.
 */

/** Why a shop's bundle did not reach DiveDay's bucket. Codes, never sentences. */
type PlatformBackupErrorCode =
  | "shop_missing"
  | "bundle_failed"
  | "media_incomplete"
  | BackupUploadErrorCode;

export type PlatformBackupResult =
  | { status: "stored"; objectKey: string; byteCount: number }
  | { status: "failed"; errorCode: PlatformBackupErrorCode };

/** Null when unconfigured: those deployments simply have no platform backup. */
export type PlatformBackupConfig = {
  accessKeyId: string;
  secretAccessKey: string;
  bucket: string;
  region: string;
};

export type RunPlatformBackupInput = {
  shopId: string;
  config: PlatformBackupConfig;
  icsLabels: FeedLabels;
  origin: string;
  now?: Date;
  fetchImpl?: typeof fetch;
};

/** Least recently attempted first, so a truncated pass rotates. */
export type PlatformBackupShop = { id: string; slug: string; locale: string };

/** Longer than the cron's five-minute runtime plus one in-flight shop. */
const PLATFORM_BACKUP_LEASE_MS = 10 * 60_000;

/**
 * An atomic upsert lease with a fencing token, held over no lock during S3 I/O. A late PUT stays additive
 * in the versioned bucket.
 */
export async function claimPlatformBackupShop(
  db: AppDb,
  input: { shopId: string; token: string; now: Date },
): Promise<boolean> {
  const leaseUntil = new Date(input.now.getTime() + PLATFORM_BACKUP_LEASE_MS);
  try {
    return await db.transaction(async (tx) => {
      await boundLockWaits(tx);
      const [claim] = await tx
        .insert(platformBackupProgress)
        .values({
          shopId: input.shopId,
          lastAttemptAt: input.now,
          leaseToken: input.token,
          leaseUntil,
        })
        .onConflictDoUpdate({
          target: platformBackupProgress.shopId,
          set: {
            lastAttemptAt: input.now,
            leaseToken: input.token,
            leaseUntil,
          },
          where: or(
            isNull(platformBackupProgress.leaseUntil),
            lte(platformBackupProgress.leaseUntil, input.now),
          ),
        })
        .returning({ shopId: platformBackupProgress.shopId });
      return Boolean(claim);
    });
  } catch (error) {
    if (isLockWaitRefusal(error)) return false;
    throw error;
  }
}

export async function finishPlatformBackupShop(
  db: AppDb,
  input: { shopId: string; token: string; succeeded: boolean; now: Date },
): Promise<boolean> {
  try {
    return await db.transaction(async (tx) => {
      await boundLockWaits(tx);
      const [finished] = await tx
        .update(platformBackupProgress)
        .set({
          ...(input.succeeded ? { lastSuccessAt: input.now } : {}),
          leaseToken: null,
          leaseUntil: null,
        })
        .where(
          and(
            eq(platformBackupProgress.shopId, input.shopId),
            eq(platformBackupProgress.leaseToken, input.token),
          ),
        )
        .returning({ shopId: platformBackupProgress.shopId });
      return Boolean(finished);
    });
  } catch (error) {
    if (isLockWaitRefusal(error)) return false;
    throw error;
  }
}

/**
 * Demo shops are excluded (ADR 20260724-per-visitor-demo-shops); the seeded `blue-mantis` is a demo too,
 * so a run against the seed stores nothing. Attempt time advances before network work, so untouched shops
 * sort first next time.
 */
export async function listShopsForPlatformBackup(db: DbExecutor): Promise<PlatformBackupShop[]> {
  return (
    db
      .select({ id: shops.id, slug: shops.slug, locale: shops.defaultLocale })
      .from(shops)
      .leftJoin(platformBackupProgress, eq(platformBackupProgress.shopId, shops.id))
      .where(eq(shops.isDemo, false))
      // Null attempts first, then the least recently attempted shop.
      .orderBy(
        sql`${platformBackupProgress.lastAttemptAt} asc nulls first`,
        sql`${shops.createdAt} asc`,
        sql`${shops.id} asc`,
      )
  );
}

/** All four values or nothing: a half-configured uploader silently stores nothing. */
export function platformBackupConfigFromEnvironment(
  // Four named keys only; `NodeJS.ProcessEnv` would make tests invent `NODE_ENV`.
  env: Environment = liveEnvironment(),
): PlatformBackupConfig | null {
  const accessKeyId = env.PLATFORM_BACKUP_AWS_ACCESS_KEY_ID?.trim();
  const secretAccessKey = env.PLATFORM_BACKUP_AWS_SECRET_ACCESS_KEY?.trim();
  const bucket = env.PLATFORM_BACKUP_BUCKET?.trim();
  const region = env.PLATFORM_BACKUP_AWS_REGION?.trim();
  if (!accessKeyId || !secretAccessKey || !bucket || !region) return null;
  return { accessKeyId, secretAccessKey, bucket, region };
}

/** Never throws for a per-shop problem. */
export async function runPlatformBackup(
  db: AppDb,
  input: RunPlatformBackupInput,
): Promise<PlatformBackupResult> {
  const now = input.now ?? nowDate();

  let zip: Uint8Array;
  let shopSlug: string;
  let mediaComplete: boolean;
  try {
    const bundle = await buildBackupBundle(db, {
      shopId: input.shopId,
      icsLabels: input.icsLabels,
      origin: input.origin,
      now,
      fetchImpl: input.fetchImpl,
    });
    if (!bundle.ok) return { status: "failed", errorCode: "shop_missing" };
    zip = bundle.zip;
    shopSlug = bundle.shopSlug;
    mediaComplete = bundle.mediaComplete;
  } catch {
    return { status: "failed", errorCode: "bundle_failed" };
  }

  const objectKey = platformBackupObjectKey(backupRunDate(now), shopSlug);
  const uploaded = await putS3Object({
    // AWS S3 wants regional virtual-hosted addressing; the shop-owned path stays path-style for R2/B2/MinIO.
    endpoint: `https://s3.${input.config.region}.amazonaws.com`,
    addressing: "virtual-hosted",
    region: input.config.region,
    bucket: input.config.bucket,
    key: objectKey,
    body: zip,
    contentType: "application/zip",
    credentials: {
      accessKeyId: input.config.accessKeyId,
      secretAccessKey: input.config.secretAccessKey,
    },
    now,
    fetchImpl: input.fetchImpl,
  });
  if (!uploaded.ok) return { status: "failed", errorCode: uploaded.errorCode };

  if (!mediaComplete) return { status: "failed", errorCode: "media_incomplete" };
  return { status: "stored", objectKey, byteCount: zip.byteLength };
}

/**
 * After the loop, never inside it: a pass that dies leaves no census, which raises `census_missing`. Its
 * failure is not the pass's: the bundles are stored already.
 */
export async function storePlatformBackupCensus(input: {
  config: PlatformBackupConfig;
  census: PlatformBackupCensus;
  now: Date;
  fetchImpl?: typeof fetch;
}): Promise<{ ok: true; objectKey: string } | { ok: false; errorCode: BackupUploadErrorCode }> {
  const objectKey = platformBackupCensusKey(backupRunDate(input.now), input.census);
  const uploaded = await putS3Object({
    endpoint: `https://s3.${input.config.region}.amazonaws.com`,
    addressing: "virtual-hosted",
    region: input.config.region,
    bucket: input.config.bucket,
    key: objectKey,
    // Destructured, so "counts only" is structural: the route builds a `failedShops` slug list nearby.
    body: new TextEncoder().encode(
      `${JSON.stringify(
        {
          shops: input.census.shops,
          stored: input.census.stored,
          failed: input.census.failed,
          skipped: input.census.skipped,
          completedAt: input.now.toISOString(),
        },
        null,
        2,
      )}\n`,
    ),
    contentType: "application/json",
    credentials: {
      accessKeyId: input.config.accessKeyId,
      secretAccessKey: input.config.secretAccessKey,
    },
    now: input.now,
    fetchImpl: input.fetchImpl,
  });
  return uploaded.ok ? { ok: true, objectKey } : { ok: false, errorCode: uploaded.errorCode };
}
