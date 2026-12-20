# Security

- **Pending sign-in challenge** — password, email or passkey proof awaiting a second factor, granting no staff
  session. A random cookie handle resolves to a digest-only account/shop record, valid for five
  minutes and five submitted codes. TOTP or recovery-code consumption, challenge consumption and
  Better Auth session creation commit together. Back, restart and credential/security invalidation
  revoke it; expired rows are cleanup machinery, never exported (ADR
  [20261026-pending-sign-in-challenge](../../architecture/decisions/20261026-pending-sign-in-challenge.md)).

- **Step-up** — a fresh second-factor check for one sensitive act, bound to one Better Auth
  session and expiring on its own (`account_step_ups`, ADR
  [20260826-account-security-step-up](../../architecture/decisions/20260826-account-security-step-up.md)).
  Operational purposes: `money`, `export`, `backup`, with twelve-hour grants. The separate
  `security` purpose lasts five minutes and authorizes factor changes only, proved by an existing
  factor or the current password. A grant from another browser, or from a session
  since revoked, never satisfies it. Being signed in is not being stepped up; **and step-up is
  only demanded of an account that has enabled two-factor or registered a passkey**, so it is a control a staff member
  opts into rather than a floor under every account.
- **Diver sign-in** — a diver signs in to one shop's public pages with a link emailed to the
  address on their person row in that shop: one tap, no password. It leaves a **diver session**, a
  `diver_session` capability held in the `diveday_diver` cookie scoped to `/s/<slug>`, which reads
  only that person's own rows in that shop (My profile, the booking form's prefill, their trip
  credit) and never opens `/shop/**`. Not a staff account and not a booking link; it lasts 180
  days, and sign out, a delete, a merge or an erasure ends it (ADR
  [20261125-diver-sign-in](../../architecture/decisions/20261125-diver-sign-in.md)).
- **Passkey** — a staff-only public-key credential, unlocked by the authenticator’s own face,
  fingerprint or device-PIN check. DiveDay stores only the public key and signature counter; the
  private key remains on the authenticator. A passkey starts the same sign-in flow as a password,
  retaining enabled two-factor authentication, or verifies a session- and purpose-bound step-up
  (ADR [20260907-in-your-hands](../../architecture/decisions/20260907-in-your-hands.md)).
- **Recovery code** — one of ten single-use strings issued at two-factor enrolment, shown once and
  stored only as a salted HMAC under the deployment's own sealing key. It is a second factor, not
  a password reset: presenting one satisfies the same check a TOTP code does.
- **Address confirmation token** — a purpose-bound bearer credential verifying control of an email
  address for user accounts, shop front-desk contacts, or shore alert contacts (ADR
  [20261019-single-address-token-table](../../architecture/decisions/20261019-single-address-token-table.md)).
  Stored as a SHA-256 hash at rest, expiring and single-use upon consumption. A token issued for one
  purpose cannot be resolved or redeemed under another.
- **Capability** — a bearer link whose URL is the credential, stored as a row of `capabilities`
  under one purpose (issue #2710). The purpose decides what the row opens (an interest, a
  person, a sign-in account, or one of the shop's own addresses named by the address the link was
  mailed to), whether it belongs to a shop or to DiveDay itself (`scope`; a platform row has no
  `shop_id`), how long it lives, whether a fresh one supersedes the live one (an account link never does; a
  finished password reset ends the account's other reset links) and whether a use spends it: one record per purpose in `src/lib/accounts/capabilities.ts`. A token minted for one purpose
  never verifies under another. The purposes are the email-unsubscribe and stop links
  (`interest_unsubscribe`, `courtesy_email_unsubscribe`, `weekly_digest_unsubscribe`,
  `shore_alert_stop`, `bookkeeper_stop`), the shore contact's `shore_alert_confirm`, and the
  account tokens `email_verification`, `password_reset` and `invite`, which name the account and
  no shop, the setup link `shop_setup`, which names a set-up request and no shop, and the staff
  calendar feeds `calendar_assignments` and `calendar_shop_trips`, reusable (opened on every
  poll, never spent) and never expiring, which refuse a diver merge rather than follow it (ADR
  [20261105-capabilities-shop-id-nullable](../../architecture/decisions/20261105-capabilities-shop-id-nullable.md)).
  Booking links stay on `booking_capabilities`, because they are derived from their row rather
  than stored as a digest.
- **Permission** — one thing a shop's staff may do (`refund`, `configureTrips`, …): a row of
  `PERMISSIONS` in `src/lib/accounts/authz.ts` naming the roles that hold it, any one of them
  enough. `can(roles, permission)` answers from roles in hand; `canPerson` re-reads the person's
  live roles, and a page's or action's `allow` names one. Not a **Capability**, which is a bearer
  link. The medical-alert reads take a scope as well as roles and stay named functions.
- **Booking link** — a bearer link to one booking under one purpose (`readiness`, `confirm`,
  `claim`, `handoff`, `course_forms`), a row of `booking_capabilities` whose URL is derived, not
  stored: `c<version>.<row id>.<HMAC tag>` (ADR
  [20261104-derived-booking-link-tokens](../../architecture/decisions/20261104-derived-booking-link-tokens.md)).
  A booking holds at most one live link per purpose and audience (mailed or shown in the browser),
  so asking again hands back the same URL. A handoff link is never reused, and the
  returning-diver receipt is one-use. A wrong tag is refused before any row is read.
