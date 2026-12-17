import { z } from "zod";
import { redactCapabilityUrl } from "@/lib/platform/capability-urls";

/**
 * Parsing the two CSP report formats down to four facts, kept out of the route so the shapes are testable: the only body this app reads from an arbitrary browser.
 * Dropped: `script-sample` and line/column (a sample of the flight payload can hold a diver's name); URLs keep only their origin or path, since a `document-uri` is often a capability URL whose path is the token (docs/engineering/capability-telemetry-runbook.md).
 * A report whose source is a browser extension is dropped: nothing here can fix it. A blocked extension resource is kept as `extension` (a script-gadget shape), never its id.
 * The endpoint is public, so directive, blocked keyword and disposition are normalized against the spec's closed sets: anything else becomes `"unknown"`.
 */

const legacyReportSchema = z.object({
  "csp-report": z.object({
    "document-uri": z.string().optional(),
    "effective-directive": z.string().optional(),
    "violated-directive": z.string().optional(),
    "blocked-uri": z.string().optional(),
    "source-file": z.string().optional(),
    disposition: z.string().optional(),
  }),
});

const reportingApiSchema = z.array(
  z.object({
    type: z.string(),
    body: z
      .object({
        documentURL: z.string().optional(),
        effectiveDirective: z.string().optional(),
        blockedURL: z.string().optional(),
        sourceFile: z.string().optional(),
        disposition: z.string().optional(),
      })
      .optional(),
  }),
);

export type CspViolation = {
  directive: string;
  /** An origin, or a keyword a browser sends in place of a URL. */
  blocked: string;
  /** With any capability segment gone. */
  route: string;
  /** Tells the app bundle's `eval` from a third-party script's. */
  source: string;
  /** `report` is for a report-only header, which this app does not send. */
  disposition: "enforce" | "report";
};

function bounded(value: string, max = 120): string {
  return value.length > max ? `${value.slice(0, max)}...` : value;
}

/** Every directive the builder can name plus the CSP3 ones it might; anything else is a forged report. */
const KNOWN_DIRECTIVES = new Set([
  "default-src",
  "script-src",
  "script-src-elem",
  "script-src-attr",
  "style-src",
  "style-src-elem",
  "style-src-attr",
  "img-src",
  "font-src",
  "connect-src",
  "frame-src",
  "frame-ancestors",
  "worker-src",
  "manifest-src",
  "media-src",
  "object-src",
  "base-uri",
  "form-action",
  "child-src",
  "navigate-to",
  "require-trusted-types-for",
  "trusted-types",
  "upgrade-insecure-requests",
  "sandbox",
]);

/** The CSP spec's "special scheme" keywords, and nothing else. */
const KNOWN_BLOCKED_KEYWORDS = new Set([
  "inline",
  "eval",
  "wasm-eval",
  "data",
  "blob",
  "filesystem",
  "about",
  "self",
]);

function normalizeDisposition(value: string | undefined): "enforce" | "report" {
  return value === "enforce" ? "enforce" : "report";
}

function normalizeDirective(value: string | undefined): string {
  if (!value) return "unknown";
  // Some old builds put the whole source list in `effective-directive`.
  const name = value.trim().split(/\s+/, 1)[0] ?? "";
  return KNOWN_DIRECTIVES.has(name) ? name : "unknown";
}

/** Never a path: a blocked URL can carry a query string. A non-URL outside the closed set is forged. */
function blockedOrigin(value: string | undefined): string {
  if (!value) return "unknown";
  if (!value.includes("://")) {
    return KNOWN_BLOCKED_KEYWORDS.has(value) ? value : "unknown";
  }
  if (isExtensionUrl(value)) return "extension";
  return httpOrigin(value);
}

/** Firefox sometimes sends the bare scheme as the whole `source-file`. */
const EXTENSION_SCHEMES = new Set([
  "chrome-extension",
  "moz-extension",
  "safari-extension",
  "safari-web-extension",
  "ms-browser-extension",
]);

function isExtensionUrl(value: string | undefined): boolean {
  if (!value) return false;
  const scheme = value.trim().split(":", 1)[0]?.toLowerCase() ?? "";
  return EXTENSION_SCHEMES.has(scheme);
}

/** Never a path: an inline script's `source-file` is the document, which on `/waivers/<token>` is the credential. */
function sourceOrigin(value: string | undefined): string {
  if (!value?.includes("://")) return "unknown";
  return httpOrigin(value);
}

/** The URL parser enforces no DNS length limit, so a forged 16 KB hostname is refused here. */
function httpOrigin(value: string): string {
  try {
    const url = new URL(value);
    if (url.protocol !== "https:" && url.protocol !== "http:") return "unknown";
    if (url.hostname.length > 253) return "unknown";
    return url.origin;
  } catch {
    return "unknown";
  }
}

/** Through the shared capability redaction; the query is dropped first, never useful for grouping. */
function reportRoute(value: string | undefined): string {
  if (!value) return "unknown";
  try {
    const path = value.includes("://") ? new URL(value).pathname : value.split("?")[0] || "/";
    return bounded(redactCapabilityUrl(path));
  } catch {
    return "unknown";
  }
}

/** An unparseable body is no violations: the caller answers 204 to everything. */
export function parseCspReports(json: unknown): CspViolation[] {
  const legacy = legacyReportSchema.safeParse(json);
  if (legacy.success) {
    const body = legacy.data["csp-report"];
    if (isExtensionUrl(body["source-file"])) return [];
    return [
      {
        directive: normalizeDirective(body["effective-directive"] || body["violated-directive"]),
        blocked: blockedOrigin(body["blocked-uri"]),
        route: reportRoute(body["document-uri"]),
        source: sourceOrigin(body["source-file"]),
        disposition: normalizeDisposition(body.disposition),
      },
    ];
  }

  const modern = reportingApiSchema.safeParse(json);
  if (!modern.success) return [];
  return modern.data
    .filter((entry) => entry.type === "csp-violation" && entry.body)
    .filter((entry) => !isExtensionUrl(entry.body?.sourceFile))
    .map((entry) => ({
      directive: normalizeDirective(entry.body?.effectiveDirective),
      blocked: blockedOrigin(entry.body?.blockedURL),
      route: reportRoute(entry.body?.documentURL),
      source: sourceOrigin(entry.body?.sourceFile),
      disposition: normalizeDisposition(entry.body?.disposition),
    }));
}
