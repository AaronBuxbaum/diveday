import { type Environment, liveEnvironment } from "./env";

/** No imports at all, so client components and `next.config.ts` can reach it without `sharp`. */

/**
 * The origins our own media could have been written to, from the configured bucket: a provider
 * suffix is not an identity, and the ingest allowlist, the export SSRF guard and deletion rest on this.
 */
export function managedStorageOrigins(env: Environment = liveEnvironment()): string[] {
  const origins: string[] = [];
  const base = toOrigin(env.MEDIA_PUBLIC_URL_BASE?.trim());
  if (base) origins.push(base);

  const bucket = env.MEDIA_BUCKET_NAME?.trim();
  const region = env.MEDIA_AWS_REGION?.trim();
  if (bucket && S3_BUCKET_NAME.test(bucket)) {
    origins.push(`https://${bucket}.s3.amazonaws.com`);
    if (region && AWS_REGION.test(region)) {
      origins.push(`https://${bucket}.s3.${region}.amazonaws.com`);
    }
  }
  return [...new Set(origins)];
}

/**
 * A bucket name is spliced into a hostname, so it must not introduce a different host and make
 * {@link isManagedStorageUrl} and {@link managedImageRemotePatterns} disagree.
 */
const S3_BUCKET_NAME = /^[a-z0-9][a-z0-9.-]{1,61}[a-z0-9]$/;

/** Mirrors `AWS_REGION` in `content-security-policy.ts`. */
const AWS_REGION = /^[a-z]{2}(-gov)?-[a-z]+-\d$/;

/** A parsed origin, or null; `URL.origin` is the string `"null"` for an opaque origin. */
function toOrigin(value: string | undefined): string | null {
  if (!value) return null;
  try {
    const { origin } = new URL(value);
    return origin === "null" ? null : origin;
  } catch {
    return null;
  }
}

/** Whether our own provider could have stored `url`; with no storage configured, nothing is. */
export function isManagedStorageUrl(url: string, env: Environment = liveEnvironment()): boolean {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return false;
  }
  if (parsed.protocol !== "https:") return false;
  return managedStorageOrigins(env).includes(parsed.origin);
}

/**
 * One https `next/image` remote pattern per managed origin, the same list
 * {@link isManagedStorageUrl} keeps, so the optimizer never fetches an arbitrary bucket. Empty with
 * no storage configured: seed images are root-relative.
 */
export function managedImageRemotePatterns(
  env: Environment = liveEnvironment(),
): { protocol: "https"; hostname: string; port: string; pathname: "/**" }[] {
  return managedStorageOrigins(env).flatMap((origin) => {
    const url = toUrl(origin);
    if (url?.protocol !== "https:") return [];
    return [
      {
        protocol: "https" as const,
        hostname: url.hostname,
        port: url.port,
        pathname: "/**" as const,
      },
    ];
  });
}

/** Belt beside {@link toOrigin}: cannot fire today, but a throwing config file takes the build down. */
function toUrl(value: string): URL | null {
  try {
    return new URL(value);
  } catch {
    return null;
  }
}
