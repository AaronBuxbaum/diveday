import { eq } from "drizzle-orm";
import type { DbExecutor } from "@/db/client";
import type { ShopBackupDestination } from "@/db/schema";
import { shopBackupDestinations } from "@/db/schema";
import { mustExist } from "@/lib/platform/must-exist";
import {
  openSecret,
  resolveSecretKey,
  type SecretKey,
  sealSecret,
} from "@/lib/platform/secret-box";
import { nowDate } from "@/lib/time/clock";
import type { S3Credentials } from "./s3-client";

/**
 * A shop's backup destination (ADR 20260804-shop-owned-backup-export). The S3 secret stays sealed except at
 * upload; `index.ts` does not export the opener.
 */

type BackupKeyRefusal = "encryption_key_unset" | "encryption_key_invalid";

export type BackupEndpointRefusal =
  | "endpoint_invalid"
  | "endpoint_not_https"
  | "endpoint_private_host";

export type SaveBackupDestinationRefusal =
  | BackupKeyRefusal
  | BackupEndpointRefusal
  | "secret_required";

export type BackupSecretOptions = {
  key?: SecretKey | null;
};

/** A missing key is a refusal: the owner must learn DiveDay cannot hold a credential safely. */
function resolveBackupKey(options: BackupSecretOptions): SecretKey | BackupKeyRefusal {
  return resolveSecretKey(options.key);
}

const PRIVATE_HOST_PATTERNS = [
  /^localhost$/i,
  /^127\./,
  /^0\.0\.0\.0$/,
  /^10\./,
  /^192\.168\./,
  /^172\.(1[6-9]|2\d|3[01])\./,
  /^169\.254\./,
  /^\[::1?\]$/,
  /^\[f[cd][0-9a-f]{2}:/i,
  /^\[fe80:/i,
  // IPv4-mapped IPv6.
  /^\[::ffff:/i,
  /\.(local|internal|localhost)$/i,
];

/**
 * An owner-supplied endpoint is SSRF surface: HTTPS only, no credentials or query, no private hosts by
 * pattern. Resolution is checked at connection time by `putS3Object`'s public-only transport.
 */
export function backupEndpointRefusal(endpoint: string): BackupEndpointRefusal | null {
  let url: URL;
  try {
    url = new URL(endpoint);
  } catch {
    return "endpoint_invalid";
  }
  if (url.protocol !== "https:") return "endpoint_not_https";
  if (url.username || url.password || url.search || url.hash) return "endpoint_invalid";
  if (PRIVATE_HOST_PATTERNS.some((pattern) => pattern.test(url.hostname))) {
    return "endpoint_private_host";
  }
  return null;
}

export async function getShopBackupDestination(
  db: DbExecutor,
  shopId: string,
): Promise<ShopBackupDestination | null> {
  const [row] = await db
    .select()
    .from(shopBackupDestinations)
    .where(eq(shopBackupDestinations.shopId, shopId))
    .limit(1);
  return row ?? null;
}

export type SaveBackupDestinationInput = {
  shopId: string;
  endpoint: string;
  region: string;
  bucket: string;
  prefix?: string | null;
  accessKeyId: string;
  /** Blank on update keeps the stored secret (the form never echoes it); blank on first save is refused. */
  secretAccessKey?: string | null;
  now?: Date;
};

export type SaveBackupDestinationResult =
  | { status: "saved"; destination: ShopBackupDestination }
  | { status: "refused"; reason: SaveBackupDestinationRefusal };

export async function recordShopBackupDestination(
  db: DbExecutor,
  input: SaveBackupDestinationInput,
  options: BackupSecretOptions = {},
): Promise<SaveBackupDestinationResult> {
  const endpoint = input.endpoint.trim().replace(/\/+$/, "");
  const endpointRefusal = backupEndpointRefusal(endpoint);
  if (endpointRefusal) return { status: "refused", reason: endpointRefusal };

  const key = resolveBackupKey(options);
  if (typeof key === "string") return { status: "refused", reason: key };

  const now = input.now ?? nowDate();
  const secret = input.secretAccessKey?.trim() || null;
  const existing = await getShopBackupDestination(db, input.shopId);
  if (!secret && !existing) return { status: "refused", reason: "secret_required" };

  const values = {
    shopId: input.shopId,
    endpoint,
    region: input.region.trim(),
    bucket: input.bucket.trim(),
    prefix: input.prefix?.trim().replace(/^\/+|\/+$/g, "") ?? "",
    accessKeyId: input.accessKeyId.trim(),
    updatedAt: now,
  };
  const sealed = secret ? { secretAccessKeySealed: sealSecret(secret, key) } : {};

  const [destination] = await db
    .insert(shopBackupDestinations)
    .values({
      ...values,
      // The insert arm runs only when `existing` was null, which already refused a blank secret.
      secretAccessKeySealed: secret ? sealSecret(secret, key) : "",
      connectedAt: now,
    })
    .onConflictDoUpdate({
      target: shopBackupDestinations.shopId,
      // `connectedAt` survives a re-save; `verifiedAt` does not until a delivery lands.
      set: { ...values, ...sealed, verifiedAt: null },
    })
    .returning();
  return { status: "saved", destination: mustExist(destination, "the saved backup destination") };
}

/** Holding a credential a shop revoked serves nobody. Delivery history stays. */
export async function disconnectShopBackupDestination(
  db: DbExecutor,
  shopId: string,
): Promise<boolean> {
  const deleted = await db
    .delete(shopBackupDestinations)
    .where(eq(shopBackupDestinations.shopId, shopId))
    .returning({ shopId: shopBackupDestinations.shopId });
  return deleted.length > 0;
}

export async function markShopBackupVerified(
  db: DbExecutor,
  shopId: string,
  now: Date = nowDate(),
): Promise<void> {
  await db
    .update(shopBackupDestinations)
    .set({ verifiedAt: now, updatedAt: now })
    .where(eq(shopBackupDestinations.shopId, shopId));
}

/** Null when the secret cannot be opened. Internal: only `run-backup.ts`, at upload. */
export function openBackupCredentials(
  destination: ShopBackupDestination,
  options: BackupSecretOptions = {},
): S3Credentials | null {
  const key = resolveBackupKey(options);
  if (typeof key === "string") return null;
  const secretAccessKey = openSecret(destination.secretAccessKeySealed, key);
  if (!secretAccessKey) return null;
  return { accessKeyId: destination.accessKeyId, secretAccessKey };
}
