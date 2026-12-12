import { sql } from "drizzle-orm";
import {
  bigint,
  check,
  index,
  integer,
  jsonb,
  pgEnum,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";
import { appNowTimestamp, sameShopKey } from "./columns";
import { peopleWithRemoved, shops } from "./core";
import { userAccounts } from "./user-accounts";

/**
 * Sign-in machinery around `user_accounts`: tokens, sessions, step-ups,
 * security state, and the auth-provider tables.
 */

/** Pending password proof, never an authenticated session. Machinery, hard deleted. */
export const accountSignInChallenges = pgTable(
  "account_sign_in_challenges",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    shopId: uuid("shop_id")
      .notNull()
      .references(() => shops.id, { onDelete: "cascade" }),
    userAccountId: uuid("user_account_id")
      .notNull()
      .references(() => userAccounts.id, { onDelete: "cascade" }),
    tokenHash: text("token_hash").notNull().unique(),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    attemptsRemaining: integer("attempts_remaining").notNull().default(5),
    createdAt: appNowTimestamp("created_at").notNull(),
  },
  (table) => [
    check("account_sign_in_challenges_attempts", sql`${table.attemptsRemaining} between 0 and 5`),
    check("account_sign_in_challenges_expiry", sql`${table.expiresAt} > ${table.createdAt}`),
    index("account_sign_in_challenges_expiry_idx").on(table.expiresAt),
    index("account_sign_in_challenges_account_idx").on(table.userAccountId),
  ],
);

/**
 * A signed-in session — better-auth's `session` model, mapped here by name
 * for consistency with the other `account_*` tables rather than better-auth's default
 * `session`. Unlike the JWT next-auth used (ADR-0006), this row is the
 * session, and revoking sign-in means deleting or expiring this row rather
 * than waiting out a JWT's lifetime.
 *
 * **`token` holds the SHA-256 of what the cookie carries, never the token
 * itself**. better-auth's adapter is wrapped
 * (`withHashedSessionTokens`, src/lib/accounts/session-token-hash.ts) so it hashes the
 * token on every write and lookup and only ever sees the raw value; a copy of
 * this table hands its reader nothing a browser could present. The column
 * keeps better-auth's field name because better-auth addresses it by that
 * name.
 *
 * `personId`/`shopId`/`shopSlug`/`roles` are a snapshot taken once, at
 * sign-in, by the credentials plugin (src/db/accounts/auth.ts) — exactly what
 * next-auth's `jwt()` callback used to snapshot onto the token. A role change
 * takes effect on next sign-in, not instantly; ADR-0006 already accepted this
 * and this migration does not change it. `roles` only ever backs the edge
 * proxy's coarse UI redirect — every privileged mutation re-reads live roles
 * from `person_roles` via `loadActiveStaffRoles` (src/db/accounts/authz.ts), which
 * never trusts this snapshot.
 */
export const accountSessions = pgTable(
  "account_sessions",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    userAccountId: uuid("user_account_id")
      .notNull()
      .references(() => userAccounts.id),
    token: text("token").notNull().unique(),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    ipAddress: text("ip_address"),
    userAgent: text("user_agent"),
    personId: uuid("person_id")
      .notNull()
      .references(() => peopleWithRemoved.id),
    shopId: uuid("shop_id")
      .notNull()
      .references(() => shops.id),
    shopSlug: text("shop_slug").notNull(),
    roles: jsonb("roles").notNull().$type<string[]>(),
    /** `people.full_name` at sign-in — the "Hi, {name}" greeting and invite emails read this off the session rather than a fresh join. */
    name: text("name").notNull(),
    /** Last server-recorded staff input; passive session reads never extend this. */
    lastHumanActivityAt: appNowTimestamp("last_human_activity_at").notNull(),
    createdAt: appNowTimestamp("created_at").notNull(),
    updatedAt: appNowTimestamp("updated_at").notNull(),
  },
  (table) => [
    index("account_sessions_user_account_idx").on(table.userAccountId),
    // Merge and erasure scans find a person's sessions by person.
    index("account_sessions_person_idx").on(table.personId),
    // The retention prune deletes by `expires_at` (src/features/records/retention/store.ts).
    index("account_sessions_expires_idx").on(table.expiresAt),
    sameShopKey(table.shopId, table.personId, peopleWithRemoved),
    uniqueIndex("account_sessions_shop_id_id_unique").on(table.shopId, table.id),
  ],
);

