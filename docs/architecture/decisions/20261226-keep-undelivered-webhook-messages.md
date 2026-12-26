# 20261226-keep-undelivered-webhook-messages — A message the app never took waits in a queue

- **Status:** Accepted
- **Date:** 2026-12-26
- **Amends:** [20260803-webhook-subscriptions-in-cdk](20260803-webhook-subscriptions-in-cdk.md) (how the subscriptions retry; that the stack makes them stands)

## Context

Email bounces, divers' email replies and texts reach the app over three SNS subscriptions. The code took SNS to retry for more than an hour. As deployed it retried three times, 20 seconds apart, and then threw the message away. Only a 5xx or 429 answer is retried at all, and the app answered 400 when it could not fetch Amazon's signing certificate, so one failed fetch lost a message at once. A lost STOP keeps texting a diver who opted out, and nothing said so.

## Decision

`subscribeWebhook` (`infra/lib/stack/webhook-topic.ts`) is the one way the stacks feed a topic to the app. It sets 18 retries over about 48 minutes, inside SNS's limit of 3,600 seconds and the app's one-hour freshness window, and a dead-letter queue that keeps what is left for 14 days. One message in a queue raises an alarm. A certificate that cannot be fetched answers 503, so SNS tries again.

This adds Amazon SQS: three queues that are empty on a normal day.

## Alternatives considered

- **Retries without a queue.** An outage longer than an hour would still lose messages without a word.
- **Drain the queue back into the app.** It needs a second verified entrance and a longer freshness window, which is what stops a captured message being replayed. A person reading a queue that should be empty is enough until it is not.

## Consequences

- The queues hold divers' words and addresses for up to 14 days, encrypted, over TLS only.
- `infra/lib/webhook-topic.test.ts` fails a webhook subscription with no retry policy, queue or alarm.
