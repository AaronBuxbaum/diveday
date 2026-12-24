import { sql } from "drizzle-orm";
import {
  bigint,
  check,
  index,
  integer,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";
import { appNowTimestamp, sameShopKey } from "./columns";
import { shops } from "./core";
import { jsonObject, jsonOf } from "./json";

/**
 * **Every Claude call, one row each** (ADR 20261018-claude-assists): the shop cap and platform
 * guardrail sum `cost_micro_usd`, computed at write time from list price. Codes and numbers only,
 * never the prompt, answer or a person; the words live 30 days in `claude_call_content`.
 */
export const claudeUsage = pgTable(
  "claude_usage",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    shopId: uuid("shop_id")
      .notNull()
      .references(() => shops.id, { onDelete: "cascade" }),
    feature: text("feature").notNull(),
    model: text("model").notNull(),
    outcome: text("outcome").notNull(),
    errorCode: text("error_code"),
    inputTokens: integer("input_tokens").notNull().default(0),
    cacheWriteTokens: integer("cache_write_tokens").notNull().default(0),
    cacheReadTokens: integer("cache_read_tokens").notNull().default(0),
    outputTokens: integer("output_tokens").notNull().default(0),
    costMicroUsd: integer("cost_micro_usd").notNull().default(0),
    latencyMs: integer("latency_ms"),
    requestId: text("request_id"),
    createdAt: appNowTimestamp("created_at").notNull(),
  },
  (table) => [
    index("claude_usage_shop_created_at_idx").on(table.shopId, table.createdAt),
    index("claude_usage_created_at_idx").on(table.createdAt),
    uniqueIndex("claude_usage_shop_id_id_unique").on(table.shopId, table.id),
  ],
);

/**
 * **What one Claude call said, kept 30 days to debug it** (ADR 20261023-claude-call-content). Never
 * an image, document or fetched page body. Holds divers' words with no key to a person, so every
 * erasure deletes the shop's rows; nothing on screen, in an export or a backup reads it.
 */
export const claudeCallContent = pgTable(
  "claude_call_content",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    usageId: uuid("usage_id").notNull(),
    shopId: uuid("shop_id")
      .notNull()
      .references(() => shops.id, { onDelete: "cascade" }),
    systemText: text("system_text").notNull(),
    contextText: text("context_text"),
    contentText: text("content_text").notNull(),
    answerText: text("answer_text"),
    fetchedUrls: text("fetched_urls"),
    createdAt: appNowTimestamp("created_at").notNull(),
  },
  (table) => [
    uniqueIndex("claude_call_content_usage_unique").on(table.usageId),
    index("claude_call_content_shop_created_at_idx").on(table.shopId, table.createdAt),
    index("claude_call_content_created_at_idx").on(table.createdAt),
    sameShopKey(table.shopId, table.usageId, claudeUsage, { onDelete: "cascade" }),
  ],
);

/**
 * **When a shop last erased anyone**, so a call read before an erasure keeps nothing.
 */
export const claudeCallContentErasures = pgTable("claude_call_content_erasures", {
  shopId: uuid("shop_id")
    .primaryKey()
    .references(() => shops.id, { onDelete: "cascade" }),
  erasedAt: timestamp("erased_at", { withTimezone: true }).notNull(),
});

/**
 * **The demo allowance's ledger, one row per UTC month**: survives the demo deletes that cascade
 * their usage rows, so the allowance never refills.
 */
export const claudeDemoSpend = pgTable("claude_demo_spend", {
  /** `YYYY-MM-01`. */
  month: text("month").primaryKey(),
  spentMicroUsd: bigint("spent_micro_usd", { mode: "number" }).notNull().default(0),
});

/**
 * **What an assist answered, kept where asking again would be waste**; `input_digest` re-asks on a
 * changed input. Codes, ids and the shop's derived sentences only: themes hold review ids, never
 * quotes.
 */
export const assistResults = pgTable(
  "assist_results",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    shopId: uuid("shop_id")
      .notNull()
      .references(() => shops.id, { onDelete: "cascade" }),
    feature: text("feature").notNull(),
    subjectKey: text("subject_key").notNull(),
    value: jsonOf("value", jsonObject).notNull(),
    inputDigest: text("input_digest").notNull(),
    createdAt: appNowTimestamp("created_at").notNull(),
    updatedAt: appNowTimestamp("updated_at").notNull(),
  },
  (table) => [
    uniqueIndex("assist_results_subject_unique").on(table.shopId, table.feature, table.subjectKey),
    index("assist_results_updated_at_idx").on(table.updatedAt),
  ],
);

/**
 * **A shop's own words in another language** (`shop-translate`), shown while `source_digest`
 * matches the original. Only `TRANSLATABLE_FIELDS`: never a waiver, medical question or course form
 * (H-20260730-jurisdiction-waiver-text-medical, H-20260724-current-typed-name-explicit).
 */
export const shopTextTranslations = pgTable(
  "shop_text_translations",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    shopId: uuid("shop_id")
      .notNull()
      .references(() => shops.id, { onDelete: "cascade" }),
    subjectKind: text("subject_kind").notNull(),
    subjectId: uuid("subject_id").notNull(),
    field: text("field").notNull(),
    locale: text("locale").notNull(),
    text: text("text"),
    sourceDigest: text("source_digest").notNull(),
    createdAt: appNowTimestamp("created_at").notNull(),
    updatedAt: appNowTimestamp("updated_at").notNull(),
  },
  (table) => [
    uniqueIndex("shop_text_translations_subject_unique").on(
      table.shopId,
      table.subjectKind,
      table.subjectId,
      table.field,
      table.locale,
    ),
    check(
      "shop_text_translations_kind",
      sql`${table.subjectKind} in ('trip', 'course', 'dive_site')`,
    ),
  ],
);
