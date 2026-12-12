import { boolean, pgEnum, pgTable, text, timestamp, uniqueIndex, uuid } from "drizzle-orm/pg-core";
import { appNowTimestamp } from "./columns";
import { peopleWithRemoved } from "./core";

/** `invited` cannot sign in, like `disabled`, until `/invite/[token]` (ADR 20260726-staff-invite-accounts). */
export const accountStatus = pgEnum("account_status", ["invited", "active", "disabled"]);

/**
 * A login method attached to a person — not an identity. Roles stay on
 * person_roles; staff-ness is derived, never stored here (ADR-0006).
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
    /** better-auth's boolean mirror of `emailVerifiedAt`, which our code reads. */
    emailVerified: boolean("email_verified").notNull().default(false),
    /**
     * better-auth fields with nowhere honest to live. `name` must be a string
     * for its cookie cache, so it stays empty rather than drift from
     * `people.full_name`; nothing reads either.
     */
    name: text("name").notNull().default(""),
    image: text("image"),
    /** Per account, not per device, so the shared tablet and a phone agree. */
    orientationDismissedAt: timestamp("orientation_dismissed_at", { withTimezone: true }),
    /**
     * This person's own answer to the Monday email (`src/lib/reports/weekly-digest.ts`).
     * Null until they give one, and null means their role's default: on for an
     * owner, off for everyone else (`weeklyDigestWanted`). Stored as the answer,
     * so a promoted owner gets the email and "never chose" stays its own state.
     */
    weeklyDigest: boolean("weekly_digest"),
    /**
     * This person's own answer to the after-hours desk ping
     * (`src/lib/messages/desk-hours.ts`). Null until they give one, and null means their
     * role's default: on for an owner or a manager, off for everyone else
     * (`afterHoursPingWanted`), stored as the answer for the reason
     * `weekly_digest` is.
     */
    afterHoursPing: boolean("after_hours_ping"),
    /**
     * This person's own answer to the "How it went" email after each
     * departure (`src/features/day/how-it-went/email.ts`). Null until they give
     * one, and null means their role's default: on for an owner, off for
     * everyone else (`howItWentEmailWanted`), stored as the answer for the
     * reason `weekly_digest` is.
     */
    howItWentEmail: boolean("how_it_went_email"),
    /** This owner's or manager's answer to the seat-sold email; null means on (`seatSoldEmailWanted`). */
    seatSoldEmail: boolean("seat_sold_email"),
    /**
     * When the last after-hours ping went to this person: the batching clock.
     * A ping is claimed by moving this forward only when it is older than
     * `AFTER_HOURS_PING_INTERVAL_MS`, so two messages landing together send
     * one email, and a quiet night sends at most one per interval.
     */
    afterHoursPingedAt: timestamp("after_hours_pinged_at", { withTimezone: true }),
    createdAt: appNowTimestamp("created_at").notNull(),
    /**
     * better-auth's core `user` model requires an `updatedAt`; nothing in
     * this app reads it (our own writers below don't set it, and we never
     * go through better-auth's own update-user endpoint), so it is exactly
     * as stale as `createdAt` unless a future better-auth-owned write path
     * starts touching it.
     */
    updatedAt: appNowTimestamp("updated_at").notNull(),
  },
  (table) => [
    uniqueIndex("user_accounts_email_unique").on(table.email),
    uniqueIndex("user_accounts_person_unique").on(table.personId),
  ],
);
