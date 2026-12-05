import * as cdk from "aws-cdk-lib";
import * as budgets from "aws-cdk-lib/aws-budgets";
import * as ce from "aws-cdk-lib/aws-ce";
import * as subscriptions from "aws-cdk-lib/aws-sns-subscriptions";
import type { InfraStack } from "../infra-stack";
import { alertEmailFrom, webhookHostFrom } from "../stack-config";
import type { addCdkDeployer } from "./cdk-deployer";
import type { readPreamble } from "./preamble";
import type { addRegSuit } from "./reg-suit";

export function addCostGuardrails(
  this: InfraStack,
  _ctx: ReturnType<typeof readPreamble> &
    ReturnType<typeof addRegSuit> &
    ReturnType<typeof addCdkDeployer>,
) {
  // 7. Cost guardrails - alert-only, never auto-disable anything.
  // See ADR 20260802-aws-cost-guardrails for why these two mechanisms and
  // these thresholds specifically.
  // The operational mailbox, not a personal inbox: every other alert path in
  // the product already terminated here (`ALERT_EMAIL` in
  // src/lib/platform/platform-mail.ts, Sentry issue alerts, the cron monitor's missed
  // check-in), and the AWS cost alerts were the one that still landed
  // somewhere else. Kept as a context override so a fork or a second account
  // can point it elsewhere without editing the stack (OPS-4).
  const alertEmail = alertEmailFrom(this);
  // Raised from 30 to 90 on 2026-09-10 (second amendment to ADR
  // 20260802-aws-cost-guardrails), in the same change that turned the
  // thresholds below from percentages into dollars. Both moves come from one
  // fact: this account then carried a Business Support+ subscription at about
  // $25/month (dropped to Basic on 2026-11-02; the floor is now $18.55 and the
  // first notification is $30 -- ADR amendment 2026-11-05), and a fixed floor that size cannot be made small relative to
  // any cap a pre-pilot app would be willing to set. The floor, read off the
  // August and early-September bills rather than estimated --
  //
  //   Business Support+                                  25.00
  //   S3, four buckets, visual regression the bulk of it  12.00
  //   Route 53 health check (30s, string match)            2.75
  //   CloudWatch metrics and alarms past the free ten      2.50
  //   Secrets Manager, three secrets                       1.20
  //   Tax                                                  0.10
  //                                                      ------
  //                                                       43.55
  //
  // -- is 145% of the old $30 cap, so every one of the five notifications
  // would have fired on the first day of every month forever, on cost that
  // never changes. 90 leaves roughly twice the floor in headroom for the
  // things that are about to start costing money (the media distribution now
  // that the account is verified, SES and SNS once shops send, RUM), which is
  // what the cap is for. The S3 line is the one to be suspicious of rather
  // than to budget around: nothing has attributed it to a bucket, and issue
  // #1651 is where that gets done.
  const monthlyBudgetLimit = Number(this.node.tryGetContext("monthlyBudgetLimit") ?? 90);

  const emailSubscriber = (address: string): budgets.CfnBudget.SubscriberProperty => ({
    subscriptionType: "EMAIL",
    address,
  });

  // **Dollars, not percentages.** `thresholdType` read `PERCENTAGE` until
  // 2026-09-10, and a percentage threshold is a statement about the cap where
  // the thing anyone wants to be told about is the bill. While the fixed
  // floor was $1.40 the two were interchangeable and the percentage read more
  // naturally; at $43.55 they are not, because 50% of any cap low enough to
  // be an early warning is *below* the cost of doing nothing. The deeper
  // problem is that a percentage silently re-prices every threshold whenever
  // fixed cost is added -- which is exactly what a support subscription did
  // here, with nothing in the stack changing. An absolute figure is chosen
  // against the floor, says what it means in the notification email, and
  // stays put when the cap moves.
  const budgetNotification = (
    notificationType: "ACTUAL" | "FORECASTED",
    thresholdUsd: number,
  ): budgets.CfnBudget.NotificationWithSubscribersProperty => ({
    notification: {
      notificationType,
      comparisonOperator: "GREATER_THAN",
      threshold: thresholdUsd,
      thresholdType: "ABSOLUTE_VALUE",
    },
    subscribers: [emailSubscriber(alertEmail)],
  });

  // No `budgetName` here, deliberately: a fixed one collides with itself on
  // the replacement `--context monthlyBudgetLimit=...` forces. See the
  // "Troubleshooting" note in docs/engineering/infrastructure-runbook.md
  // S6 for the mechanism; the resolved name is in the output below.
  const monthlyCostGuardrail = new budgets.CfnBudget(this, "MonthlyCostGuardrail", {
    budget: {
      budgetType: "COST",
      timeUnit: "MONTHLY",
      budgetLimit: {
        amount: monthlyBudgetLimit,
        unit: "USD",
      },
    },
    notificationsWithSubscribers: [
      // About $11 above the $18.55 floor: the first month in which something is
      // running that was not running before. This is the notification the
      // whole guardrail exists for, and the one the old 50% had stopped
      // being able to be.
      budgetNotification("ACTUAL", 30),
      budgetNotification("ACTUAL", 70),
      // Trending to exceed the cap before the month is over.
      budgetNotification("FORECASTED", monthlyBudgetLimit),
      budgetNotification("ACTUAL", monthlyBudgetLimit),
      // Outside-normal-bands siren: still just an email, nothing stops running.
      budgetNotification("ACTUAL", monthlyBudgetLimit * 2),
    ],
  });

  new cdk.CfnOutput(this, "MonthlyCostGuardrailBudgetName", {
    value: monthlyCostGuardrail.ref,
    description:
      "AWS-assigned name of the monthly cost guardrail budget (Billing and Cost Management -> Budgets). No longer a fixed literal -- see the comment above.",
  });

  // AWS-managed Cost Anomaly Detection catches an unexpectedly fast rate of
  // increase in any one service - the thing the fixed budget thresholds
  // above can't see while spend is still comfortably under the cap.
  const anomalyMonitor = new ce.CfnAnomalyMonitor(this, "ServiceCostAnomalyMonitor", {
    monitorName: "diveday-service-cost-anomalies",
    monitorType: "DIMENSIONAL",
    monitorDimension: "SERVICE",
  });

  new ce.CfnAnomalySubscription(this, "ServiceCostAnomalySubscription", {
    subscriptionName: "diveday-service-cost-anomaly-alerts",
    frequency: "DAILY",
    monitorArnList: [anomalyMonitor.attrMonitorArn],
    subscribers: [{ type: "EMAIL", address: alertEmail }],
    thresholdExpression: JSON.stringify({
      Dimensions: {
        Key: "ANOMALY_TOTAL_IMPACT_ABSOLUTE",
        MatchOptions: ["GREATER_THAN_OR_EQUAL"],
        Values: ["1"],
      },
    }),
  });

  new cdk.CfnOutput(this, "CostAlertEmail", {
    value: alertEmail,
    description:
      "Where budget threshold and cost-anomaly alerts are sent. Override with --context alertEmail=...",
  });

  // The app's own origin, used to subscribe its webhook routes to the two SNS
  // topics below (SES delivery events in S8, SMS delivery receipts in S10).
  // Both were runbook steps until ADR 20260803-webhook-subscriptions-in-cdk;
  // an unsubscribed topic is the failure nothing detects, because every hop
  // either side of it looks perfectly healthy while no event ever arrives.
  //
  // Defaulted rather than gated behind an opt-in flag, deliberately. A
  // conditional subscription is worse than no automation: once created by a
  // flagged deploy, the next *unflagged* `cdk deploy` drops the resource from
  // the template and CloudFormation deletes it - restoring the exact silent
  // gap this exists to close, at the moment someone least expects it.
  //
  // Must be the canonical origin. `dive.day` 308-redirects to `www.dive.day`,
  // and a redirect is not a confirmation.
  const webhookHost = webhookHostFrom(this);
  const webhookSubscription = (path: string) =>
    new subscriptions.UrlSubscription(`${webhookHost}${path}`);

  return { alertEmail, webhookHost, webhookSubscription };
}
