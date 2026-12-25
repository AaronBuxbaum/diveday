/**
 * Baseline headers via `next.config.ts`'s `headers()`, which covers `/api` and static assets the proxy's matcher excludes.
 * The CSP lives in `src/proxy.ts` (`content-security-policy.ts`): it varies per request, and two CSP headers intersect, so splitting it would make a policy neither file states (ADR 20260824-content-security-policy).
 */

type ConfigHeader = { key: string; value: string };
export type ConfigHeaderRule = { source: string; headers: ConfigHeader[] };

const BASELINE_SECURITY_HEADERS: ConfigHeader[] = [
  // No legitimate plain-HTTP surface, so `preload` is safe.
  { key: "Strict-Transport-Security", value: "max-age=63072000; includeSubDomains; preload" },
  // Stops an uploaded file being sniffed into a script.
  { key: "X-Content-Type-Options", value: "nosniff" },
  // Bearer-token pages get `no-referrer` below (docs/engineering/capability-telemetry-runbook.md).
  { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
  {
    key: "Permissions-Policy",
    value: "camera=(), microphone=(), geolocation=()",
  },
];

export function securityHeaderRules(tokenPrefixes: readonly string[]): ConfigHeaderRule[] {
  return [
    { source: "/:path*", headers: BASELINE_SECURITY_HEADERS },
    // These carry their capability in the path, so even an origin-only referrer has no use.
    // `*` allows zero or more segments: the token page and nested routes.
    ...tokenPrefixes.map((prefix) => ({
      source: `/${prefix}/:token/:rest*`,
      headers: [{ key: "Referrer-Policy", value: "no-referrer" }],
    })),
  ];
}
