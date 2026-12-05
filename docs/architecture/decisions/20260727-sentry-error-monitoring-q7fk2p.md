# 20260727-sentry-error-monitoring-q7fk2p — Sentry for error monitoring; Resend for new-account alerts

- **Status:** Accepted
- **Date:** 2026-07-27

## Context

The product owner asked for operational visibility with cost held down: know when someone creates
an account, and know when the app is throwing errors. Nothing in the codebase captured either
before this — `src/app/observability-client.tsx` only wires Vercel Analytics/Speed Insights
(page-view telemetry, not exceptions), and account creation (`src/app/onboard/actions.ts`) only
emailed the new owner, never the founder.

Two different problems, two different fits:

- **New account created** is a single, low-volume, structured event with a known recipient. The
  app already has a paid-for, working outbound-email path (Resend, `src/lib/messages/notifications/`) that
  degrades to `not_configured` gracefully. Adding a second recipient to an existing pipeline is
  free; standing up a whole event pipeline (or a second vendor) for one event type is not.
- **Runtime errors** are unstructured, potentially high-volume, and need deduplication, stack
  traces, and a dashboard to be useful rather than an inbox someone has to triage by hand. That is
  what error-tracking vendors exist for, not something worth hand-rolling well.

## Decision

**New-account alerts ride the existing Resend pipeline.** A new `new_account_alert` notification
kind (`src/lib/messages/notifications/index.ts`, email in `src/lib/messages/notifications/email.ts`) fires once, from
the same post-commit `after()` block in `onboardAction` that already sends the owner's welcome
mail — independent of `APP_HOST` being configured, since it carries no link. It routes to
`alerts@dive.day` (`ALERT_EMAIL`, `src/lib/platform/platform-mail.ts`), a new hosted mailbox alongside
`aaron@` and `legal@` (same pattern as
[20260726-hosted-mailboxes-for-platform-mail](20260726-hosted-mailboxes-for-platform-mail.md)).
Zero new dependency, zero new cost.

**Runtime errors go to Sentry, on its free tier, integrated with `withSentryConfig` in `next.config.ts` for source map uploads.** The SDK initializes client-side via a static import in `src/instrumentation-client.ts` and server-side in `src/instrumentation.ts`. Since Sentry is bundled on every route, a dynamic import is not needed for client initialization. We avoid build-time issues by wrapping the config with `withSentryConfig`, allowing Sentry to upload source maps automatically for production builds using the `SENTRY_AUTH_TOKEN` environment variable.


