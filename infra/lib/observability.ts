/**
 * What DiveDay counts in its own log stream, and what it wakes someone up for.
 *
 * One row per condition. A row is simultaneously a CloudWatch **metric filter**
 * (the count) and a **dashboard widget** (the picture); alarmed rows also have
 * an alarm and email. All are declared once here and expanded in S17 of
 * `infra-stack.ts`. Adding a signal is editing this array; there is deliberately
 * no way to add a graph without stating what it means and who answers it.
 *
 * Why a registry rather than a metric per event code, priced honestly:
 *
 * CloudWatch's *always free* tier -- not a 12-month one, and not dependent on
 * the account's age or plan -- is 10 custom metrics, 10 standard-resolution
 * alarms, 3 dashboards, and 5 GB of log ingestion/archive/Insights scan per
 * month. Past those it is $0.30 per metric, $0.10 per alarm, $3.00 per
 * dashboard, $0.50/GB ingested and $0.12/GB scanned.
 *
 * Ingestion is the half a stranger can move, and the noisiest anonymous line
 * in the app is `public_route.existence_query_refused`. It is bounded at its
 * own emit, per instance, and priced there rather than here -- see
 * `reportRefusedQuery` in `src/proxy.ts`. The number lives in one place; this
 * is the pointer to it.
 *
 * This registry currently declares 25 metrics (16 log signals + 5 web vitals
 * + the mutation-duration metric + the three render-cost metrics, each one metric
 * *permanently* because its filter carries no dimension -- see
 * `MUTATION_DURATION_SIGNAL` and `RENDER_DB_QUERIES_SIGNAL`) and 19 alarms (13 + the 3 alarmed vitals + the
 * 2 SES reputation rates, which alarm on metrics AWS publishes for free, + the
 * external uptime alarm in `UPTIME_TARGETS`, which alarms on a Route 53 metric
 * AWS publishes for the price of the health check itself), so it
 * sits 15 metrics and 9 alarms over the free allowance at about $5.40/month once
 * every metric receives data (15 x $0.30 + 9 x $0.10), plus $2.75/month for the
 * health check the last of those watches. A counted signal without an
 * alarm costs $0.30/month; an alarmed one costs $0.40/month. Those are the real
 * numbers to weigh, not zero and not the free-tier cliff it looks like from the
 * alarm count alone.
 *
 * The rationing still holds at those prices: this app emits ~40 distinct event
 * codes, so a filter per code would be ~$12/month plus ~$4 of alarms, for a set
 * of graphs nobody chose. So the metrics are the handful worth alarming on, and
 * every other code stays queryable through the Logs Insights queries below --
 * cheap rather than free, since a query scans the group it reads. See
 * docs/engineering/cloudwatch-observability-runbook.md.
 *
 * The `events` codes are the exact strings `log()` is called with in `src/`,
 * and `observability.test.ts` fails when one of them no longer appears there.
 * That is the guard the whole design rests on: a metric filter matching a
 * renamed event does not error, it just silently counts zero forever, and an
 * alarm that can never fire is worse than no alarm.
 */

/** Every metric this stack publishes lives here; nothing else writes to it. */
export const METRIC_NAMESPACE = "DiveDay/App";

export interface LogSignal {
  /** CDK construct id fragment and CloudWatch metric name. PascalCase, stable. */
  readonly metricName: string;
  /** Widget heading, and the alarm's own description. Operator-facing. */
  readonly title: string;
  /** Why this is worth a metric rather than a Logs Insights query. */
  readonly why: string;
  /**
   * The `$.event` codes that count. Mutually exclusive with `level` -- a signal
   * is either "these specific things happened" or "anything at this severity".
   */
  readonly events?: readonly string[];
  /** Counts every line at this `$.level`, whatever its event code. */
  readonly level?: "warn" | "error";
  /** Set false for a metric collected for evidence but not alarmed yet. */
  readonly alarm?: boolean;
  /** Datapoints at or above this value in one period raise the alarm. */
  readonly threshold: number;
  /** Alarm evaluation window. CloudWatch's own ceiling is one day. */
  readonly periodMinutes: number;
  /** The first thing to do when it fires. Rendered into the alarm description. */
  readonly response: string;
}

