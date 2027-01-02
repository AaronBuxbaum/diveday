import { readdir, readFile } from "node:fs/promises";
import path from "node:path";
import * as cdk from "aws-cdk-lib";
import { Template } from "aws-cdk-lib/assertions";
import { describe, expect, it } from "vitest";
import { z } from "zod";
import { text } from "../../src/test/narrow";
import { EmailStack } from "./email-stack";
import { GlobalStack } from "./global-stack";
import { InfraStack } from "./infra-stack";
import {
  alarmNameFor,
  FILTER_PATTERN_MAX_LENGTH,
  filterPatternsFor,
  LOG_SIGNALS,
  METRIC_NAMESPACE,
  MUTATION_DURATION_SIGNAL,
  mutationDurationFilterPattern,
  queryConstructIdFor,
  RENDER_DB_QUERIES_SIGNAL,
  renderDbQueriesFilterPatternFor,
  SAVED_LOG_QUERIES,
  SES_REPUTATION_SIGNALS,
  sesReputationAlarmNameFor,
  UPTIME_TARGETS,
  uptimeAlarmNameFor,
  WEB_VITAL_SIGNALS,
  webVitalAlarmNameFor,
  webVitalFilterPatternFor,
} from "./observability";
import { ROUTE53_METRICS_REGION, SES_REGION } from "./stack-config";
import { resourcesOf } from "./template.test-support";

/**
 * The registry in `observability.ts` is only as good as its weakest claim: a
 * metric filter whose pattern matches nothing does not fail, error, or warn --
 * it counts zero, forever, and the alarm above it reads healthy. Everything
 * here exists to make that specific silence impossible.
 */

function synthesize() {
  const app = new cdk.App();
  const stack = new InfraStack(app, "DiveDayObservability", {
    env: { account: "123456789012", region: "us-east-1" },
  });
  return Template.fromStack(stack);
}

/**
 * Two parts of the registry are not in the main stack, and both for the same
 * reason: the metric they read is published in one region only, and a
 * CloudWatch alarm cannot notify a topic in another one. `AWS/SES` publishes
 * bounce and complaint rates in the sending region, so those alarms and their
 * topic are in the email stack; `AWS/Route53` publishes HealthCheckStatus in
 * us-east-1 alone, so the uptime alarms and theirs are in the global stack
 * (ADR 20260910-one-region-in-us-east-2, ADR 20260910-one-region-in-us-east-2).
 */
function synthesizeGlobal() {
  const app = new cdk.App();
  const stack = new GlobalStack(app, "DiveDayObservabilityGlobal", {
    env: { account: "123456789012", region: ROUTE53_METRICS_REGION },
    pollsUptime: true,
  });
  return Template.fromStack(stack);
}

function synthesizeEmail() {
  const app = new cdk.App();
  const stack = new EmailStack(app, "DiveDayObservabilityEmail", {
    env: { account: "123456789012", region: SES_REGION },
  });
  return Template.fromStack(stack);
}

async function sourceFiles(directory: string): Promise<string[]> {
  const entries = await readdir(directory, { withFileTypes: true });
  const found = await Promise.all(
    entries.map(async (entry) => {
      const full = path.join(directory, entry.name);
      if (entry.isDirectory()) return sourceFiles(full);
      return entry.name.endsWith(".ts") || entry.name.endsWith(".tsx") ? [full] : [];
    }),
  );
  return found.flat();
}

async function shippedSources(): Promise<string[]> {
  const files = (await sourceFiles(path.join(process.cwd(), "src"))).filter(
    (file) => !/\.test\.tsx?$/.test(file),
  );
  return Promise.all(files.map((file) => readFile(file, "utf8")));
}

