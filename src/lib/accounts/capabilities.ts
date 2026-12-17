import { SETUP_LINK_TTL_MS } from "@/lib/shop-setup/setup-links";
import { DAY_MS, MINUTE_MS } from "@/lib/time/clock";
import {
  DEMO_SIGN_IN_TTL_MS,
  EMAIL_VERIFICATION_TTL_MS,
  INVITE_TTL_MS,
  MAGIC_SIGN_IN_TTL_MS,
  PASSWORD_RESET_TTL_MS,
} from "./account-tokens";

/** A diver's emailed sign-in link lasts as long as the staff one (ADR 20261125-diver-sign-in). */
export const DIVER_SIGN_IN_TTL_MS = 15 * MINUTE_MS;

/** The most a group list's link can live: a list is made for a trip up to a year out. */
const GROUP_LINK_CEILING_MS = 400 * DAY_MS;

/** A signed-in diver stays signed in for half a year on that device. */
export const DIVER_SESSION_TTL_MS = 180 * DAY_MS;

/**
 * One table of bearer capabilities, one policy row per purpose: the URL is the
 * credential, so the token is 256 random bits and only its digest is stored
 * (`src/lib/accounts/bearer-tokens.ts`). `src/db/accounts/capabilities.ts` reads
 * only this record to pick a row's subject column. Booking links stay on
 * `booking_capabilities` (ADR 20261104-derived-booking-link-tokens; shop_id
 * nullable: ADR 20261105-capabilities-shop-id-nullable). This is the source of
 * the `capability_purpose` pg enum.
 */
export const CAPABILITY_PURPOSES = [
  "interest_unsubscribe",
  "courtesy_email_unsubscribe",
  "weekly_digest_unsubscribe",
  "shore_alert_stop",
  "bookkeeper_stop",
  "shore_alert_confirm",
  "email_verification",
  "password_reset",
  "magic_sign_in",
  "demo_sign_in",
  "invite",
  "shop_setup",
  "calendar_assignments",
  "calendar_shop_trips",
  "waiver_link",
  "release_link",
  "diver_sign_in",
  "diver_session",
  "dock_board",
  "group_leader",
  "group_join",
  "group_diver",
  "group_boat",
] as const;

export type CapabilityPurpose = (typeof CAPABILITY_PURPOSES)[number];

/**
 * The one thing a capability opens, as a typed column on the row. `shop_address`
 * is named by `sent_to`, the address mailed: a link must never act on a later,
 * different address. The `capabilities_subject_by_purpose` check holds every
 * row to its purpose's subject.
 */
export type CapabilitySubject =
  | "interest"
  | "person"
  | "shop_address"
  | "user_account"
  | "setup_request"
  | "waiver_record"
  | "group_list"
  | "group_list_diver";

/**
 * What a diver merge does with a `person` purpose's rows: `follows` moves them
 * (only for links that grant nothing), `refuse` stops the merge (authority never
 * follows a merge), `ends` leaves them opening nothing (ADR 20261125-diver-sign-in).
 */
type SubjectFields =
  | { subject: "person"; merge: "follows" | "refuse" | "ends" }
  | { subject: Exclude<CapabilitySubject, "person">; merge?: never };

/**
 * `supersedes`: minting revokes every live link of the purpose `per` shop or
 * subject, so only the newest works; the mint locks that row first.
 */
type ReissueFields = { reissue: "adds" } | { reissue: "supersedes"; per: "shop" | "subject" };

type CapabilityPolicyFields = SubjectFields & {
  /** `platform`: DiveDay's own link, no shop; `capabilities_scope_by_purpose` holds `shop_id` null exactly for these. */
  scope: "shop" | "platform";
  /**
   * `first_device`: the first device to claim it keeps a cookie secret whose
   * digest is stored; every other device is refused, so a QR shown at a counter
   * stays with the phone that scanned it first.
   */
  claim?: "first_device";
  /**
   * `never`: an unsubscribe link must work as long as its email can be opened.
   * `expires`: the mint sets `expires_at` from `ttlMs` (never the caller's), checked at use.
   */
  lifetime: "never" | "expires";
  /**
   * `idempotent`: the same write on every use, never marked used, so an old link
   * reads "already done". `once`: spent at use, so it cannot act a second time.
   * `reusable`: a standing credential, never spent; refused once revoked.
   */
  use: "idempotent" | "once" | "reusable";
};

/**
 * An `idempotent` purpose acts through `verifyCapability`, which answers for a
 * revoked or expired row too, so it must never expire nor be superseded; the
 * type refuses the other combinations.
 */
export type CapabilityPolicy =
  | (CapabilityPolicyFields & ReissueFields & { use: "once"; lifetime: "never" })
  | (CapabilityPolicyFields & ReissueFields & { use: "once"; lifetime: "expires"; ttlMs: number })
  | (CapabilityPolicyFields & { use: "idempotent"; lifetime: "never"; reissue: "adds" })
  | (CapabilityPolicyFields & ReissueFields & { use: "reusable"; lifetime: "never" })
  | (CapabilityPolicyFields &
      ReissueFields & { use: "reusable"; lifetime: "expires"; ttlMs: number });

