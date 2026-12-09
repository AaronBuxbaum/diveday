# WhatsApp Cloud API runbook

How a dive shop connects its own WhatsApp Business number to DiveDay, what DiveDay needs from Meta
before any of it works, and what to check when messages stop arriving. The decision and its
trade-offs are in ADR
[20260802-whatsapp-embedded-signup](../architecture/decisions/20260802-whatsapp-embedded-signup.md).

## What this channel is

The **courtesy message** that rides alongside a trip reminder or a post-trip recap, and the *only*
channel for a diver who gave a phone number but no email. Email carries the full detail and the
links; this is the short nudge.

With a shop's WhatsApp connected, it comes from the shop's own verified business number. Without it,
the same message goes out as SMS through AWS SNS. Never both — see
`src/lib/messages/notifications/courtesy.ts`.

## Current status: not yet switchable on

Connecting runs through **Meta Embedded Signup**, which requires Meta to approve DiveDay's own app
first. Until that clears, the settings page says "coming soon" and no shop can connect. This is the
expected state, not a misconfiguration.

## Platform setup (DiveDay, once)

### 1. Meta app and approval

Create a Meta app with the WhatsApp product, then complete:

- **Business verification** for the DiveDay business portfolio.
- **App review** for `whatsapp_business_management` and `whatsapp_business_messaging`.
- A **Tech Provider** Embedded Signup configuration, which is what produces the configuration id.

This is the long pole and is entirely external work.

### 2. Environment

| Variable | What |
| --- | --- |
| `META_APP_ID` | DiveDay's Meta app id. Also used by the browser to launch the popup. |
| `META_APP_SECRET` | Signs the token exchange **and** verifies every inbound webhook. |
| `META_WHATSAPP_SIGNUP_CONFIG_ID` | The Embedded Signup configuration id from the dashboard. |
| `META_WHATSAPP_WEBHOOK_VERIFY_TOKEN` | Any string; also entered in Meta's webhook config. Guards only the one-time subscription handshake. |
| `SECRET_ENCRYPTION_KEY` | 32 base64 bytes (`openssl rand -base64 32`). Seals each shop's access token at rest. |

With `META_*` unset the page shows "coming soon". With `SECRET_ENCRYPTION_KEY` unset there is
nowhere safe to put a token, so connecting is refused for that reason too.

### 3. Webhook

Point the app's WhatsApp webhook at `https://<app-host>/api/webhooks/whatsapp`, subscribe to the
`messages` field, and use the same verify token as above. Meta calls `GET` once with a challenge to
confirm the endpoint, then `POST`s delivery statuses.

Every shop's WhatsApp Business Account is subscribed to *DiveDay's* app during signup, which is what
lets this one endpoint verify every shop's events with one secret.

## What a shop does

Settings → WhatsApp (owner or manager only), press **Connect WhatsApp**, and complete Meta's own
popup: sign in with the Facebook account that manages the shop, pick or add the phone number divers
should hear from, accept Meta's terms.

Nothing is pasted and nothing is created in Meta's tools by hand. After the popup closes DiveDay
registers the number, subscribes to its delivery events, and **submits the message template for
approval on the shop's behalf**, in every language DiveDay writes (English and Spanish), so each
diver reads it in their own. The body ends on a fixed line, because Meta refuses a body that ends
on a variable:

> Hi! An update from {{1}}: {{2}} Reply here with any questions.