export const LOG_SIGNALS: readonly LogSignal[] = [
  {
    metricName: "WalletPassPushFailures",
    title: "Departure passes are not updating",
    why: "An installed pass must follow a moved or cancelled departure; repeated delivery failures leave old facts on a diver's phone.",
    events: ["wallet_pass.push_failed"],
    threshold: 3,
    periodMinutes: 15,
    response:
      "Read the Wallet passes query, check the platform's credential expiry and issuer access, then rerun the bounded pass. Never copy signing keys or device tokens into an incident report.",
  },
  {
    metricName: "AppErrors",
    title: "Handled errors",
    why:
      "Sentry sees thrown exceptions; these are the ones the app caught and decided about -- a refused " +
      "payment reconciliation, a send that gave up, a prune that failed a table. Nothing else counts them.",
    level: "error",
    threshold: 3,
    periodMinutes: 15,
    response:
      "Open the 'Errors, newest first' saved query and read the event codes. Three in a quarter hour is a pattern, not a blip.",
  },
  {
    metricName: "MoneyPathRefusals",
    title: "Money and records disagree",
    why:
      "Each of these means a payment arrived that the booking record cannot accept: a mismatched Connect " +
      "account, a disqualified checkout, a settled total above the asked amount, a paid-for cancelled seat. " +
      "Every one has a human consequence (a refund owed, a seat sold twice) and none of them throws.",
    events: [
      "checkout.paid_account_mismatch",
      "checkout.paid_disqualified",
      "checkout.settled_total_over_asked",
      "payment.refused_cancelled_booking",
      "payment.refused_final_status_regression",
      "stripe_webhook.claim_release_failed",
    ],
    threshold: 1,
    periodMinutes: 15,
    response:
      "Find the checkout or order id in the log line, then reconcile it against the Stripe dashboard by hand before the shop notices. " +
      "A disqualified checkout is already on the shop's Orders index as money owed back, with a Refund.",
  },
  {
    metricName: "NotificationSendFailures",
    title: "Notifications not sending",
    why:
      "A waiver link or a departure reminder that never left is invisible from inside DiveDay -- the booking " +
      "still looks fine. The send row records it; nothing was watching the rate.",
    events: [
      "notification.ses_send_failed",
      "notification.sns_sms_send_failed",
      "notification.whatsapp_send_failed",
      // Not a provider refusing a message -- a deployment that cannot seal one.
      // With no usable SECRET_ENCRYPTION_KEY the retry queue stores nothing and
      // drains nothing, so every retryable send is dropped and the drain returns
      // having touched no row (issue #1297). Same consequence as the three above
      // and the same page: a waiver link that will never leave.
      "notification.queue_seal_unavailable",
      // The retry queue's own losses (issue #1826). Every point at which a
      // notification is given up for good -- retries spent, a refusal on a
      // retry, a retry that could not be queued, a payload written off -- logs
      // this one code with a `reason`, and no staff screen shows any of it by
      // decision: a password reset or a staff invite has no booking for the
      // Today panel to hang it on, and a staffer could not act on it anyway.
      // So this alarm is the only place the loss is ever reported.
      "notification.send_abandoned",
      // A payload the drain cannot open while a key *is* set: the wrong
      // SECRET_ENCRYPTION_KEY, which `queue_seal_unavailable` cannot see. The
      // row is re-offered daily for a fortnight so a restored key can still
      // send it; this is what tells somebody to restore it inside that window
      // rather than learn about it from the write-off.
      "notification.queue_payload_unreadable",
    ],
    // One, not the five this used to ask for. Every outbound email failed for
    // an unknown stretch before issue #517 and this alarm stayed silent the
    // whole time: at DiveDay's volume a *total* outage produced about seven
    // failures in twenty-four hours, so a 100% failure rate never reached five
    // in any single hour. A raw count cannot see an outage on a low-traffic
    // deployment, and the smaller the shop base the blinder it gets.
    //
    // The cost of one is a page for a single terminal failure. That is
    // acceptable here in a way it would not be for most signals: the SDK
    // already retries throttling and 5xx itself, and a bounce arrives by
    // webhook rather than on this path, so what reaches this line is a send
    // that will never happen -- someone's waiver link -- not a transient blip.
    threshold: 1,
    periodMinutes: 60,
    response:
      "Read the event and error code on the log lines. A provider's send_failed: follow its runbook (ses-email, sms-delivery-receipts, whatsapp-cloud-api). " +
      "queue_seal_unavailable or queue_payload_unreadable: put SECRET_ENCRYPTION_KEY back before the fortnight runs out. " +
      "send_abandoned: the reason field names which loss it was; see the CloudWatch runbook.",
  },
  {
    metricName: "SafetyWriteFailures",
    title: "A roll call or missing-diver step failed",
    why:
      "The crew member sees 'try again' and nobody else hears of it. AppErrors needs three lines in a " +
      "quarter hour, which one boat with one person unmarked never reaches, so here one is enough.",
    events: [
      // Roll call, deck count, pre-departure check, and starting, raising or closing a
      // missing-diver report; the line's action field says which.
      "safety_action.failed",
      "incident.missing_diver_alert_failed",
      "incident.missing_diver_alert_unrecorded",
      "incident.missing_diver_all_clear_failed",
    ],
    threshold: 1,
    periodMinutes: 5,
    response:
      "Read the event and action on the line, then its tripId or reportId. A missing-diver line: phone that shop now, the owners may not have been told. " +
      "A roll call: check the departure's manifest for a later mark by the same crew; errorCode says what the database did.",
  },
  {
    metricName: "CronPassFailures",
    title: "A scheduled pass failed",
    why:
      "Sentry's cron monitors answer 'did the tick run at all'. This answers the different question of " +
      "whether the pass that ran actually did its work -- a scan that failed halfway still checks in.",
    events: [
      "cron_reminders.scan_failed",
      "cron_retention.prune_failed",
      "cron_retention.scan_failed",
      // A table still over its window after the run's whole 45-second budget
      // (fourth review, row 18): the pass ran and did not do its work, which is
      // this alarm's meaning. One run rather than two running: the run is
      // weekly and CloudWatch's period ceiling is one day, so no alarm here can
      // span two; and after 45 seconds of batches one capped run is already a
      // backlog growing faster than the prune.
      "cron_retention.prune_capped",
      "cron_dietary_retention.clear_failed",
      "cron_dietary_retention.scan_failed",
      "cron_dietary_retention.clear_capped",
      "cron_usage.scan_failed",
      "cron_backup_export.scan_failed",
      // One shop's weekly delivery failed while the pass itself succeeded: the
      // route answers 200, so only this line reaches CloudWatch.
      "cron_backup_export.delivery_failed",
      // Added to this signal rather than given its own: a new counted signal is
      // $0.40/month (see the pricing note at the top of this file), and "a
      // scheduled pass failed" is already exactly what this alarm means. The
      // *platform* backup's distinct failure mode -- passes that succeed while
      // nothing actually lands in the bucket -- is not visible from a log line
      // at all, and is watched from the AWS side instead (infra-stack.ts S19).
      "cron_platform_backup.pass_failed",
      "cron_trip_series.scan_failed",
      "cron_demo_refresh.scan_failed",
      // Every other pass's failure code. Before these were listed, a daily
      // pass failing once reached at most AppErrors' three-in-fifteen-minutes,
      // which one failure never does; here one is enough.
      "cron_bookkeeper.scan_failed",
      "cron_founder_metrics.scan_failed",
      "cron_integrations.scan_failed",
      "cron_platform_backup.census_failed",
      "cron_platform_health.scan_failed",
      // Every shop cadence is a scan of the hourly shop tick (issue #2715); the
      // line names the scan, and a failure of the whole tick is its scan_failed too.
      "cron_shop_tick.scan_failed",
      "cron_weekly_digest.scan_failed",
      // The percent plan's monthly close: a failed one leaves a shop's fee
      // unreported to Stripe's meter.
      "cron_pricing_volume.scan_failed",
      // The nightly re-check of every signed release's seal (issue #2562): a
      // failed one leaves the "Unsealed or changed" view a night behind.
      "cron_waiver_seals.scan_failed",
      "cron_wallet_passes.scan_failed",
    ],
    threshold: 1,
    periodMinutes: 1_440,
    response:
      "The line names the scan. Every pass is idempotent, so re-running the route by hand is safe once the cause is understood.",
  },
  {
    metricName: "WebhookUnconfigured",
    title: "A webhook has no secret to verify with",
    why:
      "A Stripe secret or SNS topic ARN missing from the deployment refuses every payment confirmation, " +
      "bounce or delivery receipt with a 503. Nobody outside can cause it, so one is enough: the provider " +
      "retries, then gives up, and nothing inside DiveDay looks wrong.",
    events: ["webhook.unconfigured"],
    threshold: 1,
    periodMinutes: 60,
    response:
      "The line's webhook field names the endpoint. Put the secret or topic ARN back in the deployment, then replay the refused deliveries from the provider's dashboard.",
  },
  {
    metricName: "WebhookRefusals",
    title: "Webhooks turned away",
    why:
      "A secret rotated on the provider's side refuses every delivery with a bad signature. The endpoints " +
      "are public, so a stranger's unsigned post is refused on the same line: the app damps it to one line " +
      "per webhook and reason a minute per instance (`swallowed` carries the real count), and this counts " +
      "those minutes, never requests.",
    events: ["webhook.refused"],
    // Ten damped lines in an hour is ten separate minutes of refusals: a
    // rotated secret on any shop taking bookings, and never three curls.
    threshold: 10,
    periodMinutes: 60,
    response:
      "The line's webhook and reason fields name the endpoint and why; swallowed says how many. " +
      "invalid_signature from one provider, sustained: the secret was rotated on their side; copy the new one in, then replay the refused deliveries. " +
      "Scattered reasons from many sources is a scanner and needs nothing.",
  },
  {
    metricName: "DatabaseUnavailable",
    title: "Could not reach the database",
    why:
      "A Neon compute that is suspended, unreachable or refusing our credentials looks from inside DiveDay " +
      "exactly like the database going away mid-day. This used to be the log-side twin of the external " +
      "uptime check; since ADR 20260919-health-check-does-not-wake-the-database the uptime check does not " +
      "read the database at all, so this metric and /status are the two things that report one that has.",
    events: [
      // `health.db_unavailable` was the first source here and is gone with the
      // probe's query (ADR 20260919-health-check-does-not-wake-the-database).
      // The metric keeps its name, threshold and response: what it means and
      // what to do about it are unchanged, and the source below was always the
      // one that catches a database failure nobody is looking at.
      //
      // Added here rather than given its own metric: a new counted signal is
      // $0.40/month (the pricing note at the top of this file), and "could not
      // reach the database" is already exactly what this alarm means and
      // exactly what the response below says to do about it.
      //
      // It earns a count because the layer it comes from fails *open* and is
      // therefore silent: the edge existence check serves the page on any
      // throw (ADR 20260912-the-public-namespace-refuses-at-the-edge), so an
      // unreachable database takes the whole `/s/**` namespace back to soft
      // 404s with nothing on a screen to say so. The ADR's Consequences
      // pointed at this file for it and nothing had been added.
      //
      // Counts more than the database being gone, and deliberately: our own
      // credentials rejected, a grant revoked, a table the schema does not
      // have, a read-only endpoint after a failover all leave the namespace
      // exactly as silent (issue #1750). Only one thing arrives at `warn`
      // instead, as `public_route.existence_query_refused`: a statement the
      // server refused over the bytes in it, SQLSTATE class 22, because a slug
      // reaches that lookup unfiltered and anyone can produce one.
      // `src/features/platform/db-failure.ts` holds the split and the argument that no other
      // class is reachable by a stranger -- which is what keeps this alarm out
      // of an anonymous caller's hands at a threshold of one in five minutes.
      "public_route.existence_unavailable",
    ],
    threshold: 1,
    periodMinutes: 5,
    response:
      "Check the Neon console for a suspended endpoint first, then docs/engineering/incident-response-runbook.md.",
  },
  {
    metricName: "RateLimitStoreFailures",
    title: "Rate limiting is failing open",
    why:
      "`src/lib/platform/rate-limit.ts` deliberately allows a request when its store is unreachable -- refusing real " +
      "divers is the worse failure. That decision is only safe while somebody is told it is happening.",
    events: ["rate_limit.store_failed"],
    threshold: 5,
    periodMinutes: 60,
    response:
      "Every guarded public write boundary is currently unguarded. See docs/engineering/rate-limiting-runbook.md.",
  },
  {
    metricName: "SignInRefusals",
    title: "Sign-ins being refused in bulk",
    why:
      "One refused sign-in is somebody mistyping a password, which is why it is a warn line and not an " +
      "error one. A hundred in a quarter hour is credential stuffing, and nothing else in the stack can " +
      "tell those two apart -- the per-IP and per-email rate limiters each see one slice of it and refuse " +
      "quietly. Alarms on rate, never on presence.",
    events: ["auth.sign_in_refused"],
    // A refusal is counted on *every* attempt, including the ones the rate
    // limiter turned away before it ever looked at the password -- so this
    // metric sees the whole flood rather than the slice that got through, which
    // is what makes it the right place to watch. 100 in a quarter hour is
    // ~7/minute sustained against a product whose real sign-in traffic is a few
    // dozen shop staff a day; one locked-out owner cannot reach it (the per-email
    // cap is 8 per 15 minutes, per src/lib/platform/rate-limit.ts).
    threshold: 100,
    periodMinutes: 15,
    response:
      "Open the 'Event volume by code' saved query and read the surrounding window. Real stuffing shows as a flat, sustained rate; a shop locked out of its own account shows as a short burst that stops. docs/engineering/rate-limiting-runbook.md.",
  },
  {
    metricName: "AgencyCheckPageFailures",
    title: "Agency lookup pages failing for the cert-check extension",
    why:
      "When an agency changes its lookup page, every check with it fails in the staffer's own browser and " +
      "DiveDay hears of it only through the page-shape report each failure sends (`agency_check.page_shape`, " +
      "structure only, at most 30 a staffer and 120 a shop an hour). A day of them is a page that moved, " +
      "noticed before a shop writes in.",
    events: ["agency_check.page_shape"],
    // A staffer hitting one odd page sends a handful; a changed agency page
    // fails every check at every shop that uses it.
    threshold: 25,
    periodMinutes: 1_440,
    response:
      "Open the 'Agency checks by agency and outcome' saved query to see which agency, then compare the logged shape with that agency's entry in extension/agencies.js. docs/engineering/cert-check-extension-runbook.md, Reading a report.",
  },
  {
    metricName: "ManifestStreamsRefused",
    title: "Manifest streams turned away at the ceiling",
    why:
      "Past the subscriber ceiling a captain's manifest stops updating live and falls back to polling. The " +
      "boat is fine; the screen is stale, which on a roll-call surface is worth knowing about.",
    events: ["manifest_events.stream_at_capacity"],
    threshold: 1,
    periodMinutes: 60,
    response:
      "docs/engineering/realtime-manifest-events-runbook.md -- check the connection ceiling against the number of boats out.",
  },
  {
    metricName: "OfflineRetractionSuperseded",
    title: "Offline retractions refused",
    why:
      "A boat device tried to retract a statement that another device or the live manifest had already replaced. " +
      "The device keeps the safety mark visible, but a rising count means crews are working from conflicting copies.",
    events: ["manifest.offline_retraction_superseded"],
    threshold: 1,
    periodMinutes: 60,
    alarm: false,
    response:
      "Read the shop and trip counts in Logs Insights, then compare the affected boat's devices and live manifest.",
  },
  {
    metricName: "OfflineRetractionUnnamed",
    title: "Legacy offline retractions",
    why:
      "A bare offline retraction preserves compatibility with a device that predates compare-and-set targets. " +
      "This counter should trend to zero before the compatibility decision is revisited.",
    events: ["manifest.offline_retraction_unnamed"],
    threshold: 1,
    periodMinutes: 1_440,
    alarm: false,
    response:
      "Read the daily count in Logs Insights; the target is zero, and no deadline is imposed by this metric.",
  },
  {
    metricName: "CspViolations",
    title: "Content-Security-Policy blocked something",
    why:
      "The full policy is enforced (issue #718, promoted 2026-10-17), so every one of these is a load the " +
      "browser refused. Production traffic was thin when it was promoted, so this count is how a page the " +
      "policy breaks becomes audible -- a line naming a host nobody expected is a broken page until proven " +
      "otherwise.",
    events: ["security.csp_violation"],
    threshold: 1,
    periodMinutes: 1_440,
    // Collected, not paged on. /api/csp-report is public, so anyone can post a
    // well-formed report, and a crawler's injected `eval` (Chrome 118, source
    // unknown) arrives most days. Read the daily count after a deploy; page on
    // it only once the metric can tell a broken page from that noise.
    alarm: false,
    response:
      "Read the directive, blocked origin and source origin off the lines, decide whether the host belongs in the policy, then either add it or fix what is loading it. A source that is not this app's origin is someone else's script; a report raised by a browser extension's own script is already dropped.",
  },
];