export const CAPABILITY_POLICY = {
  // Closes the anytime interest as `unsubscribed`.
  interest_unsubscribe: {
    subject: "interest",
    scope: "shop",
    lifetime: "never",
    reissue: "adds",
    use: "idempotent",
  },
  courtesy_email_unsubscribe: {
    subject: "person",
    merge: "follows",
    scope: "shop",
    lifetime: "never",
    reissue: "adds",
    use: "idempotent",
  },
  weekly_digest_unsubscribe: {
    subject: "person",
    merge: "follows",
    scope: "shop",
    lifetime: "never",
    reissue: "adds",
    use: "idempotent",
  },
  // H-20261014-stale-roll-call-recipients: clears the shore contact only while the shop still names that address.
  shore_alert_stop: {
    subject: "shop_address",
    scope: "shop",
    lifetime: "never",
    reissue: "adds",
    use: "once",
  },
  // ADR 20261016-bookkeeper-month-end-email; a new or cleared address withdraws the unspent ones.
  bookkeeper_stop: {
    subject: "shop_address",
    scope: "shop",
    lifetime: "never",
    reissue: "adds",
    use: "once",
  },
  // A week, not three days: the reader is outside the shop (H-20261014-stale-roll-call-recipients).
  shore_alert_confirm: {
    subject: "shop_address",
    scope: "shop",
    lifetime: "expires",
    ttlMs: 7 * DAY_MS,
    reissue: "adds",
    use: "once",
  },
  // Account tokens (ADRs 20260725-account-lifecycle-emails, 20260726-staff-invite-accounts):
  // spending one re-checks the account is not disabled (`consumeAccountToken`).
  email_verification: {
    subject: "user_account",
    scope: "platform",
    lifetime: "expires",
    ttlMs: EMAIL_VERIFICATION_TTL_MS,
    reissue: "supersedes",
    per: "subject",
    use: "once",
  },
  demo_sign_in: {
    subject: "user_account",
    scope: "platform",
    lifetime: "expires",
    ttlMs: DEMO_SIGN_IN_TTL_MS,
    reissue: "supersedes",
    per: "subject",
    use: "once",
  },
  magic_sign_in: {
    subject: "user_account",
    scope: "platform",
    lifetime: "expires",
    ttlMs: MAGIC_SIGN_IN_TTL_MS,
    reissue: "supersedes",
    per: "subject",
    use: "once",
  },
  // Sets a new password: a credential over account takeover, so an hour.
  password_reset: {
    subject: "user_account",
    scope: "platform",
    lifetime: "expires",
    ttlMs: PASSWORD_RESET_TTL_MS,
    reissue: "supersedes",
    per: "subject",
    use: "once",
  },
  // Accepts a staff invite: creates a staff sign-in, so a week and no longer.
  invite: {
    subject: "user_account",
    scope: "platform",
    lifetime: "expires",
    ttlMs: INVITE_TTL_MS,
    reissue: "supersedes",
    per: "subject",
    use: "once",
  },
  // ADR 20261009-single-use-setup-links: spent in the transaction that creates the shop.
  shop_setup: {
    subject: "setup_request",
    scope: "platform",
    lifetime: "expires",
    ttlMs: SETUP_LINK_TTL_MS,
    reissue: "adds",
    use: "once",
  },
  // ADR 20260730-calendar-feed-subscriptions: polled for ever; roles re-derived every
  // fetch. A staff credential, so a merge refuses it.
  calendar_assignments: {
    subject: "person",
    merge: "refuse",
    scope: "shop",
    lifetime: "never",
    reissue: "supersedes",
    per: "subject",
    use: "reusable",
  },
  calendar_shop_trips: {
    subject: "person",
    merge: "refuse",
    scope: "shop",
    lifetime: "never",
    reissue: "supersedes",
    per: "subject",
    use: "reusable",
  },
  // ADR 20261105-waiver-folds-into-the-thread: names the release, not the person, so it
  // carries no readiness authority and opens nothing once the seat or terms change.
  // Only the claiming phone is shown the medical answers saved through it.
  waiver_link: {
    subject: "waiver_record",
    scope: "shop",
    lifetime: "expires",
    ttlMs: 14 * DAY_MS,
    reissue: "adds",
    use: "once",
    claim: "first_device",
  },
  // Signed, it covers every seat the diver holds, so it goes only to the contact on
  // file and its token never comes back to staff.
  release_link: {
    subject: "waiver_record",
    scope: "shop",
    lifetime: "expires",
    ttlMs: 7 * DAY_MS,
    reissue: "adds",
    use: "once",
  },
  // ADR 20261125-diver-sign-in.
  diver_sign_in: {
    subject: "person",
    merge: "ends",
    scope: "shop",
    lifetime: "expires",
    ttlMs: DIVER_SIGN_IN_TTL_MS,
    reissue: "adds",
    use: "once",
  },
  // HttpOnly cookie scoped to `/s/<slug>`; reads only that person's rows, never `/shop/**`.
  diver_session: {
    subject: "person",
    merge: "ends",
    scope: "shop",
    lifetime: "expires",
    ttlMs: DIVER_SESSION_TTL_MS,
    reissue: "adds",
    use: "reusable",
  },
  // Glossary "Dock Board": a staff credential a merge refuses; never expires, so a lobby screen never blanks.
  dock_board: {
    subject: "person",
    merge: "refuse",
    scope: "shop",
    lifetime: "never",
    reissue: "supersedes",
    per: "shop",
    use: "reusable",
  },
  // Glossary "Group list": names the list, not a shop; the caller sets the deadline, the year is a ceiling.
  group_leader: {
    subject: "group_list",
    scope: "platform",
    lifetime: "expires",
    ttlMs: GROUP_LINK_CEILING_MS,
    reissue: "adds",
    use: "reusable",
  },
  // The one link the leader shares with every diver: it adds a diver and opens
  // nobody's answers.
  group_join: {
    subject: "group_list",
    scope: "platform",
    lifetime: "expires",
    ttlMs: GROUP_LINK_CEILING_MS,
    reissue: "adds",
    use: "reusable",
  },
  // One diver's own answers, emailed to that diver's address.
  group_diver: {
    subject: "group_list_diver",
    scope: "platform",
    lifetime: "expires",
    ttlMs: GROUP_LINK_CEILING_MS,
    reissue: "adds",
    use: "reusable",
  },
  // The finished list, emailed to the boat: read-only, no sign-in.
  group_boat: {
    subject: "group_list",
    scope: "platform",
    lifetime: "expires",
    ttlMs: GROUP_LINK_CEILING_MS,
    reissue: "adds",
    use: "reusable",
  },
} as const satisfies Record<CapabilityPurpose, CapabilityPolicy>;

