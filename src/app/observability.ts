/** What leaves for Sentry and the other telemetry vendors. */
import type * as Sentry from "@sentry/nextjs";
import { redactCapabilityUrl } from "@/lib/platform/capability-urls";

/** Capability URLs taken out of Sentry breadcrumbs (navigation, fetch, xhr). */
export function redactBreadcrumb(breadcrumb: Sentry.Breadcrumb): Sentry.Breadcrumb {
  const data = breadcrumb.data;
  if (!data) return breadcrumb;
  if (breadcrumb.category === "navigation") {
    if (typeof data.from === "string") data.from = redactCapabilityUrl(data.from);
    if (typeof data.to === "string") data.to = redactCapabilityUrl(data.to);
  }
  if (
    (breadcrumb.category === "xhr" || breadcrumb.category === "fetch") &&
    typeof data.url === "string"
  ) {
    data.url = redactCapabilityUrl(data.url);
  }
  return breadcrumb;
}

/**
 * A request's query string on its own, through the same redaction as a URL. Sentry's server
 * request-data integration records it apart from `url`, so a capability query parameter (`?setup=`,
 * `?handoff=`, `?preview=`…) left there would reach Sentry even with the URL redacted.
 */
function redactQueryString(
  query: NonNullable<Sentry.ErrorEvent["request"]>["query_string"],
): NonNullable<Sentry.ErrorEvent["request"]>["query_string"] {
  if (typeof query === "string") {
    const bare = query.startsWith("?") ? query.slice(1) : query;
    return redactCapabilityUrl(`/?${bare}`).replace(/^\/\?/, "");
  }
  const pairs = Array.isArray(query) ? query : Object.entries(query ?? {});
  const redacted = new URLSearchParams(
    redactCapabilityUrl(`/?${new URLSearchParams(pairs).toString()}`).replace(/^\/\?/, ""),
  );
  return Array.isArray(query) ? [...redacted.entries()] : Object.fromEntries(redacted.entries());
}

/**
 * What the Sentry SDKs collect, for both `Sentry.init` calls (`src/instrumentation.ts`,
 * `src/app/sentry-client.ts`).
 */
export const SENTRY_DATA_COLLECTION = {
  httpBodies: [],
  cookies: false,
  userInfo: true,
  stackFrameVariables: false,
  databaseQueryData: false,
} satisfies NonNullable<Parameters<typeof Sentry.init>[0]>["dataCollection"];

/** Request headers that carry a credential, compared lower-cased. */
const CREDENTIAL_HEADERS = new Set(["cookie", "authorization", "stripe-signature"]);

/**
 * Redaction applied to every Sentry event: capability URLs in the URL, query string and referer
 * taken out, and the body, cookies, environment and credential headers deleted outright, the second
 * layer behind `SENTRY_DATA_COLLECTION` for anything an integration attaches regardless.
 */
export function redactEvent(raw: Sentry.ErrorEvent): Sentry.ErrorEvent {
  // Native Sentry rules scrub messages, but verified stack filenames bypass them.
  const event = raw.exception?.values
    ? {
        ...raw,
        exception: {
          ...raw.exception,
          values: raw.exception.values.map((error) => ({
            ...error,
            ...(error.stacktrace && {
              stacktrace: {
                ...error.stacktrace,
                frames: error.stacktrace.frames?.map((frame) => ({
                  ...frame,
                  ...(frame.filename && { filename: redactCapabilityUrl(frame.filename) }),
                  ...(frame.abs_path && { abs_path: redactCapabilityUrl(frame.abs_path) }),
                })),
              },
            }),
          })),
        },
      }
    : raw;
  const request = event.request;
  if (!request) return event;
  if (request.url) {
    request.url = redactCapabilityUrl(request.url);
  }
  if (request.query_string) {
    request.query_string = redactQueryString(request.query_string);
  }
  delete request.data;
  delete request.cookies;
  delete request.env;
  const headers = request.headers;
  if (headers) {
    for (const [key, value] of Object.entries(headers)) {
      const name = key.toLowerCase();
      if (CREDENTIAL_HEADERS.has(name)) delete headers[key];
      else if (name === "referer") headers[key] = redactCapabilityUrl(value);
    }
  }
  return event;
}
