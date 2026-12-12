import { index, pgTable, text, timestamp } from "drizzle-orm/pg-core";
import { appNowTimestamp } from "./columns";

/**
 * A ledger of every Stripe webhook event this app has ever accepted, keyed by
 * Stripe's own globally-unique event id. The row does **two separate jobs**,
 * and they are deliberately carried by two different columns:
 *
 * Why, at length: `docs/engineering/code-notes/db-schema-payments.md`, "stripeWebhookEvents".
 */
export const stripeWebhookEvents = pgTable(
  "stripe_webhook_events",
  {
    id: text("id").primaryKey(),
    type: text("type").notNull(),
    /** The connected account the event happened on; null for platform-only events. */
    account: text("account"),
    occurredAt: timestamp("occurred_at", { withTimezone: true }).notNull(),
    receivedAt: appNowTimestamp("received_at").notNull(),
    /**
     * When this event's handling was claimed. Non-null means "claimed, and
     * treat every redelivery as a duplicate"; null means the delivery was
     * attempted, the handler failed, and the claim was given back so a
     * redelivery re-runs it. The row itself survives either way — it is still
     * the evidence that an event with this `occurred_at` was delivered.
     *
     * Defaulted rather than left bare so the column's arrival backfills every
     * pre-existing row as claimed (Postgres applies an `ADD COLUMN` default to
     * existing rows): those events were all handled successfully under the
     * old model, and a migration must not silently re-open them to redelivery.
     */
    claimedAt: appNowTimestamp("claimed_at"),
  },
  (table) => [
    index("stripe_webhook_events_account_type_idx").on(table.account, table.type, table.occurredAt),
  ],
);

export type StripeWebhookEvent = typeof stripeWebhookEvents.$inferSelect;