/**
 * The metric filters' patterns, in CloudWatch's JSON dialect: one filter's worth each, all
 * publishing the same metric, because CloudFormation refuses a pattern over 1024 characters.
 *
 * `$.level = "error"` and `$.event = "..."` read the fields `log()` writes, so
 * the pattern is only as stable as those key names -- which is exactly why
 * `src/lib/platform/log.ts` documents the line shape as a contract rather than a detail.
 */
export function filterPatternsFor(signal: LogSignal): string[] {
  if (signal.level) return [`{ $.level = "${signal.level}" }`];
  const patterns: string[] = [];
  let events: string[] = [];
  for (const event of signal.events ?? []) {
    if (events.length > 0 && eventPattern([...events, event]).length > FILTER_PATTERN_MAX_LENGTH) {
      patterns.push(eventPattern(events));
      events = [];
    }
    events.push(event);
  }
  return [...patterns, eventPattern(events)];
}

export const FILTER_PATTERN_MAX_LENGTH = 1_024;

function eventPattern(events: readonly string[]): string {
  return `{ ${events.map((event) => `$.event = "${event}"`).join(" || ")} }`;
}

/** The alarm's description: what fired, and the first thing to do about it. */
export function alarmDescriptionFor(signal: LogSignal): string {
  return `${signal.title}. ${signal.response}`;
}

