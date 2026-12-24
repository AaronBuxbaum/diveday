import { sql } from "drizzle-orm";
import {
  bigint,
  check,
  index,
  integer,
  pgEnum,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";
import { appNowTimestamp, sameShopKey } from "./columns";
import { peopleWithRemoved, shops } from "./core";
import { jsonOf, textList } from "./json";
import { userAccounts } from "./user-accounts";

/** Pending password proof, never a session; hard deleted. */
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
 * A signed-in session (better-auth's `session`). **`token` is the SHA-256 of the cookie's value**
 * (`withHashedSessionTokens`), so a table copy holds nothing a browser can present. The person,
 * shop and roles are a sign-in snapshot; `roles` backs only the proxy's coarse redirect, and every
 * privileged mutation re-reads live roles (`loadActiveStaffRoles`).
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
    personId: uuid("person_id").notNull(),
    shopId: uuid("shop_id")
      .notNull()
      .references(() => shops.id),
    shopSlug: text("shop_slug").notNull(),
    roles: jsonOf("roles", textList).notNull(),
    /** `people.full_name` at sign-in. */
    name: text("name").notNull(),
    /** Passive reads never extend it. */
    lastHumanActivityAt: appNowTimestamp("last_human_activity_at").notNull(),
    createdAt: appNowTimestamp("created_at").notNull(),
    updatedAt: appNowTimestamp("updated_at").notNull(),
  },
  (table) => [
    index("account_sessions_user_account_idx").on(table.userAccountId),
    index("account_sessions_person_idx").on(table.personId),
    // The retention prune deletes by `expires_at`.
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
  recoveryCodeHashes: jsonOf("recovery_code_hashes", textList).notNull().default([]),
  /**
   * The key fingerprints for the TOTP seal and the recovery hashes, which can differ after a
   * rotation (docs/engineering/infrastructure-runbook.md). Null: issued before the column.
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

/** Session-bound grants from a second-factor challenge. */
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
 * better-auth's `account` model: required scaffolding, unused, as sign-in verifies
 * `user_accounts.hashed_password` directly.
 */
export const authProviderAccounts = pgTable("auth_provider_accounts", {
  id: uuid("id").primaryKey().defaultRandom(),
  userAccountId: uuid("user_account_id")
    .notNull()
    .references(() => userAccounts.id),
  providerId: text("provider_id").notNull(),
  accountId: text("account_id").notNull(),
  /**
   * Columns better-auth writes for OAuth: unused, but its adapter refuses to serve while one is
   * missing. Our hash lives on `user_accounts.hashed_password`.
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
 * better-auth's `verification` model: required scaffolding, unused (`account-tokens.ts` runs those flows).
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
