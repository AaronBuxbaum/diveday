import { sql } from "drizzle-orm";
import {
  boolean,
  check,
  pgEnum,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";
import { appNowTimestamp } from "./columns";
import { peopleWithRemoved } from "./core";
import { emailCheck } from "./email-check";

/** `invited` cannot sign in, like `disabled`, until `/invite/[token]` (ADR 20260726-staff-invite-accounts). */
export const accountStatus = pgEnum("account_status", ["invited", "active", "disabled"]);
export type AccountStatus = (typeof accountStatus.enumValues)[number];

/**
 * A login method attached to a person, not an identity; roles stay on `person_roles` (ADR 20260824-migrate-staff-auth-to-better-auth).
 */
export const userAccounts = pgTable(
  "user_accounts",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    personId: uuid("person_id")
      .notNull()
      .references(() => peopleWithRemoved.id),
    email: text("email").notNull(),
    /**
     * Ours, not better-auth's, and nullable because its adapter refuses a
     * required column it never writes. Every writer sets one, and
     * `verifyCredentials` falls back to a decoy hash, so a null never matches.
     */
    hashedPassword: text("hashed_password"),
    status: accountStatus("status").notNull().default("active"),
    /** Set by `/verify/[token]`; not a sign-in gate (ADR 20260725-account-lifecycle-emails). */
    emailVerifiedAt: timestamp("email_verified_at", { withTimezone: true }),
    emailVerified: boolean("email_verified").notNull().default(false),
    /**
     * better-auth fields; `name` stays empty rather than drift from `people.full_name`.
     */
    name: text("name").notNull().default(""),
    image: text("image"),
    /** Per account, not per device, so the shared tablet and a phone agree. */
    orientationDismissedAt: timestamp("orientation_dismissed_at", { withTimezone: true }),
    /**
     * The Monday email answer; null is the role's default (`weeklyDigestWanted`), kept distinct from a
     * choice.
     */
    weeklyDigest: boolean("weekly_digest"),
    /**
     * The after-hours ping answer; null is the role's default (`afterHoursPingWanted`).
     */
    afterHoursPing: boolean("after_hours_ping"),
    /**
     * The "How it went" answer; null is the role's default (`howItWentEmailWanted`).
     */
    howItWentEmail: boolean("how_it_went_email"),
    /** Null means on (`seatSoldEmailWanted`). */
    seatSoldEmail: boolean("seat_sold_email"),
    /**
     * The batching clock: moved forward only past `AFTER_HOURS_PING_INTERVAL_MS`, so a quiet night
     * sends at most one per interval.
     */
    afterHoursPingedAt: timestamp("after_hours_pinged_at", { withTimezone: true }),
    createdAt: appNowTimestamp("created_at").notNull(),
    /**
     * Required by better-auth's `user` model; nothing reads it.
     */
    updatedAt: appNowTimestamp("updated_at").notNull(),
  },
  (table) => [
    check(
      "user_accounts_email_verified_with_instant",
      sql`${table.emailVerified} = (${table.emailVerifiedAt} is not null)`,
    ),
    emailCheck("user_accounts_email_canonical", table.email),
    uniqueIndex("user_accounts_email_unique").on(table.email),
    uniqueIndex("user_accounts_person_unique").on(table.personId),
  ],
);