/**
 * `AppErrors` -> `diveday-app-errors`. Named rather than left to CloudFormation
 * because an alarm's name is what arrives in the alert email's subject line,
 * and `DiveDay-AppErrorsAlarm3F2A1B` is not a subject line anyone wants at 6am.
 */
export function alarmNameFor(signal: LogSignal): string {
  const kebab = signal.metricName.replace(/(?<!^)([A-Z])/g, "-$1").toLowerCase();
  return `diveday-${kebab}`;
}

/**
 * Core Web Vitals, extracted from the `web_vital.reported` line the vitals
 * beacon writes (ADR 20260806-cloudwatch-rum-and-vitals).
 *
 * A different shape from `LogSignal` on purpose. Those count *occurrences* and
 * alarm when a count rises; these read a **value out of the line**
 * (`metricValue: "$.lcp"`) and alarm on its **75th percentile** -- the statistic
 * Google and Vercel both score Core Web Vitals with, because a median hides the
 * quarter of visits that were actually bad.
 *
 * `field` must match the key `src/lib/platform/observability/web-vitals.ts` writes;
 * `observability.test.ts` reads that file and fails on drift, because a metric
 * filter naming a field the line no longer carries extracts nothing forever
 * without erroring.
 *
 * Only the three Core Web Vitals alarm. FCP and TTFB are collected and graphed
 * because they are how you tell *why* an LCP regressed -- a slow server versus a
 * slow render -- but neither is a thing to be woken up for on its own.
 */