const CRON_ROUTE_ID = /\bcronRoute\(\{\s*id:\s*"([a-z0-9-]+)"/g;
const CRON_SIGNALS = /\bsignals\b/;
const CRON_SIGNALS_FAILED = /\bsignals:\s*\{[^}]*\bfailed:\s*"([a-z0-9_.]+)"/;

function cronFailureCode(source: string, id: string): string {
  const name = `cron_${id.replaceAll("-", "_")}`;
  if (!CRON_SIGNALS.test(source)) return `${name}.scan_failed`;
  const failed = CRON_SIGNALS_FAILED.exec(source)?.[1];
  if (!failed?.startsWith(`${name}.`))
    throw new Error(`cron ${id}: signals.failed names a ${name}.* code the alarm can count`);
  return failed;
}

/** Every event code `log()` is actually called with, read off the app source. */
async function emittedEventCodes(): Promise<Set<string>> {
  const contents = await shippedSources();
  const codes = new Set<string>();
  for (const source of contents) {
    for (const match of source.matchAll(/\blog\(\s*"([a-z0-9_.]+)"/g)) {
      codes.add(text(match[1]));
    }
    // A code a module names once and logs through, `export const X_LOG_EVENT = "..."`
    // (src/lib/certifications/page-shape.ts, src/lib/certifications/agency-check/).
    for (const match of source.matchAll(/_LOG_EVENT = "([a-z0-9_.]+)"/g)) {
      codes.add(text(match[1]));
    }
    // `cronRoute({ id: "recaps" })` (src/features/platform/cron-route.ts) writes the pass's two codes
    // for the route, so they are read from the call, not from a literal `log(`.
    for (const match of source.matchAll(CRON_ROUTE_ID)) {
      const name = `cron_${(text(match[1])).replaceAll("-", "_")}`;
      if (!CRON_SIGNALS.test(source)) codes.add(`${name}.scan_complete`);
      codes.add(cronFailureCode(source, text(match[1])));
    }
  }
  return codes;
}

/** The failure code every `cronRoute({ id })` call in the app source logs. */
async function cronRouteFailureCodes(): Promise<string[]> {
  const contents = await shippedSources();
  return contents.flatMap((source) =>
    [...source.matchAll(CRON_ROUTE_ID)].map((match) => cronFailureCode(source, text(match[1]))),
  );
}

describe("the log-signal registry", () => {
  it("reads one failure code for every deployed cron", async () => {
    const { crons } = z
      .looseObject({ crons: z.record(z.string(), z.unknown()) })
      .parse(JSON.parse(await readFile(path.join(process.cwd(), "config/crons.json"), "utf8")));
    expect(await cronRouteFailureCodes()).toHaveLength(Object.keys(crons).length);
  });

  it.each(["null", "undefined", "FAILED", '"cron_usage.scan_failed"'])(
    "refuses a cron whose signals.failed is %s",
    (failed) => {
      const source = `cronRoute({ id: "wallet-passes", signals: { complete: null, failed: ${failed} } })`;
      expect(() => cronFailureCode(source, "wallet-passes")).toThrow("signals.failed");
    },
  );

  it("refuses a cron that passes its signals under a name the test cannot read", () => {
    const source = `const signals = { complete: null, failed: "cron_usage.quiet" };
cronRoute({ id: "usage", signals, run })`;
    expect(() => cronFailureCode(source, "usage")).toThrow("signals.failed");
  });

  it("lists the failure code of every cronRoute in the cron pass alarm", async () => {
    const signal = LOG_SIGNALS.find((row) => row.metricName === "CronPassFailures");
    const codes = await cronRouteFailureCodes();
    expect(codes.length).toBeGreaterThan(10);
    expect(codes).toContain("cron_platform_backup.pass_failed");
    expect(signal?.events).toEqual(expect.arrayContaining(codes));
  });

  it("alarms failed and capped dietary sweeps through the existing cron signal", () => {
    const signal = LOG_SIGNALS.find((row) => row.metricName === "CronPassFailures");
    expect(signal?.events).toEqual(
      expect.arrayContaining([
        "cron_dietary_retention.clear_failed",
        "cron_dietary_retention.clear_capped",
      ]),
    );
    expect(signal?.threshold).toBe(1);
  });

  it("wakes somebody for one failed roll call or missing-diver step", async () => {
    const signal = LOG_SIGNALS.find((row) => row.metricName === "SafetyWriteFailures");
    expect(signal?.threshold).toBe(1);
    expect(signal?.alarm).not.toBe(false);
    expect(signal?.events).toContain("safety_action.failed");
    const missingDiver = [...(await emittedEventCodes())].filter((code) =>
      /^incident\.missing_diver_al.*_(failed|unrecorded)$/.test(code),
    );
    expect(missingDiver).toHaveLength(3);
    expect(signal?.events).toEqual(expect.arrayContaining(missingDiver));
  });

  it("gives every signal exactly one way to match", () => {
    for (const signal of LOG_SIGNALS) {
      const hasEvents = (signal.events?.length ?? 0) > 0;
      expect(hasEvents !== Boolean(signal.level)).toBe(true);
    }
  });

  it("names each metric and configured alarm once", () => {
    expect(new Set(LOG_SIGNALS.map((signal) => signal.metricName)).size).toBe(LOG_SIGNALS.length);
    const alarmed = LOG_SIGNALS.filter((signal) => signal.alarm !== false);
    expect(new Set(alarmed.map(alarmNameFor)).size).toBe(alarmed.length);
  });

  it("sets a threshold that can be reached and a period CloudWatch accepts", () => {
    for (const signal of LOG_SIGNALS) {
      expect(signal.threshold).toBeGreaterThan(0);
      expect(signal.periodMinutes).toBeGreaterThan(0);
      // CloudWatch's own ceiling for an alarm period is one day.
      expect(signal.periodMinutes).toBeLessThanOrEqual(1_440);
    }
  });

  it("says what to do about every alarm it raises", () => {
    for (const signal of LOG_SIGNALS) {
      expect(signal.response.length).toBeGreaterThan(20);
      expect(signal.why.length).toBeGreaterThan(20);
    }
  });

  it("only counts event codes the app still emits", async () => {
    const emitted = await emittedEventCodes();
    // Guards the guard: a regex that matched nothing would pass every assertion
    // below by vacuous truth.
    expect(emitted.size).toBeGreaterThan(20);

    const referenced = LOG_SIGNALS.flatMap((signal) => signal.events ?? []);
    expect(referenced.length).toBeGreaterThan(0);
    expect(referenced.filter((code) => !emitted.has(code))).toEqual([]);
  });

  it("counts the error codes the layers that fail open emit", () => {
    // A layer that catches, logs and carries on leaves nothing else behind: no
    // exception for Sentry, no status for the uptime check, nothing on a
    // screen. `rate_limit.store_failed` had this reasoning written into its own
    // signal from the start; `public_route.existence_unavailable` did not, and
    // the `/s/**` namespace quietly went back to soft 404s with no counter
    // anywhere (ADR 20260912-the-public-namespace-refuses-at-the-edge said to
    // watch this file for exactly that and nothing had been added).
    const counted = new Set(LOG_SIGNALS.flatMap((signal) => signal.events ?? []));
    for (const code of ["rate_limit.store_failed", "public_route.existence_unavailable"]) {
      expect(counted.has(code)).toBe(true);
    }
  });

  it("builds a CloudWatch JSON filter pattern for both signal shapes", () => {
    expect(filterPatternsFor({ ...LOG_SIGNALS[0], level: "error", events: undefined })).toEqual([
      '{ $.level = "error" }',
    ]);
    expect(
      filterPatternsFor({ ...LOG_SIGNALS[0], level: undefined, events: ["a.b", "c.d"] }),
    ).toEqual(['{ $.event = "a.b" || $.event = "c.d" }']);
  });

  it("splits a pattern CloudFormation would refuse as too long, and loses no event", () => {
    const events = Array.from({ length: 60 }, (_, index) => `cron_pass_${index}.scan_failed`);
    const patterns = filterPatternsFor({ ...LOG_SIGNALS[0], level: undefined, events });
    expect(patterns.length).toBeGreaterThan(1);
    const matched = patterns.flatMap((pattern) => pattern.match(/cron_pass_\d+\.scan_failed/g));
    expect(matched).toEqual(events);
    for (const pattern of [...patterns, ...LOG_SIGNALS.flatMap(filterPatternsFor)]) {
      expect(pattern.length).toBeLessThanOrEqual(FILTER_PATTERN_MAX_LENGTH);
    }
  });

  it("renders an alarm name a human can read in a subject line", () => {
    expect(alarmNameFor({ ...LOG_SIGNALS[0], metricName: "MoneyPathRefusals" })).toBe(
      "diveday-money-path-refusals",
    );
  });

  it("gives every saved query a unique construct id and a stated purpose", () => {
    expect(new Set(SAVED_LOG_QUERIES.map(queryConstructIdFor)).size).toBe(SAVED_LOG_QUERIES.length);
    for (const query of SAVED_LOG_QUERIES) {
      expect(query.name.startsWith("DiveDay/")).toBe(true);
      expect(query.why.length).toBeGreaterThan(20);
      expect(queryConstructIdFor(query)).toMatch(/^[A-Za-z0-9]+$/);
    }
  });

  it("keeps the mutation metric tied to the client event and field", () => {
    expect(mutationDurationFilterPattern()).toBe(
      '{ $.event = "mutation_duration.reported" && $.durationMs = * }',
    );
    expect(MUTATION_DURATION_SIGNAL.metricName).toBe("MutationDuration");
  });

  /**
   * The render-cost event is written through a constant, not a literal
   * `log("...")` call, so the emitted-codes sweep above cannot see it. This pins
   * the constant itself: rename it in `query-timing.ts` and the two filters
   * would count zero forever.
   */
  it("keeps the render-cost metrics tied to the event the server writes", async () => {
    const source = await readFile(
      path.join(__dirname, "../../src/lib/platform/observability/query-timing.ts"),
      "utf8",
    );
    expect(source).toContain(`QUERY_TIMING_EVENT = "${RENDER_DB_QUERIES_SIGNAL.event}"`);
    for (const field of RENDER_DB_QUERIES_SIGNAL.metrics.map((metric) => metric.field)) {
      expect(source).toMatch(new RegExp(`\\b${field}[:,]`));
    }
    expect(RENDER_DB_QUERIES_SIGNAL.metrics.map(renderDbQueriesFilterPatternFor)).toEqual([
      '{ $.event = "render.db_queries" && $.queries = * }',
      '{ $.event = "render.db_queries" && $.ms = * }',
      '{ $.event = "render.db_queries" && $.db_ms = * }',
    ]);
  });

  it("writes every saved query as one valid pipeline", () => {
    // Each line after the first is a command, and Logs Insights needs the pipe
    // in front of it; a line without one is a syntax error the console only
    // reports when somebody finally runs the query.
    for (const query of SAVED_LOG_QUERIES) {
      const [, ...commands] = query.queryString.split("\n");
      for (const command of commands) expect(command, query.name).toMatch(/^\| /);
    }
  });
});

describe("the synthesized observability stack", () => {
  it("bounds retention on the app log group rather than keeping the record forever", () => {
    const groups = resourcesOf(
      synthesize(),
      "AWS::Logs::LogGroup",
      z
        .looseObject({
          LogGroupName: z.string().optional(),
          RetentionInDays: z.number().optional(),
        })
        .optional(),
    );
    const appGroup = Object.values(groups).find(
      (group) => group.Properties?.LogGroupName === "/diveday/app",
    );
    expect(appGroup?.Properties?.RetentionInDays).toBe(30);
  });

  it("lets the shipper append to that one group and read nothing back", () => {
    const policies = Object.values(
      resourcesOf(
        synthesize(),
        "AWS::IAM::Policy",
        z
          .looseObject({
            PolicyDocument: z
              .looseObject({
                Statement: z
                  .array(
                    z.looseObject({
                      Action: z.unknown().optional(),
                      Resource: z.unknown().optional(),
                    }),
                  )
                  .optional(),
              })
              .optional(),
            Users: z.array(z.unknown()).optional(),
          })
          .optional(),
      ),
    );
    // Matched by the identity the policy is attached to, not by the actions in
    // it: S10's SNS delivery-status role also holds `logs:PutLogEvents`, and a
    // filter on the action list would either pick that up or be written to
    // match only what this test already expects to find.
    const shipperStatements = policies
      .filter((policy) =>
        JSON.stringify(policy.Properties?.Users ?? []).includes("CloudWatchLogShipperUser"),
      )
      .flatMap((policy) => policy.Properties?.PolicyDocument?.Statement ?? []);

    expect(shipperStatements).toHaveLength(1);
    expect(shipperStatements[0]?.Action).toEqual(["logs:CreateLogStream", "logs:PutLogEvents"]);
    // Nothing that could create an unexpiring group, delete a stream, or read
    // the app's own operational record back out of AWS.
    const rendered = JSON.stringify(shipperStatements[0]);
    for (const forbidden of [
      "logs:CreateLogGroup",
      "logs:DeleteLogGroup",
      "logs:GetLogEvents",
      "logs:FilterLogEvents",
      "logs:DescribeLogGroups",
    ]) {
      expect(rendered).not.toContain(forbidden);
    }
    expect(rendered).not.toContain('"*"');
  });

  it("expands every registry row into a filter, alarming only configured rows", () => {
    const template = synthesize();
    const filters = Object.values(
      resourcesOf(
        template,
        "AWS::Logs::MetricFilter",
        z
          .looseObject({
            FilterPattern: z.string().optional(),
            MetricTransformations: z
              .array(
                z.looseObject({
                  MetricName: z.string().optional(),
                  MetricNamespace: z.string().optional(),
                  MetricValue: z.string().optional(),
                }),
              )
              .optional(),
          })
          .optional(),
      ),
    );
    const alarms = Object.values(
      resourcesOf(
        template,
        "AWS::CloudWatch::Alarm",
        z
          .looseObject({
            AlarmName: z.string().optional(),
            Threshold: z.number().optional(),
            Period: z.number().optional(),
            TreatMissingData: z.string().optional(),
            AlarmActions: z.array(z.unknown()).optional(),
            AlarmDescription: z.string().optional(),
          })
          .optional(),
      ),
    );

    // Count signals plus web-vital signals; only the three Core Web Vitals
    // among the latter carry an alarm.
    expect(filters).toHaveLength(
      LOG_SIGNALS.flatMap(filterPatternsFor).length +
        WEB_VITAL_SIGNALS.length +
        1 +
        RENDER_DB_QUERIES_SIGNAL.metrics.length,
    );
    // The SES reputation alarms and the external uptime alarms are deliberately
    // absent: they are in the email and global stacks, and this count is what
    // would notice either silently reappearing here, where each would read a
    // metric this region does not publish and sit there saying nothing.
    // Plus three: SMS month-to-date spend, which AWS publishes in this region, the
    // cron dispatcher's Lambda Errors (S19b), and texts the app never took.
    expect(alarms).toHaveLength(
      LOG_SIGNALS.filter((signal) => signal.alarm !== false).length +
        WEB_VITAL_SIGNALS.filter((signal) => signal.alarm).length +
        3,
    );
    const smsSpend = alarms.find(
      (candidate) => candidate.Properties?.AlarmName === "diveday-sms-month-to-date-spend",
    );
    // 80% of the $50 account spend limit, so the inbox hears before AWS stops sending.
    expect(smsSpend?.Properties?.Threshold).toBe(40);
    expect(smsSpend?.Properties?.TreatMissingData).toBe("notBreaching");
    expect(smsSpend?.Properties?.AlarmActions).toHaveLength(1);

    for (const signal of LOG_SIGNALS) {
      const published = filters.filter((candidate) =>
        candidate.Properties?.MetricTransformations?.some(
          (transformation) => transformation.MetricName === signal.metricName,
        ),
      );
      expect(published.map((filter) => filter.Properties?.FilterPattern)).toEqual(
        filterPatternsFor(signal),
      );
      for (const filter of published) {
        expect(filter.Properties?.MetricTransformations?.[0]?.MetricNamespace).toBe(
          METRIC_NAMESPACE,
        );
      }

      const alarm = alarms.find(
        (candidate) => candidate.Properties?.AlarmName === alarmNameFor(signal),
      );
      if (signal.alarm === false) {
        expect(alarm).toBeUndefined();
        continue;
      }
      expect(alarm?.Properties?.Threshold).toBe(signal.threshold);
      expect(alarm?.Properties?.Period).toBe(signal.periodMinutes * 60);
      // An idle app must never page. Missing data here means "nothing was
      // logged", not "the app is on fire".
      expect(alarm?.Properties?.TreatMissingData).toBe("notBreaching");
      // An alarm with no action is a coloured square on a page nobody has open.
      expect(alarm?.Properties?.AlarmActions).toHaveLength(1);
      expect(alarm?.Properties?.AlarmDescription).toContain(signal.response);
    }

    const mutationFilter = filters.find((candidate) =>
      candidate.Properties?.MetricTransformations?.some(
        (transformation) => transformation.MetricName === MUTATION_DURATION_SIGNAL.metricName,
      ),
    );
    expect(mutationFilter?.Properties?.FilterPattern).toBe(mutationDurationFilterPattern());
    expect(mutationFilter?.Properties?.MetricTransformations?.[0]?.MetricValue).toBe(
      "$.durationMs",
    );
    // **No dimension, and that is the assertion.** A metric filter dimensioned
    // by `$.action` bills one custom metric per distinct label -- $0.30/month
    // each, across thirty-odd server actions -- while the dashboard's "Slowest
    // mutations (p75)" widget already ranks the same lines by action for the
    // price of a query (issue #1241). This used to require the dimension; it
    // now refuses it, because the number this registry's header states depends
    // on the metric staying one metric after traffic arrives.
    expect(JSON.stringify(mutationFilter)).not.toContain('"Dimensions"');

    // The render-cost pair, undimensioned for the same reason: a `Route`
    // dimension is one billed metric per route template.
    for (const metric of RENDER_DB_QUERIES_SIGNAL.metrics) {
      const filter = filters.find((candidate) =>
        candidate.Properties?.MetricTransformations?.some(
          (transformation) => transformation.MetricName === metric.metricName,
        ),
      );
      expect(filter?.Properties?.FilterPattern).toBe(renderDbQueriesFilterPatternFor(metric));
      expect(filter?.Properties?.MetricTransformations?.[0]?.MetricValue).toBe(`$.${metric.field}`);
      expect(JSON.stringify(filter)).not.toContain('"Dimensions"');
    }
  });

  it("alarms on SES's own bounce and complaint rates at AWS's review line", () => {
    const template = synthesizeEmail();
    const alarms = Object.values(
      resourcesOf(
        template,
        "AWS::CloudWatch::Alarm",
        z
          .looseObject({
            AlarmName: z.string().optional(),
            Namespace: z.string().optional(),
            MetricName: z.string().optional(),
            Statistic: z.string().optional(),
            Threshold: z.number().optional(),
            Period: z.number().optional(),
            TreatMissingData: z.string().optional(),
            AlarmActions: z.array(z.unknown()).optional(),
            AlarmDescription: z.string().optional(),
            Dimensions: z.array(z.unknown()).optional(),
          })
          .optional(),
      ),
    );
    expect(SES_REPUTATION_SIGNALS.map((signal) => signal.metricName)).toEqual([
      "Reputation.BounceRate",
      "Reputation.ComplaintRate",
    ]);
    for (const signal of SES_REPUTATION_SIGNALS) {
      const alarm = alarms.find(
        (candidate) => candidate.Properties?.AlarmName === sesReputationAlarmNameFor(signal),
      );
      // AWS's own metric, account-wide: no dimensions, no filter of ours.
      expect(alarm?.Properties?.Namespace).toBe("AWS/SES");
      expect(alarm?.Properties?.MetricName).toBe(signal.metricName);
      expect(alarm?.Properties?.Dimensions).toBeUndefined();
      expect(alarm?.Properties?.Statistic).toBe("Average");
      expect(alarm?.Properties?.Period).toBe(3600);
      expect(alarm?.Properties?.Threshold).toBe(signal.threshold);
      // The review thresholds AWS publishes, as fractions: 5% bounces, 0.1% complaints.
      expect(signal.threshold).toBeLessThanOrEqual(
        signal.metricName === "Reputation.BounceRate" ? 0.05 : 0.001,
      );
      expect(alarm?.Properties?.TreatMissingData).toBe("notBreaching");
      expect(alarm?.Properties?.AlarmActions).toHaveLength(1);
      expect(alarm?.Properties?.AlarmDescription).toContain(signal.response);
    }
  });

  it("watches the app from outside the account, and matches the body as well as the code", async () => {
    const template = synthesizeGlobal();
    const checks = Object.values(
      resourcesOf(
        template,
        "AWS::Route53::HealthCheck",
        z
          .looseObject({
            HealthCheckConfig: z
              .looseObject({
                Type: z.string().optional(),
                FullyQualifiedDomainName: z.string().optional(),
                ResourcePath: z.string().optional(),
                SearchString: z.string().optional(),
                RequestInterval: z.number().optional(),
                FailureThreshold: z.number().optional(),
                EnableSNI: z.boolean().optional(),
                Port: z.number().optional(),
                Regions: z.array(z.string()).optional(),
              })
              .optional(),
          })
          .optional(),
      ),
    );
    expect(checks).toHaveLength(UPTIME_TARGETS.length);

    const routeSource = await readFile(
      path.join(process.cwd(), "src/app/api/health/route.ts"),
      "utf8",
    );

    for (const target of UPTIME_TARGETS) {
      const config = checks.find(
        (candidate) =>
          candidate.Properties?.HealthCheckConfig?.ResourcePath === target.resourcePath,
      )?.Properties?.HealthCheckConfig;

      // A plain `HTTPS` check passes on any 200, including a parked domain's
      // and a CDN error shell's. The string is what makes green mean DiveDay.
      expect(config?.Type).toBe("HTTPS_STR_MATCH");
      expect(config?.SearchString).toBe(target.searchString);
      expect(config?.Port).toBe(443);
      expect(config?.EnableSNI).toBe(true);
      expect(config?.RequestInterval).toBe(target.requestIntervalSeconds);
      expect(config?.FailureThreshold).toBe(target.failureThreshold);
      // Left unset, Route 53 polls from every checker region and the interval
      // above becomes per region rather than per endpoint -- about a request
      // every two seconds. Naming the set is what keeps the invocation count
      // proportional to the monitor rather than to AWS's region list.
      expect(config?.Regions).toEqual([...target.checkerRegions]);
      // Three is Route 53's documented minimum; fewer is rejected at deploy
      // time, which is a slow way to learn it.
      expect(target.checkerRegions.length).toBeGreaterThanOrEqual(3);
      // The public host, not an internal name: an external check that resolves
      // through the account's own DNS is not an external check.
      expect(config?.FullyQualifiedDomainName).toBe("www.dive.day");

      // The same silence this whole file exists to prevent, one layer out: a
      // search string the route no longer writes does not error, it just never
      // matches, and the check goes red forever against a perfectly healthy
      // app. `"status":"ok"` on the wire is `status: "ok"` in the source.
      const [field, value] = target.searchString.split(":").map((part) => part.replaceAll('"', ""));
      expect(routeSource).toMatch(new RegExp(`${field}:\\s*"${value}"`));
    }
  });

  it("pages when the external monitor itself goes quiet, unlike every other alarm", () => {
    const template = synthesizeGlobal();
    const alarms = Object.values(
      resourcesOf(
        template,
        "AWS::CloudWatch::Alarm",
        z
          .looseObject({
            AlarmName: z.string().optional(),
            Namespace: z.string().optional(),
            MetricName: z.string().optional(),
            Statistic: z.string().optional(),
            Threshold: z.number().optional(),
            ComparisonOperator: z.string().optional(),
            TreatMissingData: z.string().optional(),
            AlarmActions: z.array(z.unknown()).optional(),
            AlarmDescription: z.string().optional(),
          })
          .optional(),
      ),
    );

    for (const target of UPTIME_TARGETS) {
      const alarm = alarms.find(
        (candidate) => candidate.Properties?.AlarmName === uptimeAlarmNameFor(target),
      );
      expect(alarm?.Properties?.Namespace).toBe("AWS/Route53");
      expect(alarm?.Properties?.MetricName).toBe("HealthCheckStatus");
      expect(alarm?.Properties?.Statistic).toBe("Minimum");
      expect(alarm?.Properties?.Threshold).toBe(1);
      expect(alarm?.Properties?.ComparisonOperator).toBe("LessThanThreshold");
      // **The assertion, not a detail.** Missing data here means the monitor
      // stopped reporting, which is indistinguishable from the outage it exists
      // to catch. Every other alarm in this stack says `notBreaching`; flipping
      // this one to match them would restore the gap it was built to close.
      expect(alarm?.Properties?.TreatMissingData).toBe("breaching");
      expect(alarm?.Properties?.AlarmActions).toHaveLength(1);
      expect(alarm?.Properties?.AlarmDescription).toContain(target.response);
    }
  });

  it("extracts each Core Web Vital as a value, scored at p75", () => {
    const template = synthesize();
    const filters = Object.values(
      resourcesOf(
        template,
        "AWS::Logs::MetricFilter",
        z
          .looseObject({
            FilterPattern: z.string().optional(),
            MetricTransformations: z
              .array(
                z.looseObject({
                  MetricName: z.string().optional(),
                  MetricValue: z.string().optional(),
                  DefaultValue: z.number().optional(),
                }),
              )
              .optional(),
          })
          .optional(),
      ),
    );
    const alarms = Object.values(
      resourcesOf(
        template,
        "AWS::CloudWatch::Alarm",
        z
          .looseObject({
            AlarmName: z.string().optional(),
            Threshold: z.number().optional(),
            ExtendedStatistic: z.string().optional(),
            ComparisonOperator: z.string().optional(),
            EvaluationPeriods: z.number().optional(),
          })
          .optional(),
      ),
    );

    for (const signal of WEB_VITAL_SIGNALS) {
      const transformation = filters
        .flatMap((filter) => filter.Properties?.MetricTransformations ?? [])
        .find((candidate) => candidate.MetricName === signal.metricName);
      // The measurement itself, not a count of reports.
      expect(transformation?.MetricValue).toBe(`$.${signal.field}`);
      // A page view that reported no INP did not score zero on it; publishing a
      // 0 would drag the percentile down until the metric flattered the app.
      expect(transformation?.DefaultValue).toBeUndefined();
      expect(
        filters.find((filter) =>
          filter.Properties?.MetricTransformations?.some(
            (candidate) => candidate.MetricName === signal.metricName,
          ),
        )?.Properties?.FilterPattern,
      ).toBe(webVitalFilterPatternFor(signal));

      const alarm = alarms.find(
        (candidate) => candidate.Properties?.AlarmName === webVitalAlarmNameFor(signal),
      );
      if (!signal.alarm) {
        // Collected and graphed for context, never paged on.
        expect(alarm).toBeUndefined();
        continue;
      }
      expect(alarm?.Properties?.ExtendedStatistic).toBe("p75");
      expect(alarm?.Properties?.Threshold).toBe(signal.goodThreshold);
      expect(alarm?.Properties?.ComparisonOperator).toBe("GreaterThanThreshold");
      // One slow hour is a visitor on hotel wifi; three is a regression.
      expect(alarm?.Properties?.EvaluationPeriods).toBe(3);
    }
  });

  it("reads the same vital field names the app writes", async () => {
    const source = await readFile(
      path.join(process.cwd(), "src/lib/platform/observability/web-vitals.ts"),
      "utf8",
    );
    const declared = [...source.matchAll(/field:\s*"([a-z]+)"/g)].map((match) => match[1]);
    expect(declared.length).toBe(WEB_VITAL_SIGNALS.length);
    // A metric filter naming a field the log line does not carry extracts
    // nothing, forever, without erroring -- the whole reason this guard exists.
    expect(WEB_VITAL_SIGNALS.map((signal) => signal.field).sort()).toEqual([...declared].sort());
  });

  it("scopes the RUM guest credential to one action on one app monitor", () => {
    const template = synthesize();
    const pools = Object.values(
      resourcesOf(
        template,
        "AWS::Cognito::IdentityPool",
        z.looseObject({ AllowUnauthenticatedIdentities: z.boolean().optional() }).optional(),
      ),
    );
    expect(pools).toHaveLength(1);
    // The point of the pool: an anonymous visitor gets a credential.
    expect(pools[0]?.Properties?.AllowUnauthenticatedIdentities).toBe(true);

    const guestRole = Object.values(
      resourcesOf(
        template,
        "AWS::IAM::Role",
        z
          .looseObject({
            RoleName: z.string().optional(),
            AssumeRolePolicyDocument: z.unknown().optional(),
          })
          .optional(),
      ),
    ).find((role) => role.Properties?.RoleName === "diveday-rum-guest");
    const trust = JSON.stringify(guestRole?.Properties?.AssumeRolePolicyDocument);
    // Both conditions are load-bearing: the role ARN ships in the browser
    // bundle, so it must be unassumable through anyone else's identity pool and
    // never reachable as an authenticated identity's role.
    expect(trust).toContain("cognito-identity.amazonaws.com:aud");
    expect(trust).toContain("unauthenticated");

    const rumStatements = Object.values(
      resourcesOf(
        template,
        "AWS::IAM::Policy",
        z
          .looseObject({
            PolicyDocument: z
              .looseObject({
                Statement: z
                  .array(
                    z.looseObject({
                      Action: z.unknown().optional(),
                      Resource: z.unknown().optional(),
                    }),
                  )
                  .optional(),
              })
              .optional(),
            Roles: z.array(z.unknown()).optional(),
          })
          .optional(),
      ),
    )
      .filter((policy) => JSON.stringify(policy.Properties?.Roles ?? []).includes("RumGuestRole"))
      .flatMap((policy) => policy.Properties?.PolicyDocument?.Statement ?? []);

    expect(rumStatements).toHaveLength(1);
    expect(rumStatements[0]?.Action).toBe("rum:PutRumEvents");
    expect(JSON.stringify(rumStatements[0]?.Resource)).not.toContain('"*"');
  });

  it("keeps RUM to performance telemetry, cookie-free, on the app's own origin", () => {
    const monitors = Object.values(
      resourcesOf(
        synthesize(),
        "AWS::RUM::AppMonitor",
        z
          .looseObject({
            Domain: z.string().optional(),
            CwLogEnabled: z.boolean().optional(),
            AppMonitorConfiguration: z
              .looseObject({
                Telemetries: z.array(z.string()).optional(),
                AllowCookies: z.boolean().optional(),
                EnableXRay: z.boolean().optional(),
              })
              .optional(),
          })
          .optional(),
      ),
    );
    expect(monitors).toHaveLength(1);
    const properties = monitors[0]?.Properties;
    // Errors are Sentry's; RUM's `http` telemetry would record request URLs,
    // and this app's include bearer-capability paths.
    expect(properties?.AppMonitorConfiguration?.Telemetries).toEqual(["performance"]);
    expect(properties?.AppMonitorConfiguration?.AllowCookies).toBe(false);
    expect(properties?.AppMonitorConfiguration?.EnableXRay).toBe(false);
    // RUM's own log group would have no retention policy, duplicating what
    // S13's bounded group already keeps.
    expect(properties?.CwLogEnabled).toBe(false);
    // The only server-side control on who may write here.
    expect(properties?.Domain).toBe("www.dive.day");
  });

  it("subscribes the operational mailbox to the alarm topic", () => {
    const subscriptions = Object.values(
      resourcesOf(
        synthesize(),
        "AWS::SNS::Subscription",
        z
          .looseObject({ Protocol: z.string().optional(), Endpoint: z.unknown().optional() })
          .optional(),
      ),
    );
    const email = subscriptions.filter((entry) => entry.Properties?.Protocol === "email");
    expect(email).toHaveLength(1);
    expect(email[0]?.Properties?.Endpoint).toBe("alerts@dive.day");
  });

  it("saves every Logs Insights query against the app group", () => {
    const definitions = Object.values(
      resourcesOf(
        synthesize(),
        "AWS::Logs::QueryDefinition",
        z
          .looseObject({
            Name: z.string().optional(),
            LogGroupNames: z.array(z.string()).optional(),
            QueryString: z.string().optional(),
          })
          .optional(),
      ),
    );
    expect(definitions).toHaveLength(SAVED_LOG_QUERIES.length);
    for (const definition of definitions) {
      expect(definition.Properties?.LogGroupNames).toEqual(["/diveday/app"]);
      expect(definition.Properties?.QueryString?.length).toBeGreaterThan(0);
    }
    expect(definitions.map((definition) => definition.Properties?.Name).sort()).toEqual(
      SAVED_LOG_QUERIES.map((query) => query.name).sort(),
    );
  });

  it("publishes one dashboard, with a widget for every signal", () => {
    const dashboards = Object.values(
      resourcesOf(
        synthesize(),
        "AWS::CloudWatch::Dashboard",
        z
          .looseObject({
            DashboardName: z.string().optional(),
            DashboardBody: z.unknown().optional(),
          })
          .optional(),
      ),
    );
    expect(dashboards).toHaveLength(1);
    const body = JSON.stringify(dashboards[0]?.Properties?.DashboardBody);
    for (const signal of LOG_SIGNALS) {
      expect(body).toContain(signal.metricName);
      expect(body).toContain(signal.title);
    }
  });

  it("counts no signal off the line a stranger can trigger", () => {
    // `public_route.existence_query_refused` is what `/s/%00` writes: an
    // anonymous GET, repeatable for free. It is damped per instance
    // (`reportRefusedQuery` in `src/proxy.ts`) and logged at `warn` for the
    // same reason -- the day a signal counts it, three curls page an operator.
    //
    // Both halves are pinned, because either alone leaves the door open: no
    // signal may name the event, and `AppErrors` must stay the only signal
    // that counts by *level*, since a second level-based signal at `warn`
    // would sweep this line up without ever naming it.
    for (const signal of LOG_SIGNALS) {
      expect(signal.events ?? []).not.toContain("public_route.existence_query_refused");
    }
    const byLevel = LOG_SIGNALS.filter((signal) => signal.level);
    expect(byLevel).toHaveLength(1);
    expect(byLevel[0]?.metricName).toBe("AppErrors");
    expect(byLevel[0]?.level).toBe("error");
  });

  it("hands the shipper's credentials to the app through the .env document, not an output", () => {
    const template = synthesize();
    const outputs = JSON.stringify(template.toJSON().Outputs);
    expect(outputs).toContain("/diveday/app");
    // The same rule the rest of the stack lives by: outputs carry names and
    // ARNs, never key material.
    expect(outputs).not.toContain("CLOUDWATCH_AWS_SECRET_ACCESS_KEY");
    expect(outputs).not.toContain("SecretAccessKey");
  });
});
