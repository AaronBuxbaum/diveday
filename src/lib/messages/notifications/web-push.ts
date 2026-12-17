import * as webpush from "web-push";
import { type Environment, liveEnvironment } from "@/lib/platform/env";

/**
 * Web Push transport for the manifest's third refresh trigger (ADR 20260804-manifest-web-push): signs,
 * posts and classifies one message; when to send lives in `src/db/messages/push-subscriptions.ts`.
 */

/** The device credential a push is addressed to. Never logged, never returned to a client. */
export interface WebPushTarget {
  endpoint: string;
  p256dh: string;
  auth: string;
}

/** `gone` (404/410) means delete the subscription; everything else is `failed`, left best-effort. */
export type WebPushResult = { status: "sent" } | { status: "gone" } | { status: "failed" };

export interface WebPushConfig {
  publicKey: string;
  privateKey: string;
  /** VAPID contact, a `mailto:` or `https:` URL the push service can reach us at. */
  subject: string;
}

/** Read per call so a missing key degrades to "push off" (null) rather than throwing at import. */
export function webPushConfig(env: Environment = liveEnvironment()): WebPushConfig | null {
  // The e2e fleet sets committed fixture VAPID keys; never make live outbound POSTs with them.
  if (env.DIVEDAY_DISABLE_EXTERNAL_HTTP === "1") return null;
  const publicKey = env.VAPID_PUBLIC_KEY;
  const privateKey = env.VAPID_PRIVATE_KEY;
  const subject = env.VAPID_SUBJECT;
  if (!publicKey || !privateKey || !subject) return null;
  return { publicKey, privateKey, subject };
}

/** Ten minutes: past that, a roll-call change is stale enough not to be worth waking a phone for. */
export const WEB_PUSH_TTL_SECONDS = 600;

/**
 * Hard ceiling on one send: the socket `timeout` stops a silent service, and the wall-clock race in
 * `sendWebPush` stops a trickling one. The fan-out is awaited by `recordRollCall`, so a hang would
 * block a captain's "Boarded" tap.
 */
export const WEB_PUSH_TIMEOUT_MS = 5_000;

/** Resolves to `onTimeout` if `work` has not settled within `ms`, without leaving a live timer. */
async function withTimeout<T>(work: Promise<T>, ms: number, onTimeout: T): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      work,
      new Promise<T>((resolve) => {
        timer = setTimeout(() => resolve(onTimeout), ms);
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

/**
 * The push services an endpoint may name: an SSRF boundary, since the server POSTs to a
 * browser-supplied URL. A service not listed degrades to "push unavailable"; SSE and the interval remain.
 */
const ALLOWED_PUSH_HOSTS = [
  "fcm.googleapis.com",
  "android.googleapis.com",
  "updates.push.services.mozilla.com",
  "web.push.apple.com",
  "notify.windows.com",
] as const;

/** Cap before parsing: a URL is a string from the network, and these run ~200 chars. */
const MAX_ENDPOINT_LENGTH = 2048;

export function isAllowedPushEndpoint(endpoint: string): boolean {
  if (endpoint.length > MAX_ENDPOINT_LENGTH) return false;
  let url: URL;
  try {
    url = new URL(endpoint);
  } catch {
    return false;
  }
  if (url.protocol !== "https:") return false;
  // Exact host or a dot-anchored subdomain (`<region>.notify.windows.com`), so lookalikes cannot match.
  return ALLOWED_PUSH_HOSTS.some(
    (host) => url.hostname === host || url.hostname.endsWith(`.${host}`),
  );
}

/**
 * The public key to hand a browser, or null. Requires all three variables so a half-configured deploy
 * collects no unusable credentials; ignores `DIVEDAY_DISABLE_EXTERNAL_HTTP` so e2e still renders the control.
 */
export function webPushPublicKey(env: Environment = liveEnvironment()): string | null {
  if (!env.VAPID_PUBLIC_KEY || !env.VAPID_PRIVATE_KEY || !env.VAPID_SUBJECT) return null;
  return env.VAPID_PUBLIC_KEY;
}

/** Injectable for tests — the real one posts to a third-party push service. */
export type SendNotification = (
  subscription: webpush.PushSubscription,
  payload: string,
  options: webpush.RequestOptions,
) => Promise<unknown>;

function statusOf(error: unknown): number | null {
  if (typeof error !== "object" || error === null) return null;
  const status = (error as { statusCode?: unknown }).statusCode;
  return typeof status === "number" ? status : null;
}

/**
 * Send one push; never throws, so the roll-call write that triggered it never fails (ADR
 * 20260804-manifest-web-push). `ttl` is short: a stale manifest push misleads.
 */
export async function sendWebPush(
  target: WebPushTarget,
  payload: unknown,
  config: WebPushConfig,
  send: SendNotification = webpush.sendNotification,
): Promise<WebPushResult> {
  // Re-checked here: the allowlist must hold whatever wrote the row.
  if (!isAllowedPushEndpoint(target.endpoint)) return { status: "failed" };
  try {
    const sent = send(
      { endpoint: target.endpoint, keys: { p256dh: target.p256dh, auth: target.auth } },
      JSON.stringify(payload),
      {
        vapidDetails: {
          subject: config.subject,
          publicKey: config.publicKey,
          privateKey: config.privateKey,
        },
        TTL: WEB_PUSH_TTL_SECONDS,
        timeout: WEB_PUSH_TIMEOUT_MS,
      },
    );
    // A timeout is `failed`, never `gone`: a slow service must not cost a subscription.
    const timedOut = Symbol("timed-out");
    const outcome = await withTimeout<unknown>(sent, WEB_PUSH_TIMEOUT_MS, timedOut);
    if (outcome === timedOut) return { status: "failed" };
    return { status: "sent" };
  } catch (error) {
    const status = statusOf(error);
    // 404/410: the endpoint is retired. A transient 5xx must not delete a live subscription.
    if (status === 404 || status === 410) return { status: "gone" };
    return { status: "failed" };
  }
}