export interface WebVitalSignal {
  readonly metricName: string;
  readonly title: string;
  /** The JSON field in the log line, and so the `$.field` the filter reads. */
  readonly field: string;
  /** Google's "good" boundary. A p75 above this is the alarm, where there is one. */
  readonly goodThreshold: number;
  readonly alarm: boolean;
  readonly response: string;
}

export const WEB_VITAL_SIGNALS: readonly WebVitalSignal[] = [
  {
    metricName: "WebVitalLcp",
    title: "Largest Contentful Paint (p75)",
    field: "lcp",
    goodThreshold: 2_500,
    alarm: true,
    response:
      "The main content is taking over 2.5s to appear for a quarter of visits. Compare against TTFB below: if that moved too it is the server, otherwise it is what the page renders.",
  },
  {
    metricName: "WebVitalInp",
    title: "Interaction to Next Paint (p75)",
    field: "inp",
    goodThreshold: 200,
    alarm: true,
    response:
      "Taps and clicks are taking over 200ms to show a response. Look for a heavy client component on the routes in the 'Slowest routes' saved query.",
  },
  {
    metricName: "WebVitalCls",
    title: "Cumulative Layout Shift (p75)",
    field: "cls",
    goodThreshold: 0.1,
    alarm: true,
    response:
      "The page is moving under people's fingers. Usually an image or embed without reserved space, or a loading.tsx whose shape does not match the body it replaces.",
  },
  {
    metricName: "WebVitalFcp",
    title: "First Contentful Paint (p75)",
    field: "fcp",
    goodThreshold: 1_800,
    alarm: false,
    response: "Context for LCP; not alarmed on its own.",
  },
  {
    metricName: "WebVitalTtfb",
    title: "Time to First Byte (p75)",
    field: "ttfb",
    goodThreshold: 800,
    alarm: false,
    response: "Context for LCP -- this is the half of it the server owns. Not alarmed on its own.",
  },
];

/**
 * Client-observed settled mutation time, as **one aggregate metric**.
 *
 * The filter that publishes it carries no `Action` dimension: a dimensioned
 * metric filter bills one custom metric per distinct label, and this app has
 * thirty-odd server actions, so the one metric this registry counts would have
 * become about thirty the day mutations started flowing (issue #1241). The
 * per-action ranking lives in the dashboard's "Slowest mutations (p75)" Logs
 * Insights widget, which reads the same lines and groups them by `action` on
 * demand. The log line still carries the label; nothing about what is emitted
 * changed.
 */
export const MUTATION_DURATION_SIGNAL = {
  metricName: "MutationDuration",
  title: "Mutation duration (ms)",
  event: "mutation_duration.reported",
  field: "durationMs",
} as const;

export function mutationDurationFilterPattern(): string {
  return `{ $.event = "${MUTATION_DURATION_SIGNAL.event}" && $.${MUTATION_DURATION_SIGNAL.field} = * }`;
}

/**
 * What a server render cost, as **three aggregate metrics**: the statements
 * it sent, the time those statements took summed (`db_ms`), and the wall time
 * from its first statement to the response's end
 * (`render.db_queries`, written once per render pass by `reportRenderQueries`
 * in `src/lib/platform/observability/query-timing.ts`; that file says exactly what `ms`
 * measures and what it does not).
 *
 * Undimensioned for the same reason as `MUTATION_DURATION_SIGNAL`: a `Route`
 * dimension bills one custom metric per route template, and the app has over a
 * hundred. The metrics are the app-wide p95 trend; the per-route ranking is
 * the "Heaviest renders by route" query and dashboard widget, which group the
 * same lines by `route` for the price of a scan (code review 2026-10-10, item 3).
 */
