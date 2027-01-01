import * as cdk from "aws-cdk-lib";
import * as cloudwatch from "aws-cdk-lib/aws-cloudwatch";
import type * as cloudwatchActions from "aws-cdk-lib/aws-cloudwatch-actions";
import * as sns from "aws-cdk-lib/aws-sns";
import * as subscriptions from "aws-cdk-lib/aws-sns-subscriptions";
import * as sqs from "aws-cdk-lib/aws-sqs";
import type { Construct } from "constructs";
import { type UndeliveredQueue, undeliveredAlarmNameFor } from "../observability";

/**
 * 18 retries, 20 seconds apart at first and 5 minutes at the end: about 48 minutes. SNS refuses a
 * policy past 3,600 seconds, and the app refuses a message older than an hour (`MAX_AGE_MS`).
 */
const RETRY_FOR_MOST_OF_AN_HOUR: sns.DeliveryPolicy = {
  healthyRetryPolicy: {
    numRetries: 18,
    minDelayTarget: cdk.Duration.seconds(20),
    maxDelayTarget: cdk.Duration.seconds(300),
    backoffFunction: sns.BackoffFunction.LINEAR,
  },
};

/**
 * Raise this by one when SNS has lost a subscription CloudFormation still lists ("Subscription does
 * not exist" on deploy). SNS deletes a subscription nobody confirmed after 48 hours, and a changed
 * endpoint is the only edit that makes CloudFormation create another.
 */
const SUBSCRIPTION_ROUND = 2;

/** Feeds a topic to one of the app's webhooks, and keeps what the app never took. */
export function subscribeWebhook(
  scope: Construct,
  topic: sns.Topic,
  { url, undelivered }: { url: string; undelivered: UndeliveredQueue },
): sqs.Queue {
  const queue = new sqs.Queue(scope, undelivered.constructId, {
    queueName: undelivered.queueName,
    encryption: sqs.QueueEncryption.SQS_MANAGED,
    enforceSSL: true,
    retentionPeriod: cdk.Duration.days(14),
  });
  const subscription = new subscriptions.UrlSubscription(`${url}?round=${SUBSCRIPTION_ROUND}`, {
    deliveryPolicy: RETRY_FOR_MOST_OF_AN_HOUR,
    deadLetterQueue: queue,
  });
  topic.addSubscription({
    // Named without the round, so a new round replaces the resource instead of removing one.
    bind: (boundTopic) => ({ ...subscription.bind(boundTopic), subscriberId: url }),
  });
  return queue;
}

export function alarmOnUndelivered(
  scope: Construct,
  queue: sqs.Queue,
  { undelivered, action }: { undelivered: UndeliveredQueue; action: cloudwatchActions.SnsAction },
): void {
  new cloudwatch.Alarm(scope, `${undelivered.constructId}Alarm`, {
    alarmName: undeliveredAlarmNameFor(undelivered),
    alarmDescription: `${undelivered.title}. ${undelivered.response}`,
    metric: queue.metricApproximateNumberOfMessagesVisible({
      statistic: "Maximum",
      period: cdk.Duration.minutes(5),
    }),
    threshold: 1,
    evaluationPeriods: 1,
    comparisonOperator: cloudwatch.ComparisonOperator.GREATER_THAN_OR_EQUAL_TO_THRESHOLD,
    treatMissingData: cloudwatch.TreatMissingData.NOT_BREACHING,
  }).addAlarmAction(action);
}