/** The subject a purpose's rows name. */
export function capabilitySubject(purpose: CapabilityPurpose): CapabilitySubject {
  return CAPABILITY_POLICY[purpose].subject;
}

/** The purposes whose rows name `subject`. */
export function purposesNaming(subject: CapabilitySubject): CapabilityPurpose[] {
  return CAPABILITY_PURPOSES.filter((purpose) => CAPABILITY_POLICY[purpose].subject === subject);
}

/** The purposes whose rows name no shop (`scope: "platform"`). */
export function platformPurposes(): CapabilityPurpose[] {
  return CAPABILITY_PURPOSES.filter((purpose) => CAPABILITY_POLICY[purpose].scope === "platform");
}

/** The `person` purposes a diver merge treats as `merge` says. */
export function personPurposesThatMerge(merge: "follows" | "refuse" | "ends"): CapabilityPurpose[] {
  return CAPABILITY_PURPOSES.filter((purpose) => {
    const policy: CapabilityPolicy = CAPABILITY_POLICY[purpose];
    return policy.subject === "person" && policy.merge === merge;
  });
}

/** The purposes whose rows carry `expires_at`. */
export function expiringPurposes(): CapabilityPurpose[] {
  return CAPABILITY_PURPOSES.filter((purpose) => CAPABILITY_POLICY[purpose].lifetime === "expires");
}

/** The purposes opened on every use and never spent (`use: "reusable"`). */
export function reusablePurposes(): CapabilityPurpose[] {
  return purposesWhere((policy) => policy.use === "reusable");
}

/** The `person` purposes of which a person holds at most one live link (`per: "subject"`). */
export function onePerPersonPurposes(): CapabilityPurpose[] {
  return purposesWhere(
    (policy) =>
      policy.subject === "person" && policy.reissue === "supersedes" && policy.per === "subject",
  );
}

function purposesWhere(test: (policy: CapabilityPolicy) => boolean): CapabilityPurpose[] {
  return CAPABILITY_PURPOSES.filter((purpose) => test(CAPABILITY_POLICY[purpose]));
}

/** The purposes the first device to open them claims (`claim: "first_device"`). */
export function claimablePurposes(): CapabilityPurpose[] {
  return purposesWhere((policy) => policy.claim === "first_device");
}

/** The purposes a use spends. */
export function spentPurposes(): CapabilityPurpose[] {
  return CAPABILITY_PURPOSES.filter((purpose) => CAPABILITY_POLICY[purpose].use === "once");
}

/** When a link minted at `now` stops working, or null if never. */
export function capabilityExpiry(purpose: CapabilityPurpose, now: Date): Date | null {
  const policy: CapabilityPolicy = CAPABILITY_POLICY[purpose];
  return policy.lifetime === "expires" ? new Date(now.getTime() + policy.ttlMs) : null;
}