export const RENDER_DB_QUERIES_SIGNAL = {
  event: "render.db_queries",
  metrics: [
    {
      metricName: "RenderDbQueries",
      title: "Statements per server render (p95)",
      field: "queries",
    },
    {
      metricName: "RenderDbMs",
      title: "Server render, first statement to response end (p95, ms)",
      field: "ms",
    },
    {
      // The sum of every statement's own time, overlapping ones counted once
      // each, so a slow query and a slow render read apart (issue #2352).
      metricName: "RenderDbStatementMs",
      title: "Database time per server render, statements summed (p95, ms)",
      field: "db_ms",
    },
  ],
} as const;

export type RenderDbQueriesMetric = (typeof RENDER_DB_QUERIES_SIGNAL.metrics)[number];

/** Matches a `render.db_queries` line that carries this figure. */
export function renderDbQueriesFilterPatternFor(metric: RenderDbQueriesMetric): string {
  return `{ $.event = "${RENDER_DB_QUERIES_SIGNAL.event}" && $.${metric.field} = * }`;
}

/** Matches a `web_vital.reported` line that actually carries this figure. */
export function webVitalFilterPatternFor(signal: WebVitalSignal): string {
  return `{ $.event = "web_vital.reported" && $.${signal.field} = * }`;
}

/** `WebVitalLcp` -> `diveday-web-vital-lcp`, same reasoning as `alarmNameFor`. */
export function webVitalAlarmNameFor(signal: WebVitalSignal): string {
  return `diveday-${signal.metricName.replace(/(?<!^)([A-Z])/g, "-$1").toLowerCase()}`;
}

/**
 * SES's own verdict on the account, alarmed before AWS acts on it.
 *
 * SES publishes two account-level rates to CloudWatch under `AWS/SES` with no
 * dimensions -- `Reputation.BounceRate` and `Reputation.ComplaintRate` -- the
 * exact numbers its enforcement reads. At a 5% bounce rate or a 0.1% complaint
 * rate the account goes under review; at 10% and 0.5% sending is paused, and
 * every booking confirmation stops with it. These alarm at the review line:
 * one datapoint at or above it means "somebody at AWS is about to read this
 * account", and the response is the same thing they will ask for. Thresholds
 * are fractions, not percentages, because that is the unit SES publishes.
 *
 * Alarms only, no metric filter and no custom metric: the metric already
 * exists and AWS pays for it. Missing data is not breaching -- an account that
 * sent nothing this hour has no rate, and the sandbox publishes nothing at all.
 * They live here beside the log signals so `observability.test.ts` counts them
 * and the runbook's cost arithmetic sees them.
 */
export interface SesReputationSignal {
  /** CDK construct id fragment. PascalCase, stable. */
  readonly constructId: string;
  /** The `AWS/SES` metric, verbatim. */
  readonly metricName: "Reputation.BounceRate" | "Reputation.ComplaintRate";
  readonly title: string;
  /** A fraction of sent mail, as SES publishes it. */
  readonly threshold: number;
  /** The first thing to do when it fires. Rendered into the alarm description. */
  readonly response: string;
}

export const SES_REPUTATION_SIGNALS: readonly SesReputationSignal[] = [
  {
    constructId: "SesBounceRate",
    metricName: "Reputation.BounceRate",
    title: "SES bounce rate at AWS's review line",
    threshold: 0.05,
    response:
      "Open the shop dashboards' email issues and the SES suppression list: a run of hard bounces is a bad import or a seeded address, not a provider fault. Fix the records before the next send; never delete suppressions to retry.",
  },
  {
    constructId: "SesComplaintRate",
    metricName: "Reputation.ComplaintRate",
    title: "SES complaint rate at AWS's review line",
    threshold: 0.001,
    response:
      "Read which kind the complained-about sends were (the diveday_kind message tag on the SES event). The app has already opted each complainant out of courtesy mail; if the kind was transactional, the recipient did not expect the booking, which is a shop conversation.",
  },
];

/** The alarm's console name: `DiveDay / SES bounce rate at AWS's review line`. */
export function sesReputationAlarmNameFor(signal: SesReputationSignal): string {
  return `DiveDay / ${signal.title}`;
}

/** Where a message for one of the app's webhooks lands once SNS has stopped retrying it. */
export interface UndeliveredQueue {
  readonly constructId: string;
  readonly queueName: string;
  readonly title: string;
  readonly response: string;
}

const READ_THE_QUEUE =
  "Read the queue in the SQS console within 14 days; the app will not take a message this old again (docs/engineering/ses-email-runbook.md, 'Messages the app never took').";

export const UNDELIVERED = {
  emailEvents: {
    constructId: "SesEventsUndelivered",
    queueName: "diveday-undelivered-email-events",
    title: "Email bounces or complaints never reached the app",
    response: `Suppress each bounced or complaining address by hand. ${READ_THE_QUEUE}`,
  },
  inboundEmail: {
    constructId: "SesInboundUndelivered",
    queueName: "diveday-undelivered-inbound-email",
    title: "A diver's email reply never reached the app",
    response: `Forward each reply to its shop. ${READ_THE_QUEUE}`,
  },
  texts: {
    constructId: "SmsUndelivered",
    queueName: "diveday-undelivered-texts",
    title: "A diver's text or a text receipt never reached the app",
    response: `Act on every STOP first, then on cancel and late replies. ${READ_THE_QUEUE}`,
  },
} as const satisfies Record<string, UndeliveredQueue>;