/** Encrypted TOTP seed plus one-time recovery-code hashes for an account. */
export const accountSecurity = pgTable("account_security", {
  userAccountId: uuid("user_account_id")
    .primaryKey()
    .references(() => userAccounts.id, { onDelete: "cascade" }),
  totpSecretSealed: text("totp_secret_sealed"),
  totpEnabledAt: timestamp("totp_enabled_at", { withTimezone: true }),
  recoveryCodeHashes: jsonb("recovery_code_hashes").$type<string[]>().notNull().default([]),
  /**
   * `secretKeyFingerprint` of the key that sealed `totpSecretSealed` and of the
   * key that hashed `recoveryCodeHashes`. Recovery codes cannot be re-hashed
   * without their plaintext, so the two can differ after a rotation; these are
   * what tell an operator which accounts still need SECRET_ENCRYPTION_KEY_PREVIOUS
   * (docs/engineering/infrastructure-runbook.md). Null: issued before the column.
   */
  totpSecretKeyId: text("totp_secret_key_id"),
  recoveryCodesKeyId: text("recovery_codes_key_id"),
  lastTotpStep: bigint("last_totp_step", { mode: "number" }),
  createdAt: appNowTimestamp("created_at").notNull(),
  updatedAt: appNowTimestamp("updated_at").notNull(),
});

export const securityStepUpPurpose = pgEnum("security_step_up_purpose", [
  "money",
  "export",
  "backup",
  "security",
]);

/** Short-lived, session-bound grants produced by a second-factor challenge. */
export const accountStepUps = pgTable(
  "account_step_ups",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    userAccountId: uuid("user_account_id")
      .notNull()
      .references(() => userAccounts.id, { onDelete: "cascade" }),
    accountSessionId: uuid("account_session_id")
      .notNull()
      .references(() => accountSessions.id, { onDelete: "cascade" }),
    purpose: securityStepUpPurpose("purpose").notNull(),
    verifiedAt: timestamp("verified_at", { withTimezone: true }).notNull(),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    createdAt: appNowTimestamp("created_at").notNull(),
  },
  (table) => [
    index("account_step_ups_session_purpose_idx").on(
      table.accountSessionId,
      table.purpose,
      table.expiresAt,
    ),
    index("account_step_ups_account_expires_idx").on(table.userAccountId, table.expiresAt),
    check(
      "account_step_ups_expiry_after_verification",
      sql`${table.expiresAt} > ${table.verifiedAt}`,
    ),
  ],
);

/**
 * better-auth's `account` model — one row per login provider linked to a
 * user. Required adapter scaffolding, functionally unused here: sign-in goes
 * through a custom credentials plugin that verifies against
 * `user_accounts.hashed_password` directly (src/db/certifications/credentials.ts) and never
 * writes a provider row, and no OAuth provider is configured. Named away from
 * "account" since that word already means a shop's connected Stripe/WhatsApp
 * account elsewhere in this schema.
 */
export const authProviderAccounts = pgTable("auth_provider_accounts", {
  id: uuid("id").primaryKey().defaultRandom(),
  userAccountId: uuid("user_account_id")
    .notNull()
    .references(() => userAccounts.id),
  providerId: text("provider_id").notNull(),
  accountId: text("account_id").notNull(),
  /**
   * The seven columns better-auth's `account` model writes when an OAuth
   * provider or its own credentials flow is configured. Nothing here writes
   * them today and nothing reads them, but they are not optional: 1.7.3's
   * adapter compares this table against the model on the first request and
   * refuses to serve any request while a column it writes is missing.
   * `password` in particular is better-auth's own place for a
   * credentials hash and stays empty — ours lives on
   * `user_accounts.hashed_password`, which is the column
   * `verifyCredentials` reads.
   */
  accessToken: text("access_token"),
  refreshToken: text("refresh_token"),
  idToken: text("id_token"),
  accessTokenExpiresAt: timestamp("access_token_expires_at", { withTimezone: true }),
  refreshTokenExpiresAt: timestamp("refresh_token_expires_at", { withTimezone: true }),
  scope: text("scope"),
  password: text("password"),
  createdAt: appNowTimestamp("created_at").notNull(),
  updatedAt: appNowTimestamp("updated_at").notNull(),
});

/**
 * better-auth's `verification` model — required adapter scaffolding,
 * functionally unused here: email verification, password reset, and staff
 * invites all run through the existing, unrelated account-token capabilities (`src/db/accounts/account-tokens.ts`)
 * (src/db/accounts/account-tokens.ts), not better-auth's own flows.
 */
export const authVerifications = pgTable("auth_verifications", {
  id: uuid("id").primaryKey().defaultRandom(),
  identifier: text("identifier").notNull(),
  value: text("value").notNull(),
  expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
  createdAt: appNowTimestamp("created_at").notNull(),
  updatedAt: appNowTimestamp("updated_at").notNull(),
});

export type AccountSecurity = typeof accountSecurity.$inferSelect;

export type AccountStepUp = typeof accountStepUps.$inferSelect;

export type SecurityStepUpPurpose = (typeof securityStepUpPurpose.enumValues)[number];