The wording is unverified until the first real submission (#2958). A refusal of the shop's own
language fails Connect at `_template`; a refusal of another language only logs
`notification.whatsapp_template_language_failed`, and those divers get the shop's language.

Then send a test message. Saving a connection proves nothing about whether the token has the right
scope or the template cleared review — the page shows *Not tested yet* until a real message lands.

## When messages stop arriving

Failures degrade to SMS rather than dropping, so the first symptom is usually "divers stopped seeing
our WhatsApp messages", not an error. Check the logs for `notification.whatsapp_send_failed` and
`notification.whatsapp_fell_back_to_sms`, both of which carry Meta's error code. Delivery outcomes
also land on the notification row itself via the webhook, so the staff notification view is the other
place to look.

| Meta code | Means | Fix |
| --- | --- | --- |
| `190` | Access token expired or revoked | The shop reconnects; the business token from Embedded Signup normally does not expire, so this usually means access was revoked in Business Manager. |
| `131026` | Recipient is not on WhatsApp | Nothing to fix — that diver gets SMS. Normal and expected. |
| `132001` | Template name/language not found | Template review failed or the template was deleted. A send in a diver's language Meta does not have is retried once in the shop's; reconnecting re-submits both. |
| `132000` | Parameter count mismatch | The template no longer has exactly two body variables. |
| `130429` / `131048` | Rate or quality throttling | Meta is limiting the number; check its quality rating in WhatsApp Manager. |
| `133016` | Number locked or restricted | Business verification or a quality problem; resolve in Business Manager. |

Signup failures name the step that failed (`signup_failed_exchange`, `_register`, `_subscribe`,
`_template`) and log as `notification.whatsapp_signup_failed`:

- **exchange** — the one-time code was already used or expired, or the token it returned cannot read
  the WABA the form posted, or that WABA does not list the posted number (all reported identically,
  so the refusal never says whether another shop holds a number the caller cannot see). Press
  Connect again.

**One WABA, several shops** (H-20260916-may-dive-chain-share, issue #1767). A chain may connect each of its shops to its own
number under one WhatsApp Business account; inbound events route on the number
(`value.metadata.phone_number_id`) and on nothing else: an event that names no number is dropped and
logged (`whatsapp_webhook.unknown_tenant` / `inbound_unknown_tenant` with `hasNumber: false`). A
number is one shop's: a second shop connecting a number another shop holds is refused as
`phone_number_already_connected`. An event naming a WABA its number's row does not record (a
different one, or none on a row connected before WABAs were stored) is dropped and logged as
`whatsapp_account.number_waba_mismatch`; the shop reconnects to refresh the row.

**Before deploying the route-on-number migration** (`20261012023655_whatsapp-route-on-phone-number`):
it refuses to run, naming each `phone_number_id` and its shop ids (newest connection first), when
two shops hold one number. Nothing is chosen for you. Find them first:

```sql
SELECT phone_number_id, shop_id, waba_id, template_name, connected_at FROM shop_whatsapp_accounts WHERE phone_number_id IN (SELECT phone_number_id FROM shop_whatsapp_accounts GROUP BY phone_number_id HAVING count(*) > 1) ORDER BY phone_number_id, connected_at DESC;
```

Ask the shops which one sends from that number at Meta, then have every other shop disconnect
WhatsApp from its settings (a parked row, `template_name = ''`, has no Disconnect button; delete
that row by `shop_id` once its owner confirms they are not mid-Connect). Re-run the deploy.
- **register** — only ever attempted for a number DiveDay has not finished registering. The number
  is probably still active in the consumer WhatsApp or WhatsApp Business *app* and has to be removed
  there first. A `133005` here means the number is bound to a **different two-step PIN** than the one
  DiveDay sent — someone set one outside DiveDay — and it is reported rather than retried, because
  repeated wrong guesses walk the number toward a Meta-side lockout (`133008`).
- **subscribe** / **template**, or a **register** that timed out — the number may now be bound to
  the PIN DiveDay sent, so the row is stored *parked*: the sealed PIN, an empty `template_name`, no
  sender, and the settings page shows the shop as not connected. Pressing Connect again is safe: it
  re-registers with the stored PIN rather than a new one, a finished row skips registration
  entirely, and an existing template is treated as success rather than an error.

## Rotating `SECRET_ENCRYPTION_KEY`

Follow the two-key procedure in the
[infrastructure runbook](infrastructure-runbook.md#rotating-the-secret-sealing-key). A shop's access
token and PIN are sealed under the old key until the shop reconnects, and open under
`SECRET_ENCRYPTION_KEY_PREVIOUS` until then. Removing that key before every connected shop has
reconnected degrades those shops to SMS.

## Deliberately not built

Inbound messages are built: see [ADR 20260907-two-way-inbox](../architecture/decisions/20260907-two-way-inbox.md).

**Read receipts.** DiveDay does not record opens on any channel, so `read` statuses are dropped.

**SMS delivery statuses** are now built, but as their own pipeline rather than a sibling route — see
[sms-delivery-receipts-runbook.md](sms-delivery-receipts-runbook.md).

## Delivered-message accounting

The verified webhook now records observed deliveries, including courtesy sends without a tracked
notification row. `readWhatsAppDeliveredUsage(db, { shopId, start, end })` from
`@/features/messages/whatsapp-webhook` returns account/category/pricing-type counts for an inclusive start
and exclusive end. The shop export carries `whatsapp_delivered_usage.csv` for reconciliation.

These are webhook observations since deployment, not complete historical account usage or an
invoice. Missing pricing stays unknown. The responsible WABA and sending number do not prove who
pays its bill. Market, rate version, currency and monetary cost remain unknown until reconciled
against verified account evidence. No conversation allowance or automatic channel switching is
inferred. Raw provider message ids, recipient numbers, message bodies and read receipts are not
retained in the ledger; its fingerprint and classification expire after 400 days, like delivery
trails. See [the decision](../architecture/decisions/20261110-whatsapp-delivered-usage.md).
