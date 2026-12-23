import { isIP } from "node:net";
import {
  isPrivateAddressError,
  isUnsafeAddress,
  publicOnlyFetch,
  type ResolvedAddress,
  type ResolveHost,
  resolveHost,
} from "@/features/platform/net";
import { type Environment, liveEnvironment } from "@/lib/platform/env";
import { externalHttpBlocked, type Fetch } from "@/lib/platform/seam";
import {
  type ImageUpload,
  isManagedStorageUrl,
  MAX_IMAGE_BYTES,
  type StoredImage,
} from "@/lib/platform/storage";

/** Fetches a staff-pasted image URL once, server-side, through the same pipeline as uploads (`storeImage`), so public pages render a first-party URL (CR-020). Anything not plain http(s), private, redirecting or invalid is rejected, never kept raw. */

export type IngestResult =
  | { status: "stored"; url: string }
  | { status: "unchanged"; url: string }
  | { status: "blocked" }
  | { status: "not_configured" }
  | { status: "failed" };

/** Aborts early rather than trusting Content-Length. */
async function readBounded(response: Response, maxBytes: number): Promise<ArrayBuffer | null> {
  if (!response.body) {
    const buffer = await response.arrayBuffer();
    return buffer.byteLength > maxBytes ? null : buffer;
  }
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > maxBytes) {
      await reader.cancel().catch(() => undefined);
      return null;
    }
    chunks.push(value);
  }
  const out = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    out.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return out.buffer;
}

const FETCH_TIMEOUT_MS = 10_000;

export async function ingestImageUrl(
  rawUrl: string,
  store: (upload: Omit<ImageUpload, "keyPrefix">) => Promise<StoredImage>,
  options: {
    fetchImpl?: Fetch;
    lookup?: ResolveHost;
    env?: Environment;
  } = {},
): Promise<IngestResult> {
  if (rawUrl.startsWith("/")) return { status: "unchanged", url: rawUrl };
  if (isManagedStorageUrl(rawUrl, options.env ?? liveEnvironment())) {
    return { status: "unchanged", url: rawUrl };
  }

  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    return { status: "blocked" };
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return { status: "blocked" };

  // `DIVEDAY_DISABLE_EXTERNAL_HTTP` keeps e2e off live hosts. A literal IP is exempt: it needs no DNS, and the SSRF e2e test (dive-sites.spec.ts) uses a loopback literal to exercise the real `isUnsafeAddress`.
  const lookup = options.lookup ?? resolveHost;
  if (externalHttpBlocked(liveEnvironment(), lookup, resolveHost) && !isIP(parsed.hostname)) {
    return { status: "failed" };
  }
  let addresses: ResolvedAddress[];
  try {
    addresses = await lookup(parsed.hostname);
  } catch {
    return { status: "failed" };
  }
  if (addresses.length === 0) return { status: "failed" };
  // The early refusal only; the rebinding guard is the transport, which checks the address it connects to.
  if (addresses.some(({ address }) => isUnsafeAddress(address))) return { status: "blocked" };

  const fetchImpl = options.fetchImpl ?? publicOnlyFetch({ resolve: lookup });
  // One budget for headers and body: a trickling body must not hold the save open.
  const controller = new AbortController();
  // allow-effects: over the limit when the rule was set
  const timeout = setTimeout(() => controller.abort(), FETCH_TIMEOUT_MS);
  let response: Response;
  let bytes: ArrayBuffer | null;
  try {
    try {
      response = await fetchImpl(parsed.toString(), {
        // A redirect to an internal address is the classic SSRF bypass.
        redirect: "manual",
        signal: controller.signal,
        headers: { "user-agent": "DiveDayImageIngest/1.0" },
      });
    } catch (error) {
      return isPrivateAddressError(error) ? { status: "blocked" } : { status: "failed" };
    }
    // An unread body holds the connection open.
    const release = async () => {
      await response.body?.cancel().catch(() => undefined);
    };
    if (response.status >= 300 && response.status < 400) {
      await release();
      return { status: "blocked" };
    }
    if (!response.ok) {
      await release();
      return { status: "failed" };
    }
    const contentLength = Number(response.headers.get("content-length"));
    if (Number.isFinite(contentLength) && contentLength > MAX_IMAGE_BYTES) {
      await release();
      return { status: "failed" };
    }
    try {
      bytes = await readBounded(response, MAX_IMAGE_BYTES);
    } catch {
      return { status: "failed" };
    }
  } finally {
    clearTimeout(timeout);
  }
  if (bytes === null) return { status: "failed" };

  const contentType = response.headers.get("content-type")?.split(";")[0]?.trim() ?? "";
  const filename = parsed.pathname.split("/").filter(Boolean).pop() ?? "image";

  const stored = await store({ filename, contentType, bytes });
  if (stored.status === "not_configured") return { status: "not_configured" };
  if (stored.status !== "stored") return { status: "failed" };
  return { status: "stored", url: stored.url };
}