- `src/app/observability.ts` centralizes the capability-URL redaction hooks, imported by both entry points below.
- `src/instrumentation.ts` (`register()`) calls it server-side and exports `onRequestError`, which
  hands each error to `Sentry.captureRequestError` — the SDK's purpose-built adapter for Next's
  `Instrumentation.onRequestError` hook, covering Server Components, Route Handlers, and Server
  Actions. *Amended 2026-10-12 (code review 2026-10-11, item 22):* both import the SDK only when a
  DSN is set, and the server starts it with `defaultIntegrations: false` and a named list (event
  filters, linked errors, dedupe, request data, uncaught exceptions and rejections, context
  lines, runtime context). An errors-only server has no use for the SDK's OpenTelemetry HTTP and
  fetch instrumentation, console breadcrumbs or local variables, and a static import put its
  runtime in the two largest server chunks of every route. The client side is unchanged.
  *Amended 2026-11-07 (#4145):* `enableOpenTelemetrySetup: false` also keeps the server SDK
  from installing its tracer provider and propagator. A zero sampling rate alone still installs
  them in Next.js, producing context-mismatch warnings on cached renders. Error capture and cron
  check-ins remain enabled.
- `src/instrumentation-client.ts` calls it client-side; the SDK's default `GlobalHandlers`
  integration then covers uncaught exceptions and unhandled promise rejections without any manual
  listener code. *Amended 2026-10-13 (code review 2026-10-13b, item 34):* the browser SDK loads on
  idle (`deferSentry`, `src/features/platform/sentry-browser.ts`), not by a static import. It was
  57 KB of the 221 KB shared first-load floor every route paid before painting; until it arrives,
  two listeners keep up to 20 uncaught errors and rejections and hand them to it, marked unhandled.
  `scripts/perf-budget.mjs` fails a build whose floor carries the SDK's `__SENTRY__` again. The
  sentence above that says a dynamic import is not needed no longer holds.
- `src/app/global-error.tsx` (new — none of `global-error`/`error`/`not-found` existed before this)
  catches a root-layout render crash, the one failure mode `onRequestError` doesn't see because it
  happens client-side after hydration, and reports it via `Sentry.captureException`.
- **`tracesSampleRate: 0`, no session replay.** Errors only. Performance tracing and replay each
  carry their own Sentry quota and their own client bundle weight; neither was asked for, and
  skipping them keeps usage well inside the free tier that motivated "external services, but keep
  costs down" in the first place.
- **Capability URLs are redacted before Sentry ever sees them**, reusing
  `redactCapabilityUrl` (`src/app/observability.ts`) exactly as
  `docs/engineering/capability-telemetry-runbook.md` already requires for Analytics/Speed
  Insights — a `beforeSend`/`beforeBreadcrumb` pair scrubs the event's request URL/referrer and
  navigation/xhr/fetch breadcrumbs. A waiver/ready/recap/verify/reset-password token must not leak
  into a third observability vendor any more than the first two. *Amended 2026-11-10:* that, with
  cookies, request bodies and credential headers, is now the whole of the redaction. Exception
  messages, console breadcrumbs and client addresses were being stripped too (every message read
  `[redacted]`, and webhook and cron failures went as stand-in errors), which left errors
  unreadable. Aaron's standing call is debuggability over speculative privacy worries
  (`.claude/rules/ux-over-hardening.md`); errors now arrive whole.
- Sentry's own alert rules (configured on the Sentry project, not in this repo) are the actual
  "email me when something breaks" — the same division of labor as Resend's dashboard/webhook vs.
  this app's notification code. Point the Sentry project's alert email at `alerts@dive.day`.

## Alternatives considered

- **Full `@sentry/nextjs` wizard setup (`withSentryConfig`, source maps, tunneling).** More
  capability, but couples the build to a plugin whose compatibility with a Next preview major is
  unverified — the exact risk this decision is written to avoid. Revisit once Next 16 is stable and
  the SDK has caught up, or once stack-trace quality on minified bundles becomes a real problem
  without it.
- **Hand-rolled error alerting through Resend** (catch exceptions, email `alerts@dive.day`
  directly, no new dependency). Rejected for the errors half: no deduplication means one repeating
  bug floods the inbox, no stack-trace grouping, no dashboard, no history — the inbox becomes the
  triage tool, which is exactly the failure mode a real error tracker exists to prevent. Still the
  right call for the new-account event, which is genuinely one-shot and low-volume.
- **A single vendor for both signals** (e.g., Sentry's own event/alert API for the signup event
  too). Rejected as unnecessary indirection: the signup event already has a perfectly good delivery
  path, and routing it through Sentry would mean modeling a non-error as an "error" to get it there.

## Consequences

- Two new pieces of external setup, neither built by the app (same shape as the Resend/mailbox
  setup before this): a Sentry account + project (free tier) with `NEXT_PUBLIC_SENTRY_DSN` copied
  into the environment, and the `alerts@dive.day` mailbox created with the mail provider. Both are
  documented in `docs/engineering/monitoring-runbook.md`. Until `NEXT_PUBLIC_SENTRY_DSN` is set,
  every Sentry call is a no-client no-op — same "degrades to not configured" shape as every other
  optional integration in this app.
- Source maps are automatically uploaded on production builds because `withSentryConfig` is integrated in `next.config.ts`.
- `edge` runtime code (`src/proxy.ts`) is not instrumented — `onRequestError` fires for Server
  Components/Route Handlers/Server Actions on the Node runtime this app actually runs on, but a
  throw inside the Auth.js edge middleware itself is not captured. Acceptable for now: that file is
  small, already carries its own header-integrity comments, and adding a third runtime's worth of
  Sentry init was judged not worth the risk for its current size.
- The founder alert inbox and the error-alert inbox are the same address (`alerts@dive.day`) today;
  splitting them is a mailbox-and-Sentry-project-settings change, not a code change, if volume ever
  makes that worth doing.
