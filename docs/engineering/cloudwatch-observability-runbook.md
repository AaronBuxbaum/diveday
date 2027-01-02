# CloudWatch observability runbook

Where DiveDay's own log lines go, what is counted, what raises an alarm, how fast the app is for
real visitors, and how to ask a question of any of it. Decisions and rationale:
[20260806-cloudwatch-log-shipping](../architecture/decisions/20260806-cloudwatch-log-shipping.md)
and
[20260806-cloudwatch-rum-and-vitals](../architecture/decisions/20260806-cloudwatch-rum-and-vitals.md).

This is the *what the app decided* and *how it felt to use* half of monitoring. The *what threw*
half is Sentry, and the *is it up* half is the external uptime check — see
[monitoring-runbook.md](monitoring-runbook.md) and
[incident-response-runbook.md](incident-response-runbook.md).

## The shape of it

```
src/lib/platform/log.ts  ──►  console.log/warn/error          (unchanged, always, first)
                └─►  src/lib/platform/observability/          (buffer, batch)
                       └─► PutLogEvents ─► /diveday/app  (CloudWatch Logs, 30 days)
                                             ├─► metric filters ─► alarms (where configured) ─► SNS ─► alerts@dive.day
                                             ├─► dashboard "DiveDay"
                                             └─► saved Logs Insights queries

browser ──► useReportWebVitals ──► one sendBeacon per page view ──► /api/vitals ──► log() ──┘
        └─► settled staff mutation ─► one bounded beacon per action ─► /api/vitals ─► log() ─────┘
        └─► aws-rum-web ─────────► PutRumEvents ────────────────► CloudWatch RUM "diveday"
```

Everything AWS-side is section 13 of [`infra/lib/infra-stack.ts`](../../infra/lib/infra-stack.ts);
the registries it expands are in [`infra/lib/observability.ts`](../../infra/lib/observability.ts).

## Switching it on

| Variables | Enable | Without them |
| --- | --- | --- |
| `CLOUDWATCH_AWS_REGION`, `CLOUDWATCH_AWS_ACCESS_KEY_ID`, `CLOUDWATCH_AWS_SECRET_ACCESS_KEY`, `CLOUDWATCH_LOG_GROUP` | Log shipping, and therefore every metric, alarm, dashboard widget and saved query below | `log()` writes its JSON line to stdout exactly as it always did; nothing is shipped, nothing throws |
| `NEXT_PUBLIC_RUM_APP_MONITOR_ID`, `NEXT_PUBLIC_RUM_IDENTITY_POOL_ID`, `NEXT_PUBLIC_RUM_GUEST_ROLE_ARN`, `NEXT_PUBLIC_RUM_REGION` | CloudWatch RUM: sessions, geography, devices | No SDK is fetched and the page is unchanged. Core Web Vitals keep working — they do not go through RUM |
| `NEXT_PUBLIC_RUM_SAMPLE_RATE` | The RUM cost lever, `0`–`1` | Defaults to `0.1` (one session in ten), as does anything unparseable or out of range |

Each group is all-or-nothing: a partial set reads as unset, deliberately, because a half-configured
client looks configured and sends nothing. The Core Web Vitals half needs no configuration at all
beyond the log shipping — the beacon posts to DiveDay's own `/api/vitals`.

Everything is filled in by `pnpm infra:deploy` and lands in `.env.vercel` with the rest; see
[infrastructure-runbook.md](infrastructure-runbook.md). The shipping credentials belong to the
`diveday-cloudwatch-shipper` IAM user, which holds `logs:CreateLogStream` and `logs:PutLogEvents`
on `/diveday/app` and nothing else — it cannot create a log group, and it cannot read a single line
back. The `NEXT_PUBLIC_RUM_*` values are public by design: the Cognito identity pool hands the same
credential to every visitor, and it can do exactly one thing (`rum:PutRumEvents` on one app
monitor).

Locally, in the unit suite, and under the e2e fleet, none of this is configured — and the fleet also
blocks it outright with `DIVEDAY_DISABLE_EXTERNAL_HTTP=1`.

