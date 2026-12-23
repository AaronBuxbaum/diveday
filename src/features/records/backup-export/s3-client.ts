import { publicOnlyFetch } from "@/features/platform/net";
import {
  encodeS3KeyPath,
  encodeS3KeySegment,
  sha256S3Payload,
  signS3RequestHeaders,
} from "@/lib/platform/s3-signing";

export { encodeS3KeyPath } from "@/lib/platform/s3-signing";

/**
 * A minimal S3-compatible client: SigV4 over `fetch`, PUT only, hand-signed with `node:crypto`. The AWS
 * SDK's credential resolution must never run against a shop's credential
 * (ADR 20260804-shop-owned-backup-export). Pinned by AWS's SigV4 examples in `s3-client.test.ts`.
 */

export type S3Credentials = {
  accessKeyId: string;
  secretAccessKey: string;
};

export type SignRequestInput = {
  method: string;
  url: URL;
  headers?: Record<string, string>;
  payloadSha256Hex: string;
  credentials: S3Credentials;
  region: string;
  now: Date;
};

/** Pure, so the AWS test vectors assert it byte for byte. */
export function signS3Request(input: SignRequestInput): Record<string, string> {
  // The pathname arrives segment-encoded; signed as sent.
  return signS3RequestHeaders({
    ...input,
    accessKeyId: input.credentials.accessKeyId,
    secretAccessKey: input.credentials.secretAccessKey,
  });
}

/** Coarse codes the UI translates (ADR 20260731-domain-layer-copy-leaks). The response body is untrusted and never read. */
export type BackupUploadErrorCode =
  | "upload_unauthorized"
  | "bucket_not_found"
  | "upload_rejected"
  | "network_unreachable";

export type PutObjectResult = { ok: true } | { ok: false; errorCode: BackupUploadErrorCode };

const UPLOAD_TIMEOUT_MS = 120_000;

/**
 * `path` (default) is portable across R2, B2 and MinIO; `virtual-hosted` is what AWS S3 wants, since path
 * style is deprecated there. `signS3Request` signs the host and path as sent either way.
 */
export type S3Addressing = "path" | "virtual-hosted";

export type PutObjectInput = {
  endpoint: string;
  region: string;
  bucket: string;
  key: string;
  body: Uint8Array;
  contentType: string;
  credentials: S3Credentials;
  now: Date;
  addressing?: S3Addressing;
  /**
   * Tests only. The default `publicOnlyFetch` refuses private addresses at connection time: what the saved
   * hostname resolves to is the DNS owner's choice.
   */
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
};

export function s3ObjectUrl(input: {
  endpoint: string;
  bucket: string;
  key: string;
  addressing?: S3Addressing;
}): URL {
  const base = input.endpoint.replace(/\/+$/, "");
  const encodedKey = encodeS3KeyPath(input.key);
  if (input.addressing !== "virtual-hosted") {
    return new URL(`${base}/${encodeS3KeySegment(input.bucket)}/${encodedKey}`);
  }
  // A bucket name is DNS-safe already; encoding it would yield a host that does not resolve.
  const url = new URL(base);
  url.host = `${input.bucket}.${url.host}`;
  url.pathname = `/${encodedKey}`;
  return url;
}

function requestBody(bytes: Uint8Array): Uint8Array<ArrayBuffer> {
  const { buffer, byteOffset, byteLength } = bytes;
  return buffer instanceof ArrayBuffer
    ? new Uint8Array(buffer, byteOffset, byteLength)
    : new Uint8Array(bytes);
}

/** Never throws. A refused private address is `network_unreachable`. */
export async function putS3Object(input: PutObjectInput): Promise<PutObjectResult> {
  const fetchImpl = input.fetchImpl ?? publicOnlyFetch();
  const url = s3ObjectUrl(input);

  const headers = signS3Request({
    method: "PUT",
    url,
    headers: { "content-type": input.contentType },
    payloadSha256Hex: sha256S3Payload(input.body),
    credentials: input.credentials,
    region: input.region,
    now: input.now,
  });

  const controller = new AbortController();
  // allow-effects: over the limit when the rule was set
  const timeout = setTimeout(() => controller.abort(), input.timeoutMs ?? UPLOAD_TIMEOUT_MS);
  try {
    const response = await fetchImpl(url, {
      method: "PUT",
      headers,
      body: requestBody(input.body),
      signal: controller.signal,
      // Never follow a redirect: it could bounce the signed PUT to an address the private-host check refused.
      redirect: "manual",
    });
    // The body is never read; release the connection.
    await response.body?.cancel().catch(() => undefined);
    if (response.ok) return { ok: true };
    if (response.status === 401 || response.status === 403) {
      return { ok: false, errorCode: "upload_unauthorized" };
    }
    if (response.status === 404) return { ok: false, errorCode: "bucket_not_found" };
    return { ok: false, errorCode: "upload_rejected" };
  } catch {
    return { ok: false, errorCode: "network_unreachable" };
  } finally {
    clearTimeout(timeout);
  }
}
