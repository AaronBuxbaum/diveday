import { sql } from "drizzle-orm";
import {
  boolean,
  check,
  foreignKey,
  index,
  pgEnum,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";
import {
  CAPABILITY_PURPOSES,
  type CapabilityPurpose,
  type CapabilitySubject,
  claimablePurposes,
  expiringPurposes,
  onePerPersonPurposes,
  platformPurposes,
  purposesNaming,
  reusablePurposes,
  spentPurposes,
} from "@/lib/accounts/capabilities";
import { appNowTimestamp, sameShopKey } from "./columns";
import { peopleWithRemoved, shops } from "./core";
import { setupRequests } from "./funnel";
import { groupListDivers, groupLists } from "./group-lists";
import { interests } from "./interests";
import { userAccounts } from "./user-accounts";
import { waiverRecords } from "./waivers";

/**
 * Read from `CAPABILITY_PURPOSES`, its only source.
 */
export const capabilityPurpose = pgEnum("capability_purpose", CAPABILITY_PURPOSES);

/** From `CAPABILITY_POLICY`, so a check cannot disagree with it. */
function sqlList(purposes: CapabilityPurpose[]) {
  return sql.raw(purposes.map((purpose) => `'${purpose}'`).join(", "));
}

const naming = (subject: CapabilitySubject) => sqlList(purposesNaming(subject));

/**
 * The column each subject sits in (`capabilities_subject_by_purpose`).
 */
const SUBJECT_COLUMNS = [
  ["interest", "interestId"],
  ["person", "personId"],
  ["shop_address", "sentTo"],
  ["user_account", "userAccountId"],
  ["setup_request", "setupRequestId"],
  ["waiver_record", "waiverRecordId"],
  ["group_list", "groupListId"],
  ["group_list_diver", "groupListDiverId"],
] as const satisfies readonly (readonly [CapabilitySubject, string])[];

/**
 * **Every bearer capability that has moved off its own table**: one hashed link, one purpose, one
 * subject. Policy lives in `CAPABILITY_POLICY`; every read goes through
 * `src/db/accounts/capabilities.ts`, whose verify includes the purpose. Each subject is a real FK.
 * `shop_id` is null exactly on a platform purpose (ADR 20261105-capabilities-shop-id-nullable). Only
 * the SHA-256 of the token is stored. A revoked row opens nothing but stays.
 */
export const capabilities = pgTable(
  "capabilities",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    purpose: capabilityPurpose("purpose").notNull(),
    /** Null exactly on a `platform` purpose (`capabilities_scope_by_purpose`). */
    shopId: uuid("shop_id").references(() => shops.id),
    personId: uuid("person_id").references(() => peopleWithRemoved.id),
    userAccountId: uuid("user_account_id").references(() => userAccounts.id),
    /** The link goes with its request. */
    setupRequestId: uuid("setup_request_id").references(() => setupRequests.id, {
      onDelete: "cascade",
    }),
    /**
     * Which shop a spent setup link created; cleared if that shop is deleted. Only on `shop_setup`.
     */
    spentByShopId: uuid("spent_by_shop_id").references(() => shops.id, { onDelete: "set null" }),
    /**
     * The one release a counter link opens.
     */
    waiverRecordId: uuid("waiver_record_id").references(() => waiverRecords.id, {
      onDelete: "cascade",
    }),
    // Bound to its own shop by the composite key below.
    interestId: uuid("interest_id"),
    /** They go with the list. */
    groupListId: uuid("group_list_id").references(() => groupLists.id, { onDelete: "cascade" }),
    /** It goes with the row. */
    groupListDiverId: uuid("group_list_diver_id").references(() => groupListDivers.id, {
      onDelete: "cascade",
    }),
    /** Lower-cased. */
    sentTo: text("sent_to"),
    tokenHash: text("token_hash").notNull().unique(),
    issuedAt: appNowTimestamp("issued_at").notNull(),
    usedAt: timestamp("used_at", { withTimezone: true }),
    /** `CAPABILITY_POLICY[purpose].lifetime`. */
    expiresAt: timestamp("expires_at", { withTimezone: true }),
    /** Superseded, or its contact changed; it opens nothing. */
    revokedAt: timestamp("revoked_at", { withTimezone: true }),
    /**
     * A reusable link's last use, coarse, so staff can tell a live feed from an unused URL.
     */
    lastAccessedAt: timestamp("last_accessed_at", { withTimezone: true }),
    /**
     * The digest of the cookie secret held by the first device to open a claimable link; others are
     * refused.
     */
    claimHash: text("claim_hash"),
    /**
     * Mirrors the policy's one-live rule for the partial unique index: an index predicate cannot cast
     * an enum, nor name a value added in the same transaction.
     */
    oneLive: boolean("one_live").notNull().default(false),
  },
  (table) => [
    index("capabilities_person_idx").on(table.personId),
    index("capabilities_interest_idx").on(table.interestId),
    index("capabilities_user_account_idx").on(table.userAccountId),
    index("capabilities_setup_request_idx").on(table.setupRequestId),
    index("capabilities_waiver_record_idx").on(table.waiverRecordId),
    index("capabilities_group_list_idx").on(table.groupListId),
    index("capabilities_group_list_diver_idx").on(table.groupListDiverId),
    // The backstop for the mint's revoke under the person-row lock.
    uniqueIndex("capabilities_live_person_purpose_idx")
      .on(table.personId, table.purpose)
      .where(sql`${table.oneLive} and ${table.usedAt} is null and ${table.revokedAt} is null`),
    index("capabilities_spent_by_shop_idx").on(table.spentByShopId),
    // The backstop for the mint's revoke under the account-row lock.
    uniqueIndex("capabilities_live_account_purpose_idx")
      .on(table.userAccountId, table.purpose)
      .where(
        sql`${table.userAccountId} is not null and ${table.usedAt} is null and ${table.revokedAt} is null`,
      ),
    // An interest capability names only its own shop's interest.
    foreignKey({
      name: "capabilities_shop_interest_fkey",
      columns: [table.shopId, table.interestId],
      foreignColumns: [interests.shopId, interests.id],
    }),
    check(
      "capabilities_subject_by_purpose",
      sql.join(
        SUBJECT_COLUMNS.map(
          ([subject]) =>
            sql`(${table.purpose}::text in (${naming(subject)}) and ${sql.join(
              SUBJECT_COLUMNS.map(([other, otherColumn]) =>
                other === subject
                  ? subject === "shop_address"
                    ? sql`${table[otherColumn]} is not null and ${table.sentTo} = lower(${table.sentTo})`
                    : sql`${table[otherColumn]} is not null`
                  : sql`${table[otherColumn]} is null`,
              ),
              sql` and `,
            )})`,
        ),
        sql` or `,
      ),
    ),
    check(
      "capabilities_scope_by_purpose",
      sql`(${table.shopId} is null) = (${table.purpose}::text in (${sqlList(platformPurposes())}))`,
    ),
    check(
      "capabilities_used_only_when_spent",
      sql`${table.usedAt} is null or ${table.purpose}::text in (${sqlList(spentPurposes())})`,
    ),
    check(
      "capabilities_expiry_by_purpose",
      sql`(${table.expiresAt} is not null) = (${table.purpose}::text in (${sqlList(expiringPurposes())}))`,
    ),
    // `one_live` mirrors the policy, so the index cannot miss a row.
    check(
      "capabilities_one_live_by_purpose",
      sql`${table.oneLive} = (${table.purpose}::text in (${sqlList(onePerPersonPurposes())}))`,
    ),
    check(
      "capabilities_accessed_only_when_reusable",
      sql`${table.lastAccessedAt} is null or ${table.purpose}::text in (${sqlList(reusablePurposes())})`,
    ),
    check(
      "capabilities_claim_only_when_claimable",
      sql`${table.claimHash} is null or ${table.purpose}::text in (${sqlList(claimablePurposes())})`,
    ),
    check(
      "capabilities_spent_by_shop_only_setup",
      sql`${table.spentByShopId} is null or ${table.purpose}::text in (${naming("setup_request")})`,
    ),
    index("capabilities_sent_to_idx").on(table.shopId, table.sentTo),
    sameShopKey(table.shopId, table.personId, peopleWithRemoved),
    sameShopKey(table.shopId, table.waiverRecordId, waiverRecords),
  ],
);

export type Capability = typeof capabilities.$inferSelect;
