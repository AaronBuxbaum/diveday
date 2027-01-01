import * as cdk from "aws-cdk-lib";
import { Match, Template } from "aws-cdk-lib/assertions";
import { describe, expect, it } from "vitest";
import { z } from "zod";
import { EmailStack } from "./email-stack";
import { InfraStack } from "./infra-stack";
import { UNDELIVERED, undeliveredAlarmNameFor } from "./observability";
import { resourcesOf } from "./template.test-support";

const env = { account: "123456789012", region: "us-east-2" };

const stacks = [
  {
    name: "email",
    template: () => Template.fromStack(new EmailStack(new cdk.App(), "DiveDayEmail", { env })),
    paths: ["/api/webhooks/email-inbound", "/api/webhooks/ses"],
    deployedAs: [
      "SesEmailEventNotificationshttpswwwdivedayapiwebhooksses2722168A",
      "SesInboundMailNotificationshttpswwwdivedayapiwebhooksemailinboundA2F69A07",
    ],
    undelivered: [UNDELIVERED.emailEvents, UNDELIVERED.inboundEmail],
  },
  {
    name: "main",
    template: () => Template.fromStack(new InfraStack(new cdk.App(), "DiveDay", { env })),
    paths: ["/api/webhooks/sms"],
    deployedAs: ["SmsDeliveryReceiptshttpswwwdivedayapiwebhookssms924886E4"],
    undelivered: [UNDELIVERED.texts],
  },
];

const subscription = z.looseObject({
  Protocol: z.string(),
  Endpoint: z.unknown(),
  DeliveryPolicy: z
    .object({
      healthyRetryPolicy: z.object({
        numRetries: z.number(),
        minDelayTarget: z.number(),
        maxDelayTarget: z.number(),
        backoffFunction: z.literal("LINEAR"),
      }),
    })
    .optional(),
  RedrivePolicy: z
    .object({
      deadLetterTargetArn: z.object({ "Fn::GetAtt": z.tuple([z.string(), z.literal("Arn")]) }),
    })
    .optional(),
});

describe.each(stacks)("the $name stack's webhook topics", (stack) => {
  const { template, paths, deployedAs, undelivered } = stack;
  const built = template();
  const subscriptions = resourcesOf(built, "AWS::SNS::Subscription", subscription, {
    Properties: { Protocol: "https" },
  });
  const webhooks = Object.values(subscriptions).map((row) => row.Properties);
  const queues = resourcesOf(built, "AWS::SQS::Queue", z.looseObject({ QueueName: z.string() }));

  it("replaces a subscription SNS has deleted, where an update would fail the deploy", () => {
    expect(Object.keys(subscriptions).sort()).toEqual(deployedAs);
    for (const { Endpoint } of webhooks) {
      const { origin, search } = new URL(z.string().parse(Endpoint));
      expect(origin).toBe("https://www.dive.day");
      expect(search).toMatch(/^\?round=\d+$/);
    }
  });

  it("retries each webhook for most of an hour, inside what SNS and the app allow", () => {
    expect(webhooks.map((row) => new URL(z.string().parse(row.Endpoint)).pathname).sort()).toEqual(
      paths,
    );
    for (const { DeliveryPolicy } of webhooks) {
      const retry = DeliveryPolicy?.healthyRetryPolicy;
      const seconds = retry
        ? (retry.numRetries * (retry.minDelayTarget + retry.maxDelayTarget)) / 2
        : 0;
      expect(seconds).toBeGreaterThan(45 * 60);
      expect(seconds).toBeLessThan(3_600);
    }
  });

  it("keeps what the app never took, in a queue of its own that raises an alarm", () => {
    const kept = webhooks.map((row) => row.RedrivePolicy?.deadLetterTargetArn["Fn::GetAtt"][0]);
    expect(kept.map((id) => queues[id ?? ""]?.Properties.QueueName).sort()).toEqual(
      undelivered.map((queue) => queue.queueName).sort(),
    );
    for (const queue of undelivered) {
      built.hasResourceProperties("AWS::CloudWatch::Alarm", {
        AlarmName: undeliveredAlarmNameFor(queue),
        Namespace: "AWS/SQS",
        MetricName: "ApproximateNumberOfMessagesVisible",
        ComparisonOperator: "GreaterThanOrEqualToThreshold",
        Threshold: 1,
        AlarmActions: [Match.anyValue()],
      });
    }
  });

  it("keeps each message two weeks, encrypted, and answers only over TLS", () => {
    expect(undelivered).not.toHaveLength(0);
    for (const { queueName } of undelivered) {
      built.hasResourceProperties("AWS::SQS::Queue", {
        QueueName: queueName,
        MessageRetentionPeriod: 14 * 24 * 60 * 60,
        SqsManagedSseEnabled: true,
      });
      const [id] =
        Object.entries(queues).find(([, q]) => q.Properties.QueueName === queueName) ?? [];
      built.hasResourceProperties("AWS::SQS::QueuePolicy", {
        Queues: [{ Ref: id }],
        PolicyDocument: {
          Statement: Match.arrayWith([
            Match.objectLike({
              Effect: "Deny",
              Condition: { Bool: { "aws:SecureTransport": "false" } },
            }),
          ]),
        },
      });
    }
  });
});
