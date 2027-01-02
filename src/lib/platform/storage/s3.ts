import { randomBytes } from "node:crypto";
import { z } from "zod";
import { type Environment, liveEnvironment } from "@/lib/platform/env";
import { thrownErrorToken } from "@/lib/platform/error-token";
import { log } from "@/lib/platform/log";
import { nowDate } from "@/lib/time/clock";
import { encodeS3KeyPath, sha256S3Payload, signS3RequestHeaders } from "../s3-signing";
import type { ImageStorageProvider, ImageUpload, StoredImage } from "./index";

export { encodeS3KeyPath } from "../s3-signing";

export const s3StorageConfigSchema = z.object({
  bucket: z.string().trim().min(1),
  region: z.string().trim().min(1),
  accessKeyId: z.string().trim().min(1),
  secretAccessKey: z.string().trim().min(1),
  publicUrlBase: z.string().trim().pipe(z.url()).optional(),
});

export type S3StorageConfig = z.infer<typeof s3StorageConfigSchema>;

export function mediaStorageConfigFromEnvironment(env: Environment = liveEnvironment()) {
  return s3StorageConfigSchema.safeParse({
    bucket: env.MEDIA_BUCKET_NAME,
    region: env.MEDIA_AWS_REGION,
    accessKeyId: env.MEDIA_AWS_ACCESS_KEY_ID,
    secretAccessKey: env.MEDIA_AWS_SECRET_ACCESS_KEY,
    publicUrlBase: env.MEDIA_PUBLIC_URL_BASE,
  });
}

export function signS3Request(input: {
  method: string;
  url: URL;
  headers?: Record<string, string>;
  payloadSha256Hex: string;
  accessKeyId: string;
  secretAccessKey: string;
  region: string;
  now?: Date;
}): Record<string, string> {
  return signS3RequestHeaders({
    ...input,
    now: input.now ?? nowDate(),
  });
}

function safeName(filename: string): string {
  const cleaned = filename
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9._-]+/g, "-");
  return cleaned.replace(/^-+|-+$/g, "").slice(0, 80) || "image";
}

export type S3Fetch<Read extends keyof Response = "ok" | "status"> = (
  url: URL,
  init: RequestInit,
) => Promise<Pick<Response, Read>>;

function toBlobBody(bytes: ArrayBuffer | Buffer): Blob {
  const view = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  const copy = new Uint8Array(view.length);
  copy.set(view);
  return new Blob([copy]);
}

export function s3ImageStorageProvider(
  config: S3StorageConfig,
  fetchImpl: S3Fetch = fetch,
): ImageStorageProvider {
  return {
    async upload(input: ImageUpload): Promise<StoredImage> {
      const suffix = randomBytes(16).toString("base64url");
      const key = `${input.keyPrefix}/${suffix}-${safeName(input.filename)}`;
      const s3Host = `${config.bucket}.s3.${config.region}.amazonaws.com`;
      const url = new URL(`https://${s3Host}/${encodeS3KeyPath(key)}`);

      const payloadSha256Hex = sha256S3Payload(input.bytes);
      const signedHeaders = signS3Request({
        method: "PUT",
        url,
        headers: { "content-type": input.contentType },
        payloadSha256Hex,
        accessKeyId: config.accessKeyId,
        secretAccessKey: config.secretAccessKey,
        region: config.region,
      });

      try {
        const response = await fetchImpl(url, {
          method: "PUT",
          headers: signedHeaders,
          body: toBlobBody(input.bytes),
        });

        if (!response.ok) return { status: "failed" };

        const publicUrl = config.publicUrlBase
          ? `${config.publicUrlBase.replace(/\/+$/, "")}/${key}`
          : `https://${config.bucket}.s3.${config.region}.amazonaws.com/${key}`;

        return { status: "stored", url: publicUrl };
      } catch (error) {
        // The error's name only: its message can carry the signed URL.
        log("storage.upload_threw", "warn", {
          errorCode: error instanceof Error ? error.name : "unknown_error",
        });
        return { status: "failed" };
      }
    },
  };
}

