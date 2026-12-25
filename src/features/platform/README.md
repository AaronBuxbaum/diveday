# platform

Plumbing, not a shop concept. Request and render lifecycle, security headers, cron and webhook
gates, error reporting, caching, storage, the test harness's switches, and the undo and search
machinery every surface shares. A shop person would not name anything here; if they would, it
belongs in another area.

## Owns

- Requests and actions: `server-action.ts` (`defineAction`, `land`, the one way a staff mutation is
  written), `token-action.ts` (`defineTokenAction`, behind a link or on a shop's public pages), `public-action.ts` (`definePublicAction`, with no session and no shop), `staff-shop-route.ts` (`staffShopRoute`, the one way a staff route handler is written; `shopFrom: "session"` for `/shop`, whose URL names no shop), `staff-api-route.ts` (`staffApiRoute`, the door for a staff JSON or file API that answers a status, never a redirect), `staff-callback-route.ts` (`staffCallbackRoute`, the same door for an OAuth start or callback that lands on a settings page), `diver-route.ts` (`diverRoute`, a signed-in diver on one shop's pages), `public-route.ts` (`publicRoute`, open to everyone, saying why), `form-parse.ts`, `form-drafts.ts`, `navigation.ts`, `render-connection.ts`,
  `same-origin.ts`, `settle-with-limit.ts`, `undo.ts`, `undo-subjects.ts`, `search.ts`.
- Security: `content-security-policy.ts`, `security-headers.ts`, `csp-reports.ts`, `cron-auth.ts`,
  `cron-route.ts`, `webhook-route.ts` (`webhookRoute`, `webhookHandshakeRoute`), `beacon-route.ts` (`beaconRoute`), `token-route.ts` (`tokenRoute`), `capped-text.ts`, `webhook-events.ts`, `webhook-refusal.ts`, `sealed-secret-samples.ts`.
- Observability: `sentry-server.ts`, `sentry-browser.ts`, `sentry-dsn.ts`, `log-shipping/`,
  `health.ts`, `platform-status.ts`, `platform-health/` (the `/platform` page), `db-failure.ts`, `usage/`, `usage-alert-ledger.ts`.
- Caching, storage and network: `runtime-cache.ts`, `shops-cached.ts`, `shop-tick/`, `storage/`,
  `net/`, `address-lookup-aws.ts`.
- The device: `device-text-size.ts`; the home-screen offer is `src/components/home-screen-install.ts`.
- The test harness: `e2e-port.ts`, `e2e-test-routes/`, `test-clock.ts`.

## Invariants

- `defineAction` runs session, then every gate, then the form, then `run`, then one revalidate and
  redirect; every refusal throws. A notice code is spelled once, at its `land(…)`.
- `definePublicAction` and `definePublicAnswer` parse the input, then spend every limit the action names together,
  so which one tripped never shows; a refused limit is answered before refused input, and only then `run`.
  An action with no limit of its own says who spends it (`spent-by-auth-endpoint`) or that there is `nothing-to-guard`.
- `staffShopRoute` answers a route's `before` refusal, then the session, then a 404 unless the URL's
  `shopSlug` is the session's shop's slug, then the `refusal` for a missing `allow` capability (words are a 403, a
  notice is a redirect inside the shop), and only then `run`.
- `cronRoute` checks the bearer secret, then a route's `prepare`, whose `Response` is the answer with no Sentry check-in
  (a dark deployment, a by-hand rerun), and only then checks in and calls `run`. `signals` names the log codes, Sentry
  tag and error body where a route's differ from the ones its `id` derives.
- `diverRoute` answers 404 for a slug that is no shop, then a 303 to that shop's sign-in without a live diver session
  there, and only then `run`.
- `webhookHandshakeRoute` echoes a verified challenge as plain text and answers a bodiless 403 to anything else.
- `staffApiRoute` answers a route's `before` refusal, then a 403 for a write from another site, then a 401
  before any database work, then a 404 for a gone shop, then the live roles or the `allow` capability,
  and only then `run`; every refusal is `private, no-store`.
- `webhookRoute` reads the raw body under a cap, then the route's signature check, and answers a logged,
  bodiless 503 (`not_configured`) or 400 before `run` sees anything; `snsWebhookRoute`
  (`src/features/messages/sns-webhook`) is that door for an SNS topic. `beaconRoute` spends the address's limit, then the
  cap, then the parse, and gives every refusal the answer an accepted beacon gets.
- `tokenRoute` spends every limit the route names, then opens the token, and answers 429 or one uncached
  404 before `run`; a token that opens nothing is never told why.
- `staffCallbackRoute` reads the session, then a capability the route must declare, and refuses by
  redirecting to the route's `landing` page with its `refusal` notice, never a 403; only then `run`,
  which checks its own OAuth state and lands every outcome through `land`.
- `render-connection.ts` is for App Router server pages and layouts only; browser reporting and
  instrumentation never import it. `sentry-browser.ts` has no server or framework imports, since
  `src/instrumentation-client.ts` is a browser entrypoint. `sentry-server.ts` loads the SDK only
  when configured, and a failure never breaks the request.
- The e2e test routes stay closed outside the harness.
- `device-text-size.ts` can only increase the root size and leaves unsupported or failed readings
  alone; `src/components/home-screen-install.ts` treats installation as no evidence that an offline manifest is
  saved or fresh, and a failed preference read suppresses the row.
- `runtime-cache.ts`: `shopRowsCacheGeneration` is 0 in a deployment; only the e2e routes that
  rewrite a shop's rows (`/api/test/reset`, `/api/test/shop`) call `expireShopRowsCaches`.