**One manual step remains after the first deploy**: click the SNS subscription-confirmation email
sent to the alert address. Until then every alarm transitions correctly and notifies nobody. It is
`confirm-observability-alarms` in [manual-actions.md](manual-actions.md).

## What is counted, and what to do when it fires

Thirteen signals. Ten are alarmed; three are counters only, declared once in
`infra/lib/observability.ts` and still available as dashboard series. Every other event code the app emits stays queryable — see
the saved queries below — it just does not have a metric. Two more alarms watch numbers AWS
publishes rather than lines the app writes: SES's account bounce and complaint rates, at the bottom
of the table. Three watch the queues that keep messages the app never took
([ses-email-runbook.md](ses-email-runbook.md), "Messages the app never took"). One more, `diveday-uptime-health-probe`, watches a Route 53 health check polling
`/api/health` from outside this account — the only alarm here that can fire when the app is not
running to write anything (ADR
[20260907-external-uptime-monitor](../architecture/decisions/20260907-external-uptime-monitor.md)),
and the only one whose missing data is treated as breaching rather than as quiet. It is off until the
first paying shop (`pollsUptime` in `infra/bin/infra.ts`).

| Alarm | Fires at | What it means | First move |
| --- | --- | --- | --- |
| `diveday-app-errors` | 3 in 15 min | Handled errors — the ones the app caught and decided about. Sentry never sees these. | Open the "Errors, newest first" saved query and read the codes. |
| `diveday-money-path-refusals` | 1 in 15 min | A payment arrived the booking record cannot accept: mismatched Connect account, disqualified checkout, settled total over the asked amount, a paid-for cancelled seat. | Find the checkout or order id in the line and reconcile against the Stripe dashboard by hand, before the shop notices. A disqualified checkout is already on the shop's Orders index as money owed back, with a Refund. |
| `diveday-notification-send-failures` | 1 in 1 h | Waiver links, reminders, password resets or staff invites are not leaving. Invisible from inside DiveDay — the booking still looks fine, and no staff screen lists a lost account email. | Read the event code: a provider's `*_send_failed` goes to its runbook (SES / SMS / WhatsApp); the retry queue's own codes are in [When a notification is given up](#when-a-notification-is-given-up). |
| `diveday-cron-pass-failures` | 1 in 24 h | A scheduled pass ran and did not do its work. Includes failed or capped daily dietary sweeps (`cron_dietary_retention.clear_failed` / `.clear_capped`), including bootstrap failures. Distinct from Sentry's cron monitors, which answer "did it run at all". | The line names the scan. Every pass is idempotent, so re-running the route by hand is safe. Dietary lines contain counts and codes only; missed or capped runs delay clearing beyond the 30-day eligibility cutoff. |
| `diveday-webhook-unconfigured` | 1 in 1 h | A webhook (Stripe, billing, SES, SMS, WhatsApp, inbound email) has no secret or topic ARN in the deployment, so every delivery is refused with a 503. Payments stop turning orders paid and nothing inside DiveDay looks wrong. | The line's `webhook` names the endpoint. Put the secret or ARN back, then replay the refused deliveries from the provider's dashboard. |
| `diveday-webhook-refusals` | 10 in 1 h | Deliveries refused for a signature that does not verify (or a stale or wrong-topic message), in ten separate minutes. The app writes one `webhook.refused` line per webhook and reason a minute per instance, with `swallowed` carrying the real count, so a few unsigned posts from a stranger never page. | `invalid_signature` from one provider, sustained: the secret was rotated on their side; copy the new one in and replay the refused deliveries. Scattered reasons is a scanner and needs nothing. |
| `diveday-database-unavailable` | 1 in 5 min | The health check could not reach Postgres. | Neon console first — an exhausted free-tier compute allowance suspends the endpoint, which looks exactly like this. Then [incident-response-runbook.md](incident-response-runbook.md). |
| `diveday-rate-limit-store-failures` | 5 in 1 h | Rate limiting is failing open. It is *designed* to, but that trade is only safe while someone is told. | Every guarded public write boundary is currently unguarded — see [rate-limiting-runbook.md](rate-limiting-runbook.md). |
| `diveday-agency-check-page-failures` | 25 in 24 h | The cert-check extension failed on agency lookup pages all day: an agency changed its page, or asks every visitor whether they are human. Staff see "Couldn't read NAUI's page" and check by hand meanwhile. | Open the "Agency checks by agency and outcome" saved query for the agency, then follow [Reading a report](cert-check-extension-runbook.md#reading-a-report). |
| `diveday-manifest-signals-lost` | 1 in 1 h | A change to a manifest was saved, but open screens were not told. They catch up on their five-minute refresh. | Read the code on the `manifest_events.revision_unwritten` line; a connection code is a database incident. |
| `diveday-offline-retraction-superseded` | Counter only | A device tried to retract a statement another device or the live manifest already replaced. | Read shop and trip counts, then compare the affected boat's devices and live manifest. |
| `diveday-offline-retraction-unnamed` | Counter only; target zero | A legacy device sent a bare retraction without a compare-and-set target. After a dive it is refused and also counts as superseded; at the dock it applies. | Read the daily count; do not impose a deadline from this metric. |
| `DiveDay / SES bounce rate at AWS's review line` | 5% of sent mail in 1 h (`AWS/SES` `Reputation.BounceRate`) | The line at which AWS puts the account under review; 10% pauses sending and every confirmation with it. | A run of hard bounces is a bad import or a seeded address — fix the records on the shop dashboards' email issues; never delete suppressions to retry ([ses-email-runbook.md](ses-email-runbook.md)). |
| `DiveDay / SES complaint rate at AWS's review line` | 0.1% of sent mail in 1 h (`AWS/SES` `Reputation.ComplaintRate`) | Recipients are marking DiveDay mail as spam; 0.5% pauses sending. | The `diveday_kind` tag on the SES event says which kind. The app has already opted each complainant out of courtesy mail; a complaint on a transactional kind means the diver did not expect the booking, which is a shop conversation. |

Alarms treat missing data as **not breaching**. A quiet app is a healthy app, and paging on a slow
Tuesday is how an alert channel gets muted.

### When a notification is given up

A retryable send failure goes onto `notification_send_queue` and is retried every three hours by
the shop tick for three days. No staff screen lists what the queue gives up — a password reset, a
staff invite or an email verification has no booking for the Today panel to hang it on, and a
staffer could not act on it anyway (issue #1826). This alarm is the only place that loss is
reported, through two codes in `src/db/messages/notifications/`. Neither carries an address or a payload:
the line names the shop, the notification `kind` where the payload could still be read, and the
provider's error code.

`notification.queue_payload_unreadable` means `SECRET_ENCRYPTION_KEY` is set but is not the key the
queued rows were sealed under — a rotated or mis-set key. It fires on every shop tick, per row,
with `recoveryAttemptsLeft`. Nothing is lost yet: each row is re-offered for a fortnight. Put
the original key back and the next pass sends them. Its sibling `notification.queue_seal_unavailable`
is the same fault with no usable key at all.

`notification.send_abandoned` means a notification will never be sent, and `reason` says which way:

| `reason` | What happened | First move |
| --- | --- | --- |
| `retries_exhausted` | Still failing retryably after three days of passes. | The earlier `notification.ses_send_failed` lines for the same window carry the provider's error code; follow [ses-email-runbook.md](ses-email-runbook.md). |
| `rejected` | A retry failed and the provider said retrying would not help. | Same: read `errorCode`, then the provider runbook. |
| `not_configured` | A retry found no provider credentials. | The deployment lost its SES configuration; see [ses-email-runbook.md](ses-email-runbook.md). |
| `payload_unreadable` | The fortnight of unreadable parks above ran out and the row was cleared. | The message is gone. Restore the key so the next ones are not, and tell the shop if `shopId` is one you can reach. |
| `missing_payload` | A queued row had no payload. | A bug, not an outage: no write path should produce one. File it. |
| `retry_subject_unbound` | A queued row's person, trip or booking binding no longer matched its payload, so the drain refused to guess who it was for and cleared the row unsent. | A bug, not an outage: no supported write path leaves an unbound row. File it with `kind` and `shopId`. |
| `queue_seal_unavailable`, `queue_write_failed`, `not_queueable`, `no_shop` | A first send failed retryably and could not be put on the queue at all. | For the first two, fix the key or the database; the provider failure that started it is the line just before. `not_queueable` is `guardian_release_copy` or `signed_release_copy`, kept off the queue on purpose. |

The person waiting on the message can always ask again — a new reset link, a re-sent invite — so
the job here is to stop the next loss, not to replay this one.

## A roll call or missing-diver step failed

`diveday-safety-write-failures` fires on one line. `safety_action.failed` is a tap that threw: its `action` says which (`roll_call`, `crew_roll_call`, `deck_count`, `pre_departure_check`, `missing_diver_report`, `missing_diver_alert`, `missing_diver_found`), with `shopId`, `tripId`, `errorName` and `errorCode`. The crew member saw "try again". The `incident.missing_diver_*` codes are alert emails that could not be sent or recorded after the report itself was saved.

For any missing-diver line, phone the shop first: its owners may not have been told. For a roll call, look for a later mark on that departure's manifest, then read `errorCode` (`57014` and `55P03` are a statement or lock that waited too long). Every other failed action logs `action.failed`, which only the three-in-fifteen-minutes "Handled errors" alarm counts.

## How fast the app is for real people

The browser reports Core Web Vitals to `/api/vitals` — one `sendBeacon` per page view, collected
and sent as the page is hidden, because INP and CLS keep getting worse until the visitor leaves.
Each figure becomes a CloudWatch metric scored at **p75**: the statistic Google and Vercel both use,
because a median lets a fast majority hide the slow quarter who are the ones giving up on a booking
form.

| Alarm | Boundary | Means | First move |
| --- | --- | --- | --- |
| `diveday-web-vital-lcp` | p75 > 2.5s for 3h | Largest Contentful Paint — the main content is slow to appear | Compare against TTFB on the same graph: if that moved too it is the server, otherwise it is what the page renders |
| `diveday-web-vital-inp` | p75 > 200ms for 3h | Interaction to Next Paint — taps and clicks feel laggy | Find the routes in the "Slowest routes by LCP" query, then look for a heavy client component on them |
| `diveday-web-vital-cls` | p75 > 0.1 for 3h | Cumulative Layout Shift — the page moves under people's fingers | Usually an image or embed with no reserved space, or a `loading.tsx` whose shape does not match the body it replaces |

**FCP and TTFB are collected and graphed but never alarmed.** They exist to tell you *why* an LCP
regressed, not to be woken up for on their own.

### Mutation duration

Every shared `SubmitButton` can report a bounded action label and the elapsed time from the tap
until the server action settles. The browser sends the same-origin beacon to `/api/vitals`; the
server writes `mutation_duration.reported` and CloudWatch publishes `MutationDuration` in the
`DiveDay/App` namespace. There is no record id or URL in the line, and one action is never allowed
to create an unbounded label or duration.

**One metric, not one per action.** The filter carries no `Action` dimension, because a dimensioned
metric filter bills a separate custom metric per distinct label at $0.30/month — thirty-odd server
actions, about $9/month, for a breakdown the dashboard already answers for the price of a query
(issue #1241). The graph is the aggregate trend; the **Slowest mutations (p75)** widget below it is
the ranking, reading the same lines and grouping them by `action`. The label is still in every log
line, so nothing here stops you slicing it further in Logs Insights.

Use the ranking to decide which safe mutation is a candidate for optimistic UI; it is evidence, not
an alarm. A slow action that is safety-sensitive should keep its settled-state behavior until the
product decision and failure path are understood.

Three consecutive hours, not one: a single slow hour on a young product is one visitor on hotel
wifi.

### What a server render costs

Every staff page, every page under `/s/[shopSlug]/`, the waiver, readiness and recap links, the
email-verification and password-reset links, and the staff calendar feed write one
`render.db_queries` line after their response has gone: the route template, the number
of database statements the render sent (`queries`), the time those statements took summed
(`db_ms`), and the wall time from its first statement to the end of the response (`ms`). `db_ms` is
timed around each statement at the driver (`src/db/client.ts`), so statements sent together each
count in full and `db_ms` can exceed `ms`. A page whose `ms` moves while its `db_ms` stays flat is
waiting on something other than the database; one whose `db_ms` moves while its `queries` stays
flat has a slow query. The line is
armed by `reportRenderQueries` (`src/lib/platform/observability/query-timing.ts`), which a public or token
page calls through `await connectionForRoute("<route>")` in place of `await connection()`; a page
that does not arm its own name is reported under its layout's fallback, `/shop/**` or `/s/**`. A
route handler has no render pass to count in, so the one that reports, `/calendar/[token]`, opens
its own scope with `withQueryStats` and arms the line inside it.

Where to read it:

- **The trend**: the dashboard's **Server render cost (p95)** graph, from the `RenderDbQueries`,
  `RenderDbStatementMs` (`db_ms`) and `RenderDbMs` (`ms`) metrics. One metric each, undimensioned, for the reason mutation duration has
  none: a `Route` dimension would bill one metric per route template, and there are over a
  hundred.
- **Which page**: the **Heaviest renders by route (p95)** widget below it, or the saved query
  **DiveDay/Heaviest renders by route**, which group the same lines by `route`.

Neither is alarmed. The guard against a render growing quietly is
`src/app/shop/[shopSlug]/staff-render-cost.test.ts`, which pins both the statements Today and the trip page send and
the number of round trips each waits for one after another.

### The context around the numbers: CloudWatch RUM

**CloudWatch → RUM → diveday** answers what a metric cannot — which countries, which browsers, which
devices, and how a session moved between pages. Three deliberate narrowings, and knowing them saves
a confused half hour in the console:

- **Performance telemetry only.** No JavaScript errors here — those are Sentry's, which has stack
  traces and release attribution. No HTTP telemetry either: it records request URLs, and this app's
  include bearer-capability paths.
- **No automatic page views.** RUM's own recorder would read `/waivers/<token>` verbatim. Page views
  are recorded by `src/app/rum-client.tsx` through the same `redactCapabilityUrl` every other
  telemetry client uses ([capability-telemetry-runbook.md](capability-telemetry-runbook.md)), so a
  capability page appears as `/waivers/[token]`.
- **No cookies.** A RUM session is therefore one page load rather than a journey. That is the trade
  taken to avoid asking a diver mid-booking for consent.

RUM only accepts events whose `Origin` matches the app monitor's configured domain, so a local run
could not report to it even with the variables set.

## Asking a question of the logs

The dashboard is **CloudWatch → Dashboards → DiveDay**: counts for the last seven days along the
top, a trend per signal underneath, then the raw error lines and an event-volume ranking at the
bottom, so a spike is one scroll from its cause rather than a separate console.

For anything narrower, **CloudWatch → Logs Insights → Queries → DiveDay/**:

| Saved query | Answers |
| --- | --- |
| Errors, newest first | The first thing to run for any alarm. Every handled error with its context fields. |
| Event volume by code | What this deployment is actually doing, ranked. The fastest way to spot a code that started or stopped. |
| Money path, everything | Every Stripe webhook and checkout decision in order, successes included — for reconciling one order end to end. |
| Notification failures by provider | Whether a send problem is one provider or all of them, which is what decides the next runbook. |
| Slowest routes by LCP | The per-route breakdown behind the app-wide vitals metrics. Free, because grouping by a field costs nothing where a metric dimension would. |
| Slowest mutations (p75) | The settled round-trip time by action, so a locally fast button cannot hide a slow production request. |
| Heaviest renders by route | Statements and server time per render (p95), by route: which page to make cheaper first. |
| Core Web Vitals, rated | How many visits landed in each of Google's good / needs-improvement / poor bands — the shape a score is actually reported in. |
| Agency checks by agency and outcome | Each cert-check verdict by agency and day, so a changed agency page shows as its no-record or unreadable share rising. |
| Scheduled passes | Did every cron run, and what did it do. |

Every line is the JSON `log()` wrote, so `event`, `level`, `time` and each context field are
first-class in a query. `filter event = "checkout.paid_disqualified"` works without a `parse`.

## Adding a signal

Edit `LOG_SIGNALS` in `infra/lib/observability.ts` and deploy. A row must state which event codes
(or which level) it counts, a threshold, a period, and what an operator should do when it fires.
Set `alarm: false` for a counter collected for evidence but not yet a paging signal. Then run
`pnpm test infra --reporter=dot`.

Two things the tests will refuse:

- **An event code the app does not emit.** The suite reads the `log("…")` codes out of `src/` and
  fails on drift. This is the guard the whole design rests on: a metric filter that matches nothing
  does not error, it counts zero forever and the alarm above it reads healthy.
- **A signal with no response.** A graph without a stated first move is a graph nobody acts on.

Keep the set small on purpose. Past the free allowance a custom metric is $0.30/month and an alarm
another $0.10, and the app emits ~40 event codes; a metric per code would be ~$12/month before
alarms for a set of graphs nobody chose. Anything that does not need a metric belongs in a saved
query; a counter that answers a stated transition question may still earn one without an alarm.

## What this costs

CloudWatch's free allowance here is **Always Free** — it does not expire after twelve months and
does not depend on the account's age or plan. What that covers, and what this stack actually uses:

| Always free, per month | Used | Billed |
| --- | --- | --- |
| 10 custom metrics | 22 (13 signals + 5 web vitals + mutation duration + 3 render cost) | 12 × $0.30 = **$3.60** |
| 10 standard-resolution alarms | 18 (10 alarmed signals + 3 alarmed vitals + 2 SES reputation rates + 3 undelivered-message queues) | 8 × $0.10 = **$0.80** |
| 3 dashboards | 1 | **$0.00** (a 4th would be $3.00) |
| 5 GB log ingestion + archive + Insights scan | well under | $0.50/GB ingested, $0.12/GB scanned beyond |
| 1 Contributor Insights rule | 0 | — |
| 1,800 minutes of Live Tail | 0 | — |

Turning the uptime alarm on adds $0.10 and a cost that is not CloudWatch's: its Route 53 health check is
**$2.75/month** — $0.75 for a check against a non-AWS endpoint plus $1.00 each for HTTPS and string
matching. It is the only signal that survives a total outage, and the reasoning is in ADR
[20260907-external-uptime-monitor](../architecture/decisions/20260907-external-uptime-monitor.md).

So the fixed monthly cost of everything in this runbook is about **$4.40**, plus that check when it is on. A counter-only signal
added to the registry costs **$0.30**; an alarmed signal costs **$0.40** — $0.30 for the metric plus
$0.10 for the alarm.

**RUM is the exception and the one to watch.** Its 1,000,000 events is a one-time trial, *not* an
always-free allowance, and past it RUM is $1.00 per 100,000 events with no ceiling.
`NEXT_PUBLIC_RUM_SAMPLE_RATE` defaults to `0.1` — one session in ten — so it is still the only line here
that grows with traffic. Against the $90 default in the stack's cost guardrail
([cost-guardrails-runbook.md](cost-guardrails-runbook.md)) the fixed part is noise and RUM is the
whole risk. Raising `--context monthlyBudgetLimit=…` is a human's call, deliberately not something
this stack does for you.

The two levers, in the order to reach for them:

1. **`NEXT_PUBLIC_RUM_SAMPLE_RATE`** — RUM is the only per-event line here and the only one that
   grows with traffic rather than with what the app does. `0.25` is a quarter of the sessions for a
   quarter of the cost, and geography/device breakdowns survive sampling perfectly well.
2. **`RetentionDays` on the log group** — 30 days is a choice, not a requirement.

Never sample the vitals beacon or the `log()` calls to save money: both feed metrics an alarm reads,
and a sampled count is a count that lies.

## When something doesn't arrive

| Symptom | Look at |
| --- | --- |
| No lines in `/diveday/app` at all | The four `CLOUDWATCH_*` variables in the *running* deployment. A partial set is treated as unset by design. Vercel's own log view will still show the console line, which is how you tell "the app isn't logging" from "the app isn't shipping". |
| A single `cloudwatch_shipper.flush_failed` line on stdout, then silence | Read its `error`/`status`. `AccessDeniedException`/403 is the IAM policy or a stale key; `ResourceNotFoundException` is a `CLOUDWATCH_LOG_GROUP` that does not match the deployed group. Only the first failure of a run is reported — a warning per flush is how a drain becomes noise. |
| `cloudwatch_shipper.disabled` on stdout | Five consecutive failures tripped the breaker for that instance. It is not retried until the instance is replaced (any deploy). Fix the cause first; the console lines were never lost. |
| `cloudwatch_shipper.buffer_overflow` | Lines were produced faster than they could ship and the oldest were dropped, with the count in `dropped`. Usually a slow `PutLogEvents` under a burst. The console still has every one of them. |
| `cloudwatch_shipper.line_truncated` | A single line exceeded CloudWatch's 256 KiB per-event ceiling and was replaced by this one, which carries `originalBytes` and the original's opening characters in `head`. The replacement is deliberately still valid JSON so the metric filters can read it. Nothing this app logs should come close — a line this big means a `log()` call is putting a payload in its context instead of ids and codes. The console has the original in full. |
| Lines arrive but an alarm never fires | Check the metric filter's pattern against a real line in Logs Insights. A pattern that matches nothing counts zero forever without erroring — and confirm the SNS email subscription is not `PendingConfirmation`. |
| An alarm sits at INSUFFICIENT_DATA | Expected on a group that has received nothing yet. Once the app logs anything, the filters publish a 0 for non-matching periods and the alarm settles to OK. |
| A cron's log line is missing but the pass ran | The four cron routes `await flushLogs()` in a `finally`, so this should not happen. If it does, look for an early `return` added above the `try`. |
| A preview deploy's lines are mixed in with production's | They are not — the stream name carries `VERCEL_ENV`. Filter by log stream. |
| No `web_vital.reported` lines | The beacon only fires when the page is *hidden*, so a tab left open reports nothing. Check with DevTools → Application → Background services, or just switch tabs. Also confirm the browser has `navigator.sendBeacon` (every current one does). |
| No `mutation_duration.reported` lines | Only settled `SubmitButton` actions report, and the beacon requires `navigator.sendBeacon`. Check the browser network panel and the action's `observabilityAction`; the server still answers 204 when telemetry is malformed or rate-limited. |
| No `render.db_queries` lines | The line is written by `after()` once the response has gone, only from a render that armed it (`reportRenderQueries`), and never from a server action, cron or route handler other than `/calendar/[token]`, which opens a scope of its own. A page with no line of its own is reported under its layout's `/shop/**` or `/s/**` label. |
| Vitals arrive but a p75 looks impossibly good | Check the metric filter has no `DefaultValue`. Publishing a 0 for page views that reported no INP would drag the percentile down until the metric flattered the app; the infra test asserts it is absent. |
| RUM records nothing | The app monitor's `domain` must match the origin the browser is on — RUM refuses events from anywhere else, and a preview URL is a different origin. Then check the four `NEXT_PUBLIC_RUM_*` values reached the *client* bundle (they must keep the prefix). |
| RUM's bill is larger than expected | `NEXT_PUBLIC_RUM_SAMPLE_RATE`. If it is already low, look at the Cognito identity pool: it issues anonymous credentials by design, so an unexpected volume of `PutRumEvents` from outside the app's own origin is worth ruling out. |

### Native departure passes

`wallet_pass.issued` and `wallet_pass.pushed` record issuance and delivery by pass id and platform. `wallet_pass.push_failed` feeds the WalletPassPushFailures metric and alarms at three failures in fifteen minutes. Open the “DiveDay/Wallet passes” query, check certificate expiration or issuer access, and rerun the bounded cron after correcting configuration. Never log or paste pass tokens, push tokens, device identifiers or signing material.