/** The configured public base and the bucket's own REST endpoints. */
function configuredOrigins(config: S3StorageConfig): string[] {
  const origins = [
    `https://${config.bucket}.s3.${config.region}.amazonaws.com`,
    `https://${config.bucket}.s3.amazonaws.com`,
  ];
  if (config.publicUrlBase) {
    try {
      origins.push(new URL(config.publicUrlBase).origin);
    } catch {
      // Unparseable configuration; the bucket endpoints above still apply.
    }
  }
  return origins;
}

/**
 * Deletes an object by URL, only when the URL's origin is ours: keys are namespaced by content type,
 * not shop, so a pasted URL must never address another shop's object.
 */
export async function deleteS3Image(
  url: string,
  config: S3StorageConfig,
  fetchImpl: S3Fetch = fetch,
): Promise<{ ok: true } | { ok: false; error: string }> {
  try {
    const parsedUrl = new URL(url);
    if (!configuredOrigins(config).includes(parsedUrl.origin)) {
      return { ok: false, error: "url is not on the configured media host" };
    }
    const key = decodeURIComponent(parsedUrl.pathname.replace(/^\/+/, ""));
    const s3Host = `${config.bucket}.s3.${config.region}.amazonaws.com`;
    const encodedKey = encodeS3KeyPath(key);
    const deleteUrl = new URL(`https://${s3Host}/${encodedKey}`);
    // The object deleted must be the object named: `URL` folds dot segments, so encoded separators
    // (`recap%2F..%2Fimport-waivers`) fold on the way into the signature. Compared against the key.
    // Not reachable today, but the deletion ledger must stay true.
    if (deleteUrl.pathname !== `/${encodedKey}`) {
      return { ok: false, error: "url does not name the object it would delete" };
    }

    const signedHeaders = signS3Request({
      method: "DELETE",
      url: deleteUrl,
      payloadSha256Hex: sha256S3Payload(""),
      accessKeyId: config.accessKeyId,
      secretAccessKey: config.secretAccessKey,
      region: config.region,
    });

    const response = await fetchImpl(deleteUrl, {
      method: "DELETE",
      headers: signedHeaders,
    });

    if (!response.ok && response.status !== 404) {
      return { ok: false, error: `provider responded ${response.status}` };
    }
    return { ok: true };
  } catch (error) {
    // A code or a class, never the thrown message.
    return { ok: false, error: `delete threw ${thrownErrorToken(error)}` };
  }
}

/**
 * Reads one private object (a physician's evaluation has no public URL), for one permission-gated
 * route. The origin check decides which stored rows are acted on; the host is rebuilt from config.
 */
export async function readS3Object(
  url: string,
  config: S3StorageConfig,
  options: { prefix: string },
  fetchImpl: S3Fetch<"ok" | "status" | "arrayBuffer" | "headers"> = fetch,
): Promise<{ ok: true; bytes: ArrayBuffer; contentType: string } | { ok: false; error: string }> {
  try {
    const parsedUrl = new URL(url);
    if (!configuredOrigins(config).includes(parsedUrl.origin)) {
      return { ok: false, error: "url is not on the configured media host" };
    }
    const key = decodeURIComponent(parsedUrl.pathname.replace(/^\/+/, ""));
    const s3Host = `${config.bucket}.s3.${config.region}.amazonaws.com`;
    const getUrl = new URL(`https://${s3Host}/${encodeS3KeyPath(key)}`);
    // Checked on the path that will be signed: encoded separators fold after a key check.
    if (!getUrl.pathname.startsWith(`/${options.prefix}/`)) {
      return { ok: false, error: "url is not in the expected prefix" };
    }

    const signedHeaders = signS3Request({
      method: "GET",
      url: getUrl,
      payloadSha256Hex: sha256S3Payload(""),
      accessKeyId: config.accessKeyId,
      secretAccessKey: config.secretAccessKey,
      region: config.region,
    });

    const response = await fetchImpl(getUrl, {
      method: "GET",
      headers: signedHeaders,
      cache: "no-store",
    });
    if (!response.ok) return { ok: false, error: `provider responded ${response.status}` };
    return {
      ok: true,
      bytes: await response.arrayBuffer(),
      // What S3 was told at upload, verified against the bytes then.
      contentType: response.headers.get("content-type") ?? "application/octet-stream",
    };
  } catch (error) {
    return { ok: false, error: `read threw ${thrownErrorToken(error)}` };
  }
}
