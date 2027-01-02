# 20270102-live-channel-appsync — Tell open manifests at once through AppSync Events, with the five-second check behind it

- **Status:** Accepted 2027-01-02 (Aaron Buxbaum: the best solution first, with a simple one as its backup)
- **Date:** 2027-01-02

## Context

[20270102-manifest-revision-polling](20270102-manifest-revision-polling.md) shows another device's
change within about five seconds. Two people counting heads at one boat should see it at once. The
hosting move ([#4219](https://github.com/AaronBuxbaum/diveday/issues/4219)) leaves no server that
stays up to hold connections, and Lambda Web Functions refuse WebSockets.

## Decision

- **`publishManifestEvent` sends the new revision to an AppSync Events channel**,
  `/manifest/<shop>/<departure>`, after the counter is written. The event carries the number and
  nothing else. A failed send is logged as `manifest_events.live_unsent` and never fails the write.
- **An open manifest gets a pass from `GET /api/trips/[id]/manifest-live`**: two requests the server
  signed with its own role, one to connect and one to hear that single channel. AWS stops accepting
  them after five minutes, the secret is not in them, and the channel names the caller's own shop.
- **The browser connects to its own origin**, `/event/realtime`, which CloudFront forwards. The
  content security policy gains no host.
- **The five-second check keeps its pace whether or not the channel is up**, so a silent connection or
  a failed send leaves a screen no later than the check alone would. If it finds a change the channel
  did not deliver, the screen drops that connection and opens another.
- **`LIVE_EVENTS_HOST` turns it on.** Unset, as on Vercel, screens use the check alone.

`@aws-sdk/credential-provider-node`, already installed under the other AWS clients, becomes a direct
dependency: it reads and renews the role's credentials.

## Alternatives considered

- **API Gateway WebSockets** — needs our own table of who is connected and a send per connection.
- **Event streams on Lambda Web Functions** — every stream ends within 15 minutes, and instances still
  need something between them to pass a change along.
- **AWS IoT Core** — similar price, with an MQTT client to ship to every phone.
- **A Lambda authorizer with our own token** — a second function to run where a signature already
  says which channel.

## Consequences

A change reaches other screens as fast as the network carries it, and within about five seconds when
the channel misses it, as long as the phone has signal.

AppSync charges $1 per million messages and $0.08 per million connection minutes. Ten screens for
eight hours a day, hearing 100 changes each, come to under $1 a month, on top of the check.

A person who loses their role keeps hearing that a number moved until they close the page. Every
read behind it still checks their role.

**Revisit** if `manifest_events.live_unsent` is common, or crews see changes late. Leaving costs one
variable: the check carries on by itself.