export function undeliveredAlarmNameFor(queue: UndeliveredQueue): string {
  return `DiveDay / ${queue.title}`;
}

/**
 * The one check that runs **outside** the thing it is checking.
 *
 * Every other row in this file reads a line the app wrote, which means every
 * other row goes quiet in exactly the failure it would most want to report: the
 * deployment never booted, DNS is wrong, the region is gone. Nothing then
 * writes a log line, no filter matches, no alarm fires, and the first person to
 * notice is a shop with a boat leaving. This row is a Route 53 health check --
 * AWS's own global checker fleet polling the public URL from outside the
 * account -- and a CloudWatch alarm on the status it publishes (ADR
 * 20260907-external-uptime-monitor, closing AWS-1's heartbeat and the
 * `TODO(owner)` at the top of the incident runbook).
 *
 * It is here, in the registry, rather than as a lone alarm at a call site, for
 * the same reason as everything else: a signal that is not written down is a
 * signal nobody knows the cost or the meaning of.
 *
 * **What it costs**, honestly, since this file states the rest: a health check
 * against a non-AWS endpoint is $0.75/month, and each optional feature on such
 * an endpoint is $1.00/month. This target uses two -- HTTPS and string matching
 * -- so it is $2.75/month, plus $0.10 for the alarm past the free ten. Roughly
 * $34/year for the one signal that survives a total outage. The 30-second
 * interval is the standard one; "fast" (10s) is a third optional feature and
 * buys nothing at this scale.
 *
 * **Why string matching is worth a third of the bill.** The status code alone
 * cannot tell the app from whatever answered on its behalf: a parked domain, a
 * CDN error shell and a misrouted deployment all answer 200 with a page. The
 * check matches the literal `searchString` in the first 5,120 bytes of the
 * body, so green means DiveDay's own route answered with its own verdict.
 */
export interface UptimeTarget {
  /** CDK construct id fragment. PascalCase, stable. */
  readonly constructId: string;
  readonly title: string;
  /** Why this URL is the one worth polling from outside. */
  readonly why: string;
  /** Path on the app's public host. */
  readonly resourcePath: string;
  /**
   * The literal that must appear in the body. Route 53 treats its absence as a
   * failed check even on a 200, so this string is a contract with the route --
   * `observability.test.ts` reads the route's source and fails when it is gone.
   */
  readonly searchString: string;
  /** Seconds between polls from each checker region. 30 is the standard rate. */
  readonly requestIntervalSeconds: number;
  /**
   * Which AWS checker regions poll this target. Three is Route 53's minimum.
   *
   * Left unset, Route 53 polls from all of them -- roughly sixteen -- and
   * `requestIntervalSeconds` is then per region rather than per endpoint: at 30s
   * the endpoint receives a request about every two seconds, ~1.3M a month, each
   * one a Vercel function invocation. Naming three makes that about every ten
   * seconds for the same detection latency, because `failureThreshold` counts
   * consecutive unhealthy rounds either way (issue #1899).
   */
  readonly checkerRegions: readonly string[];
  /** Consecutive failed polls before Route 53 itself calls the target unhealthy. */
  readonly failureThreshold: number;
  /** The first thing to do when it fires. Rendered into the alarm description. */
  readonly response: string;
}

export const UPTIME_TARGETS: readonly UptimeTarget[] = [
  {
    constructId: "HealthProbe",
    title: "DiveDay is unreachable from outside",
    why:
      "The liveness probe answers 200 when the process is serving: DNS resolves here, TLS terminates " +
      "and a route handler ran. It deliberately does not read the database -- Route 53's 30s interval " +
      "lands about every two seconds once every checker region is counted, and a query at that cadence " +
      "never lets a scale-to-zero compute reach its five-minute idle timeout (ADR " +
      "20260919-health-check-does-not-wake-the-database). This target answers 'is the app gone'; " +
      "/status answers 'is the database gone', on demand and without polling.",
    resourcePath: "/api/health",
    searchString: '"status":"ok"',
    requestIntervalSeconds: 30,
    // Three regions, the documented minimum, chosen for spread rather than
    // proximity: a checker that sits next to the origin tells you least. One
    // per ocean the shops dive in -- North America and the Caribbean, Europe
    // and the Mediterranean/Red Sea, and the Asia-Pacific group the signup
    // picker already has. Fewer regions means a single region's bad day
    // carries more weight in Route 53's majority, which is what
    // `failureThreshold: 3` is for.
    checkerRegions: ["us-east-1", "eu-west-1", "ap-southeast-1"],
    // Three, so a single checker region's blip is not an incident. Route 53
    // polls from several regions at once and takes the majority, then needs
    // this many consecutive unhealthy rounds -- about 90 seconds -- before it
    // flips the status the alarm below watches.
    failureThreshold: 3,
    response:
      "Open https://dive.day/status and https://dive.day/api/health by hand. No answer from either is the deployment or DNS, and the first move is a rollback rather than a diagnosis. /status is the one that reports the database (Neon status, then docs/engineering/incident-response-runbook.md's restore section); /api/health stays 200 through a database outage by design, so it is not the place to look for one.",
  },
];

/** `HealthProbe` -> `diveday-uptime-health-probe`, same reasoning as `alarmNameFor`. */
export function uptimeAlarmNameFor(target: UptimeTarget): string {
  const kebab = target.constructId.replace(/(?<!^)([A-Z])/g, "-$1").toLowerCase();
  return `diveday-uptime-${kebab}`;
}

