import * as cdk from "aws-cdk-lib";
import * as cloudwatch from "aws-cdk-lib/aws-cloudwatch";
import * as cloudwatchActions from "aws-cdk-lib/aws-cloudwatch-actions";
import * as cognito from "aws-cdk-lib/aws-cognito";
import * as iam from "aws-cdk-lib/aws-iam";
import * as logs from "aws-cdk-lib/aws-logs";
import * as rum from "aws-cdk-lib/aws-rum";
import * as sns from "aws-cdk-lib/aws-sns";
import * as subscriptions from "aws-cdk-lib/aws-sns-subscriptions";
import type { InfraStack } from "../infra-stack";
import {
  alarmDescriptionFor,
  alarmNameFor,
  filterPatternsFor,
  LOG_SIGNALS,
  METRIC_NAMESPACE,
  MUTATION_DURATION_SIGNAL,
  mutationDurationFilterPattern,
  queryConstructIdFor,
  RENDER_DB_QUERIES_SIGNAL,
  renderDbQueriesFilterPatternFor,
  SAVED_LOG_QUERIES,
  UNDELIVERED,
  WEB_VITAL_SIGNALS,
  webVitalAlarmNameFor,
  webVitalFilterPatternFor,
} from "../observability";
import type { addBackups } from "./backups";
import type { addCdkDeployer } from "./cdk-deployer";
import type { addCostGuardrails } from "./cost-guardrails";
import type { readPreamble } from "./preamble";
import type { addRegSuit } from "./reg-suit";
import type { addSesCredential } from "./ses-credential";
import { APP_LOG_GROUP_NAME, LOG_SHIPPER_USER_NAME } from "./shared";
import type { addSms } from "./sms";
import { alarmOnUndelivered } from "./webhook-topic";