/**
 * Saved Logs Insights queries -- the free half of this design, and where every
 * event code that did not earn a metric stays answerable.
 *
 * These are the questions the runbooks already ask in prose. Saving them means
 * an operator at 6am picks one from a list instead of writing query syntax
 * against a schema they have to remember.
 */
export interface SavedLogQuery {
  /** Appears in the Logs Insights query list, under a `DiveDay/` folder. */
  readonly name: string;
  readonly why: string;
  readonly queryString: string;
}

export const SAVED_LOG_QUERIES: readonly SavedLogQuery[] = [
  {
    name: "DiveDay/Wallet passes",
    why: "Issuance and update delivery outcomes without credentials, device identifiers or diver names.",
    queryString:
      'fields @timestamp, event, passId, platform | filter event in ["wallet_pass.issued", "wallet_pass.pushed", "wallet_pass.push_failed"] | sort @timestamp desc | limit 200',
  },
  {
    name: "DiveDay/Errors, newest first",
    why: "The first query to run for any alarm. Every handled error, with its context fields.",
    queryString: [
      "fields @timestamp, event, @message",
      '| filter level = "error"',
      "| sort @timestamp desc",
      "| limit 200",
    ].join("\n"),
  },
  {
    name: "DiveDay/Event volume by code",
    why: "What this deployment is actually doing, ranked. The fastest way to spot a code that started or stopped.",
    queryString: [
      "fields event",
      "| stats count(*) as lines by event, level",
      "| sort lines desc",
      "| limit 100",
    ].join("\n"),
  },
  {
    name: "DiveDay/Money path, everything",
    why: "Every Stripe webhook and checkout decision in order, including the ones that succeeded -- for reconciling one order end to end.",
    queryString: [
      "fields @timestamp, event, @message",
      "| filter event like /^(stripe_webhook|checkout|payment)\\./",
      "| sort @timestamp desc",
      "| limit 200",
    ].join("\n"),
  },
  {
    name: "DiveDay/Notification failures by provider",
    why: "Whether a send problem is one provider or all of them -- the question that decides which runbook to open.",
    queryString: [
      "fields event",
      "| filter event like /^notification\\..*(failed|fell_back)/",
      "| stats count(*) as failures by event, bin(1h)",
      "| sort failures desc",
    ].join("\n"),
  },
  {
    name: "DiveDay/Slowest routes by LCP",
    why: "Which pages are actually slow for real visitors. The metrics give the app-wide p75; this is the per-route breakdown behind it.",
    queryString: [
      "fields route, lcp, inp, cls",
      '| filter event = "web_vital.reported" and ispresent(lcp)',
      "| stats pct(lcp, 75) as lcpP75, pct(inp, 75) as inpP75, pct(cls, 75) as clsP75, count(*) as views by route",
      "| sort lcpP75 desc",
      "| limit 40",
    ].join("\n"),
  },
  {
    name: "DiveDay/Slowest mutations",
    why: "Which staff actions make people wait longest from tap to settled UI, split by action name.",
    queryString: [
      "fields @timestamp, action, durationMs",
      '| filter event = "mutation_duration.reported" and ispresent(durationMs)',
      "| stats pct(durationMs, 75) as durationP75, count(*) as mutations by action",
      "| sort durationP75 desc",
      "| limit 40",
    ].join("\n"),
  },
  {
    name: "DiveDay/Heaviest renders by route",
    why: "Which pages send the most statements, spend longest in the database and take longest to render on the server, by route -- the per-route breakdown behind the three render-cost metrics.",
    queryString: [
      "fields route, queries, ms, db_ms",
      '| filter event = "render.db_queries"',
      "| stats pct(queries, 95) as queriesP95, pct(ms, 95) as msP95, pct(db_ms, 95) as dbMsP95, count(*) as renders by route",
      "| sort msP95 desc",
      "| limit 40",
    ].join("\n"),
  },
  {
    name: "DiveDay/Core Web Vitals, rated",
    why: "How many visits landed in each of Google's good / needs-improvement / poor bands, which is the shape a score is actually reported in.",
    queryString: [
      "fields lcpRating, inpRating, clsRating",
      '| filter event = "web_vital.reported"',
      "| stats count(*) as visits by lcpRating, inpRating, clsRating",
      "| sort visits desc",
    ].join("\n"),
  },
  {
    name: "DiveDay/Agency checks by agency and outcome",
    why: "Each judged check with the cert-check extension, by agency and verdict, a day at a time. A page that changed shows as one agency's no_record or unreadable share rising; no diver and no page words are logged.",
    queryString: [
      "fields agency, verdict, version",
      '| filter event = "agency_check.verdict"',
      "| stats count(*) as checks by agency, verdict, bin(1d)",
      "| sort agency asc, checks desc",
    ].join("\n"),
  },
  {
    name: "DiveDay/Scheduled passes",
    why: "Did every cron run, and what did it do? One row per pass, complete and failed alike.",
    queryString: [
      "fields @timestamp, event, @message",
      "| filter event like /^cron_/",
      "| sort @timestamp desc",
      "| limit 100",
    ].join("\n"),
  },
];

/** A construct id from a saved query's display name: `DiveDay/Errors, newest first` -> `ErrorsNewestFirst`. */
export function queryConstructIdFor(query: SavedLogQuery): string {
  return query.name
    .replace(/^DiveDay\//, "")
    .replace(/[^a-zA-Z0-9]+(.)?/g, (_match, next: string | undefined) =>
      next ? next.toUpperCase() : "",
    );
}