export function addObservability(
  this: InfraStack,
  ctx: ReturnType<typeof readPreamble> &
    ReturnType<typeof addRegSuit> &
    ReturnType<typeof addCdkDeployer> &
    ReturnType<typeof addCostGuardrails> &
    ReturnType<typeof addSesCredential> &
    ReturnType<typeof addSms> &
    ReturnType<typeof addBackups>,
) {
  const {
    alertEmail,
    envValues,
    mintAccessKey,
    smsMonthlySpendLimitUsd,
    textsUndelivered,
    webhookHost,
  } = ctx;
  // 13. Observability: where the app's own log lines go, what is counted, and
  // what wakes somebody up. See ADR 20260806-cloudwatch-log-shipping and
  // docs/engineering/cloudwatch-observability-runbook.md.
  //
  // The gap this fills. DiveDay runs on Vercel, whose log view is a live tail
  // with about an hour of history and no query language. Sentry catches what
  // *throws*. Neither keeps what the app *decided*: a Stripe webhook refusing
  // a payment against a cancelled booking, a reminder that never sent, a prune
  // that failed one table. Those are `log()` lines on stdout, and until now
  // they were gone by the time anyone thought to look for them.
  //
  // Four resources, in the order a question gets answered: a group to keep the
  // lines, metric filters to count the ones worth counting, alarms to say so,
  // and a dashboard plus saved queries to look at afterwards.
  const appLogGroup = new logs.LogGroup(this, "AppLogs", {
    logGroupName: APP_LOG_GROUP_NAME,
    // A month: long enough to answer "what happened at last month-end", short
    // enough that the record of every payment decision is not an open-ended
    // liability. Same bounded posture as the SMS receipt groups in S10, and
    // the reason the group is declared here at all rather than left for the
    // shipper's first write to create - a group CloudWatch creates for you
    // never expires anything.
    retention: logs.RetentionDays.ONE_MONTH,
    removalPolicy: cdk.RemovalPolicy.DESTROY,
  });

  const logShipperUser = new iam.User(this, "CloudWatchLogShipperUser", {
    userName: LOG_SHIPPER_USER_NAME,
  });
  logShipperUser.addToPrincipalPolicy(
    new iam.PolicyStatement({
      // Append to streams in this one group, and nothing else. No
      // CreateLogGroup (which would let the app make an unexpiring group and
      // keep its own operational record forever), no Describe/Get/Filter
      // (this credential lives in a third party's environment and has no
      // business reading DiveDay's logs back), no Delete anything.
      actions: ["logs:CreateLogStream", "logs:PutLogEvents"],
      resources: [`${appLogGroup.logGroupArn}:*`],
    }),
  );

  const logShipperKey = mintAccessKey("CloudWatchLogShipperAccessKey", logShipperUser);
  envValues.CLOUDWATCH_AWS_REGION = this.region;
  envValues.CLOUDWATCH_AWS_ACCESS_KEY_ID = logShipperKey.id;
  envValues.CLOUDWATCH_AWS_SECRET_ACCESS_KEY = logShipperKey.secret;
  // The literal, not `appLogGroup.logGroupName`: the latter synthesizes a
  // `Ref` token, and this value is read by a human out of the credentials
  // document as often as it is pasted into Vercel.
  envValues.CLOUDWATCH_LOG_GROUP = APP_LOG_GROUP_NAME;

  // Alarms land in the same mailbox as every other operational alert (S7's
  // cost guardrails, the in-app new-account and demo alerts, Sentry's issue
  // alerts). One inbox to watch is the whole point; a second alert channel
  // nobody reads is worse than no alarm.
  //
  // An SNS email subscription needs a confirmation click that no API can
  // perform, which is why this is one of the few things here that turns into
  // a manual action (S17, `confirm-observability-alarms`).
  const observabilityAlarms = new sns.Topic(this, "ObservabilityAlarms", {
    topicName: "diveday-observability-alarms",
    displayName: "DiveDay alarms",
  });
  observabilityAlarms.addSubscription(new subscriptions.EmailSubscription(alertEmail));
  const alarmAction = new cloudwatchActions.SnsAction(observabilityAlarms);

  // SMS spend, alarmed before the account spend limit is reached. Past the
  // limit AWS silently stops sending for the rest of the month, and every
  // reminder after that is dropped with nothing in the app to say so. AWS
  // publishes `SMSMonthToDateSpentUSD` itself, so this only watches it. The
  // limit is set by the account guard in S10, from the same constant.
  new cloudwatch.Alarm(this, "SmsMonthToDateSpendAlarm", {
    alarmName: "diveday-sms-month-to-date-spend",
    alarmDescription:
      `SMS spend this month has passed 80% of the $${smsMonthlySpendLimitUsd} account limit. ` +
      "At the limit AWS stops sending texts until the 1st. Check for a sending loop first, then raise the limit " +
      "(docs/engineering/sms-delivery-receipts-runbook.md, 'Spend limit and country rules').",
    metric: new cloudwatch.Metric({
      namespace: "AWS/SNS",
      metricName: "SMSMonthToDateSpentUSD",
      statistic: "Maximum",
      period: cdk.Duration.hours(1),
    }),
    threshold: smsMonthlySpendLimitUsd * 0.8,
    evaluationPeriods: 1,
    comparisonOperator: cloudwatch.ComparisonOperator.GREATER_THAN_OR_EQUAL_TO_THRESHOLD,
    // No texts sent means no datapoint, and no spend.
    treatMissingData: cloudwatch.TreatMissingData.NOT_BREACHING,
  }).addAlarmAction(alarmAction);

  alarmOnUndelivered(this, textsUndelivered, {
    undelivered: UNDELIVERED.texts,
    action: alarmAction,
  });

  // One registry row becomes a filter and a dashboard series, and optionally
  // an alarm. See
  // infra/lib/observability.ts for why the set is deliberately small.
  const signalMetrics = LOG_SIGNALS.map((signal) => {
    filterPatternsFor(signal).forEach((pattern, index) => {
      new logs.MetricFilter(this, `${signal.metricName}Filter${index === 0 ? "" : index + 1}`, {
        logGroup: appLogGroup,
        metricNamespace: METRIC_NAMESPACE,
        metricName: signal.metricName,
        filterPattern: logs.FilterPattern.literal(pattern),
        metricValue: "1",
        // Publish a 0 for a period the app logged in but this signal did not
        // match. Without it a metric filter emits nothing at all when things are
        // fine, so every graph is gappy and every alarm sits at
        // INSUFFICIENT_DATA - which reads identically to "the alarm is broken".
        defaultValue: 0,
      });
    });
    // No `label` here, deliberately: a labelled metric forces CloudFormation
    // to render the alarm as a metric-math query rather than the flat
    // MetricName/Period form, which is harder to read in the console and in a
    // template diff. The dashboard adds the label where it is actually shown.
    const metric = new cloudwatch.Metric({
      namespace: METRIC_NAMESPACE,
      metricName: signal.metricName,
      statistic: "Sum",
      period: cdk.Duration.minutes(signal.periodMinutes),
    });
    if (signal.alarm !== false) {
      const alarm = new cloudwatch.Alarm(this, `${signal.metricName}Alarm`, {
        alarmName: alarmNameFor(signal),
        alarmDescription: alarmDescriptionFor(signal),
        metric,
        threshold: signal.threshold,
        evaluationPeriods: 1,
        comparisonOperator: cloudwatch.ComparisonOperator.GREATER_THAN_OR_EQUAL_TO_THRESHOLD,
        // A quiet app is a healthy app. `defaultValue` above covers the periods
        // the app logged anything at all; a genuinely idle period has no
        // datapoint, and treating that as breaching would page on a slow Tuesday.
        treatMissingData: cloudwatch.TreatMissingData.NOT_BREACHING,
      });
      alarm.addAlarmAction(alarmAction);
    }
    return metric;
  });

  // SES's own bounce and complaint rates, alarmed at the line where AWS
  // starts a review (S8 sends; infra/lib/observability.ts says why the
  // thresholds are what they are). AWS publishes the metric; this only
  // watches it, so there is no filter and no custom metric to pay for.
  // SES's own bounce and complaint rates are alarmed in the email stack
  // (infra/lib/email-stack.ts), not here: `AWS/SES` publishes them in the
  // sending region, and an alarm cannot notify a topic in another one.

  // Core Web Vitals, read out of the `web_vital.reported` line the browser
  // beacon writes (ADR 20260806-cloudwatch-rum-and-vitals). Same machinery as
  // the counts above with one difference that matters: `metricValue` names a
  // *field* rather than the literal 1, so the metric carries the measurement
  // and the statistic below scores it.
  const vitalMetrics = WEB_VITAL_SIGNALS.map((signal) => {
    const filter = new logs.MetricFilter(this, `${signal.metricName}Filter`, {
      logGroup: appLogGroup,
      metricNamespace: METRIC_NAMESPACE,
      metricName: signal.metricName,
      filterPattern: logs.FilterPattern.literal(webVitalFilterPatternFor(signal)),
      metricValue: `$.${signal.field}`,
      // No `defaultValue` here, unlike the counts: a page view that reported
      // no INP did not score zero on it, and publishing a 0 would drag the
      // percentile down until the metric flattered the app.
    });
    // p75, not average: Core Web Vitals are scored at the 75th percentile
    // because a mean lets a fast majority hide a slow quarter, and the slow
    // quarter is the people giving up on a booking form.
    const metric = filter.metric({
      statistic: "p75",
      period: cdk.Duration.hours(1),
    });
    if (signal.alarm) {
      new cloudwatch.Alarm(this, `${signal.metricName}Alarm`, {
        alarmName: webVitalAlarmNameFor(signal),
        alarmDescription: `${signal.title} is past Google's "good" boundary. ${signal.response}`,
        metric,
        threshold: signal.goodThreshold,
        comparisonOperator: cloudwatch.ComparisonOperator.GREATER_THAN_THRESHOLD,
        // Three hours, not one. A single slow hour on a young product is one
        // visitor on hotel wifi; a sustained regression is a deploy.
        evaluationPeriods: 3,
        treatMissingData: cloudwatch.TreatMissingData.NOT_BREACHING,
      }).addAlarmAction(alarmAction);
    }
    return metric.with({ label: signal.title });
  });

  // **Undimensioned, deliberately.** A `dimensions: { Action: "$.action" }`
  // here publishes one billed custom metric per distinct action label --
  // $0.30 each per month, and this app has thirty-odd server actions, so the
  // registry's "one metric" becomes about $9/month the day mutations start
  // flowing (2026-09-01 cost audit, issue #1241). What it would buy is a
  // per-action breakdown of the same log lines the "Slowest mutations (p75)"
  // widget twenty lines below already ranks by action, on demand, for the
  // price of a query. So the metric is the aggregate trend -- the thing worth
  // watching over time -- and the ranking stays in Logs Insights, where a
  // reader deciding which mutation to optimise already looks.
  const mutationDurationFilter = new logs.MetricFilter(this, "MutationDurationFilter", {
    logGroup: appLogGroup,
    metricNamespace: METRIC_NAMESPACE,
    metricName: MUTATION_DURATION_SIGNAL.metricName,
    filterPattern: logs.FilterPattern.literal(mutationDurationFilterPattern()),
    metricValue: `$.${MUTATION_DURATION_SIGNAL.field}`,
  });
  const mutationDurationMetric = mutationDurationFilter.metric({
    statistic: "p75",
    period: cdk.Duration.hours(1),
  });

  // What a server render cost: statements sent, their summed time and wall time, each one
  // undimensioned metric for the reason the mutation filter above gives --
  // a `Route` dimension would bill one metric per route template, over a
  // hundred of them. The per-route ranking is the "Heaviest renders by
  // route" widget below, reading the same lines.
  const renderCostMetrics = RENDER_DB_QUERIES_SIGNAL.metrics.map((signal) =>
    new logs.MetricFilter(this, `${signal.metricName}Filter`, {
      logGroup: appLogGroup,
      metricNamespace: METRIC_NAMESPACE,
      metricName: signal.metricName,
      filterPattern: logs.FilterPattern.literal(renderDbQueriesFilterPatternFor(signal)),
      metricValue: `$.${signal.field}`,
    })
      .metric({ statistic: "p95", period: cdk.Duration.hours(1) })
      .with({ label: signal.title }),
  );

  // Amazon CloudWatch RUM: the session, geography, and device context the
  // metrics above cannot answer. The browser reaches it through a Cognito
  // identity pool, because `PutRumEvents` has to be callable by a visitor who
  // has not identified themselves and never will.
  const rumAppMonitorName = "diveday";
  const rumIdentityPool = new cognito.CfnIdentityPool(this, "RumIdentityPool", {
    identityPoolName: "diveday_rum",
    // The whole point: an anonymous visitor exchanges nothing for a
    // short-lived credential scoped to the one action below.
    allowUnauthenticatedIdentities: true,
  });

  const rumGuestRole = new iam.Role(this, "RumGuestRole", {
    roleName: "diveday-rum-guest",
    description: "Lets an anonymous browser session write RUM events, and nothing else.",
    assumedBy: new iam.FederatedPrincipal(
      "cognito-identity.amazonaws.com",
      {
        // Both conditions are load-bearing. The `aud` binds the role to *this*
        // identity pool, so a role ARN that leaks (and it does leak -- it ships
        // in the browser bundle) cannot be assumed through somebody else's
        // pool. The `amr` binds it to the unauthenticated flow, so it can
        // never be handed out as if it were an authenticated identity's role.
        StringEquals: { "cognito-identity.amazonaws.com:aud": rumIdentityPool.ref },
        "ForAnyValue:StringLike": { "cognito-identity.amazonaws.com:amr": "unauthenticated" },
      },
      "sts:AssumeRoleWithWebIdentity",
    ),
  });
  rumGuestRole.addToPrincipalPolicy(
    new iam.PolicyStatement({
      // One action, one app monitor. This credential is public by
      // construction -- anyone can open the site and mint one -- so the only
      // meaningful bound is how little it can do. The worst an abuser
      // achieves is writing junk page views into this monitor's own data.
      actions: ["rum:PutRumEvents"],
      resources: [`arn:aws:rum:${this.region}:${this.account}:appmonitor/${rumAppMonitorName}`],
    }),
  );

  new cognito.CfnIdentityPoolRoleAttachment(this, "RumIdentityPoolRoles", {
    identityPoolId: rumIdentityPool.ref,
    roles: { unauthenticated: rumGuestRole.roleArn },
  });

  const rumAppMonitor = new rum.CfnAppMonitor(this, "RumAppMonitor", {
    name: rumAppMonitorName,
    // RUM refuses events whose Origin header is not listed. It is the only
    // server-side control on who may write here, so it is set to the app's
    // canonical host rather than left open.
    domain: new URL(webhookHost).hostname,
    // Off: RUM would otherwise create its own log group with no retention
    // policy, duplicating what S13's group already keeps under a bounded one.
    cwLogEnabled: false,
    appMonitorConfiguration: {
      identityPoolId: rumIdentityPool.ref,
      guestRoleArn: rumGuestRole.roleArn,
      allowCookies: false,
      enableXRay: false,
      // A tenth of sessions (issue #3652). RUM is the one per-event line on
      // the bill; geography and device mixes survive sampling, and the Core
      // Web Vitals alarms read /api/vitals, which is never sampled. The
      // browser passes its own rate (src/app/rum-client.tsx, default 0.1,
      // NEXT_PUBLIC_RUM_SAMPLE_RATE overrides) -- keep the two equal.
      sessionSampleRate: 0.1,
      // Performance only. Errors are Sentry's, and RUM's `http` telemetry
      // records request URLs -- which in this app include bearer-capability
      // paths (docs/engineering/capability-telemetry-runbook.md).
      telemetries: ["performance"],
    },
  });

  // Public by necessity: the browser is the only consumer, and none of the
  // four is a secret -- the identity pool hands the same credential to anyone
  // who loads the page, and it can do exactly one thing.
  envValues.NEXT_PUBLIC_RUM_APP_MONITOR_ID = rumAppMonitor.attrId;
  envValues.NEXT_PUBLIC_RUM_IDENTITY_POOL_ID = rumIdentityPool.ref;
  envValues.NEXT_PUBLIC_RUM_GUEST_ROLE_ARN = rumGuestRole.roleArn;
  envValues.NEXT_PUBLIC_RUM_REGION = this.region;

  // The one page to open when someone asks how the app is doing. Counts along
  // the top, trends underneath, and the raw lines at the bottom so a spike is
  // one scroll from the events that caused it rather than a separate console.
  const observabilityDashboard = new cloudwatch.Dashboard(this, "ObservabilityDashboard", {
    dashboardName: "DiveDay",
    defaultInterval: cdk.Duration.days(7),
  });
  observabilityDashboard.addWidgets(
    new cloudwatch.SingleValueWidget({
      title: "Last 7 days",
      metrics: signalMetrics.map((metric, index) =>
        metric.with({ label: LOG_SIGNALS[index]?.title }),
      ),
      width: 24,
      height: 4,
    }),
  );
  // Two graphs per row, in registry order, so adding a signal extends the page
  // rather than requiring a layout decision.
  for (let index = 0; index < signalMetrics.length; index += 2) {
    observabilityDashboard.addWidgets(
      ...signalMetrics.slice(index, index + 2).map(
        (metric, offset) =>
          new cloudwatch.GraphWidget({
            title: LOG_SIGNALS[index + offset]?.title,
            left: [metric],
            width: 12,
            height: 6,
          }),
      ),
    );
  }
  observabilityDashboard.addWidgets(
    new cloudwatch.GraphWidget({
      title: "Core Web Vitals (p75) -- timings",
      left: vitalMetrics.filter((_metric, index) => WEB_VITAL_SIGNALS[index]?.field !== "cls"),
      // Google's LCP boundary, drawn on the graph so a reader does not have to
      // remember it to know whether the line is where it should be.
      leftAnnotations: [{ value: 2_500, label: "LCP good <= 2.5s" }],
      width: 12,
      height: 6,
    }),
    new cloudwatch.GraphWidget({
      title: "Cumulative Layout Shift (p75)",
      // Its own widget: CLS is a unitless fraction under 1 and would be a flat
      // line against milliseconds in the thousands.
      left: vitalMetrics.filter((_metric, index) => WEB_VITAL_SIGNALS[index]?.field === "cls"),
      leftAnnotations: [{ value: 0.1, label: "good <= 0.1" }],
      width: 12,
      height: 6,
    }),
    new cloudwatch.GraphWidget({
      title: MUTATION_DURATION_SIGNAL.title,
      left: [mutationDurationMetric],
      width: 24,
      height: 6,
    }),
    new cloudwatch.GraphWidget({
      title: "Server render cost (p95)",
      // Statements on the left, milliseconds on the right: two units that
      // would flatten each other on one axis.
      left: renderCostMetrics.slice(0, 1),
      right: renderCostMetrics.slice(1),
      width: 24,
      height: 6,
    }),
  );
  observabilityDashboard.addWidgets(
    new cloudwatch.LogQueryWidget({
      title: "Slowest routes by LCP (p75)",
      logGroupNames: [APP_LOG_GROUP_NAME],
      queryLines: [
        "fields route, lcp",
        'filter event = "web_vital.reported" and ispresent(lcp)',
        "stats pct(lcp, 75) as lcpP75, count(*) as views by route",
        "sort lcpP75 desc",
        "limit 20",
      ],
      width: 24,
      height: 9,
    }),
    new cloudwatch.LogQueryWidget({
      title: "Slowest mutations (p75)",
      logGroupNames: [APP_LOG_GROUP_NAME],
      queryLines: [
        "fields @timestamp, action, durationMs",
        // No leading pipe: the widget joins these lines with one.
        'filter event = "mutation_duration.reported" and ispresent(durationMs)',
        "stats pct(durationMs, 75) as durationP75, count(*) as mutations by action",
        "sort durationP75 desc",
        "limit 40",
      ],
      width: 24,
      height: 9,
    }),
    new cloudwatch.LogQueryWidget({
      title: "Heaviest renders by route (p95)",
      logGroupNames: [APP_LOG_GROUP_NAME],
      queryLines: [
        "fields route, queries, ms, db_ms",
        `filter event = "${RENDER_DB_QUERIES_SIGNAL.event}"`,
        "stats pct(queries, 95) as queriesP95, pct(ms, 95) as msP95, pct(db_ms, 95) as dbMsP95, count(*) as renders by route",
        "sort msP95 desc",
        "limit 40",
      ],
      width: 24,
      height: 9,
    }),
    new cloudwatch.LogQueryWidget({
      title: "Handled errors, newest first",
      logGroupNames: [APP_LOG_GROUP_NAME],
      queryLines: [
        "fields @timestamp, event, @message",
        'filter level = "error"',
        "sort @timestamp desc",
        "limit 50",
      ],
      width: 24,
      height: 9,
    }),
    new cloudwatch.LogQueryWidget({
      title: "Event volume by code",
      logGroupNames: [APP_LOG_GROUP_NAME],
      queryLines: ["fields event", "stats count(*) as lines by event, level", "sort lines desc"],
      width: 24,
      height: 9,
    }),
  );

  // Saved Logs Insights queries: the free half of this, and where every event
  // code that did not earn a metric stays answerable. A query definition costs
  // nothing and is the difference between an operator picking a question off a
  // list at 6am and writing query syntax against a schema from memory.
  for (const query of SAVED_LOG_QUERIES) {
    new logs.CfnQueryDefinition(this, `LogQuery${queryConstructIdFor(query)}`, {
      name: query.name,
      queryString: query.queryString,
      logGroupNames: [APP_LOG_GROUP_NAME],
    });
  }

  new cdk.CfnOutput(this, "AppLogGroupName", {
    value: APP_LOG_GROUP_NAME,
    description:
      "CloudWatch Logs group the app ships its structured lines to. Set as CLOUDWATCH_LOG_GROUP; retention is one month.",
  });

  new cdk.CfnOutput(this, "ObservabilityAlarmTopicArn", {
    value: observabilityAlarms.topicArn,
    description: `SNS topic carrying the log-signal alarms. ${alertEmail} is subscribed by this stack and must confirm the subscription email once.`,
  });

  new cdk.CfnOutput(this, "ObservabilityDashboardUrl", {
    value: `https://${this.region}.console.aws.amazon.com/cloudwatch/home?region=${this.region}#dashboards/dashboard/${observabilityDashboard.dashboardName}`,
    description: "The CloudWatch dashboard built from infra/lib/observability.ts.",
  });

  new cdk.CfnOutput(this, "RumAppMonitorName", {
    value: rumAppMonitorName,
    description: `CloudWatch RUM app monitor (console: RUM -> ${rumAppMonitorName}). Its four NEXT_PUBLIC_RUM_* values are in the credentials document; all are public by design.`,
  });

  return { alarmAction, observabilityAlarms };
}
