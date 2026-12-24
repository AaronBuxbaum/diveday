// source-read-ok: there when the rule was set
import { readFileSync } from "node:fs";
import { eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import type { RetainedTable } from "@/db/schema/facts";
import * as schema from "@/db/schema/index";
import { userAccounts } from "@/db/schema/index";
import { getTripRoster } from "@/db/trips/trips";
import { upcomingTripsWithCounts } from "@/db/trips/trips-queries.test-support";
import { keysOf } from "@/lib/platform/typed-record";
import { fileScopedShopContext } from "@/test/db";
import { pendingProofRetentionFixtures } from "@/test/retention-pending-sign-in";
import { schemaTablesWhere } from "@/test/schema-tables";
import { writeBackupDeliveryClaimFixture } from "@/test/substrate-fixtures/db/retention-backup-delivery-claims.test-support";
import { insertShoreAlertStop } from "@/test/substrate-fixtures/db/shore-alert-test-fixtures";
import { demoPreviewRetentionFixture } from "./demo-preview.test-support";
import { departureNoteRetentionFixture } from "./departure-note.test-support";
import { groupListRetentionFixture } from "./group-list.test-support";
import { RETENTION_DAYS } from "./rules";
import { PRUNE_ARMS, pruneExpiredRecords, retentionIdentityMatches } from "./store";
import { daysAgo, NOW } from "./store.test-support";
import { writeTodayReadMark } from "./today-read-mark.test-support";
import { walletRegistrationRetentionFixture } from "./wallet-registration.test-support";
import { whatsAppUsageRetentionFixture } from "./whatsapp-usage.test-support";

async function retentionContext() {
  const { db, shop } = ctx;
  const trips = await upcomingTripsWithCounts(db, shop.id, new Date(0));
  const reef = trips.find((t) => t.title.startsWith("Two-Tank Reef — Molasses"));
  if (!reef) throw new Error("demo reef trip missing");
  const [entry] = await getTripRoster(db, shop.id, reef.id);
  if (!entry) throw new Error("demo booking missing");
  const [owner] = await db.select().from(userAccounts).limit(1);
  return { db, shop, reef, entry, owner };
}

const ctx = fileScopedShopContext();

/**
 * The classification proves every table is declared; this proves every
 * window deletes. Each retained table gets a stale and a fresh row on its
 * declared clock, and only the stale row should be taken. The exhaustive
 * fixture map makes a new window fail compilation until it has a fixture.
 */
type Fixture = Awaited<ReturnType<typeof retentionContext>> & {
  waiverRecordId: string;
  people: [string, string];
};
let unique = 0;
const token = () => {
  unique += 1;
  return `retention-${unique}`;
};
const idOf = <T extends { id: string }>([row]: T[]) => {
  if (!row) throw new Error("fixture insert returned nothing");
  return row.id;
};

const STALE_AND_FRESH = {
  wallet_pass_registrations: walletRegistrationRetentionFixture,
  stripe_webhook_events: async ({ db }, at) =>
    idOf(
      await db
        .insert(schema.stripeWebhookEvents)
        .values({ id: `evt_${token()}`, type: "charge.refunded", occurredAt: at })
        .returning({ id: schema.stripeWebhookEvents.id }),
    ),
  integration_events: async ({ db, shop }, at) =>
    idOf(
      await db
        .insert(schema.integrationEvents)
        .values({
          shopId: shop.id,
          eventType: "booking.created",
          entityType: "booking",
          entityId: token(),
          idempotencyKey: token(),
          payload: {},
          createdAt: at,
        })
        .returning({ id: schema.integrationEvents.id }),
    ),
  integration_oauth_states: async ({ db, shop, people }, at) =>
    idOf(
      await db
        .insert(schema.integrationOauthStates)
        .values({
          stateHash: token(),
          shopId: shop.id,
          personId: people[0],
          provider: "shopify",
          expiresAt: at,
        })
        .returning({ id: schema.integrationOauthStates.id }),
    ),
  whatsapp_delivered_usage: whatsAppUsageRetentionFixture,
  notification_deliveries: async ({ db, shop, entry }, at, n) =>
    idOf(
      await db
        .insert(schema.notificationDeliveries)
        .values({
          shopId: shop.id,
          bookingId: entry.booking.id,
          kind: n === 0 ? "booking_confirmation" : "waiver_request",
          status: "sent",
          attemptedAt: at,
        })
        .returning({ id: schema.notificationDeliveries.id }),
    ),
  activity_events: async ({ db, shop, people }, at) =>
    idOf(
      await db
        .insert(schema.activityEvents)
        .values({ shopId: shop.id, actorPersonId: people[0], code: token(), occurredAt: at })
        .returning({ id: schema.activityEvents.id }),
    ),
  ...pendingProofRetentionFixtures,
  account_sessions: async ({ db, shop, owner, people }, at) =>
    idOf(
      await db
        .insert(schema.accountSessions)
        .values({
          userAccountId: owner?.id ?? "",
          token: token(),
          expiresAt: at,
          personId: people[0],
          shopId: shop.id,
          shopSlug: shop.slug,
          roles: [],
          name: "Retention",
        })
        .returning({ id: schema.accountSessions.id }),
    ),
  shop_contact_email_confirmation_tokens: async ({ db, shop }, at) =>
    idOf(
      await db
        .insert(schema.shopContactEmailConfirmationTokens)
        .values({
          shopId: shop.id,
          email: "desk@example.com",
          tokenHash: token(),
          expiresAt: at,
        })
        .returning({ id: schema.shopContactEmailConfirmationTokens.id }),
    ),
  capabilities: async ({ db, shop }, at) =>
    insertShoreAlertStop(db, { shopId: shop.id, tokenHash: token(), issuedAt: at }),
  booking_capabilities: async ({ db, shop, entry }, at, n) =>
    idOf(
      await db
        .insert(schema.bookingCapabilities)
        .values({
          shopId: shop.id,
          bookingId: entry.booking.id,
          purpose: n === 0 ? "readiness" : "confirm",
          keyVersion: 1,
          expiresAt: at,
        })
        .returning({ id: schema.bookingCapabilities.id }),
    ),
  booking_payment_events: async ({ db, shop, entry }, at) =>
    idOf(
      await db
        .insert(schema.bookingPaymentEvents)
        .values({
          shopId: shop.id,
          bookingId: entry.booking.id,
          status: "paid",
          currency: "usd",
          operation: "manual_mark",
          occurredAt: at,
        })
        .returning({ id: schema.bookingPaymentEvents.id }),
    ),
  push_subscriptions: async ({ db, shop, people }, at) =>
    idOf(
      await db
        .insert(schema.pushSubscriptions)
        .values({
          shopId: shop.id,
          personId: people[0],
          endpoint: `https://push.example.com/${token()}`,
          p256dh: "key",
          auth: "auth",
          confirmedAt: at,
          createdAt: at,
        })
        .returning({ id: schema.pushSubscriptions.id }),
    ),
  trip_read_marks: async ({ db, shop, reef, people }, at, n) =>
    idOf(
      await db
        .insert(schema.tripReadMarks)
        .values({ shopId: shop.id, tripId: reef.id, personId: people[n], lastSeenAt: at })
        .returning({ id: schema.tripReadMarks.id }),
    ),
  today_read_marks: writeTodayReadMark,
  form_drafts: async ({ db, shop, people }, at, n) =>
    idOf(
      await db
        .insert(schema.formDrafts)
        .values({
          shopId: shop.id,
          personId: people[0],
          form: n === 0 ? "new_diver" : "took_a_call",
          fields: {},
          savedAt: at,
        })
        .returning({ id: schema.formDrafts.id }),
    ),
  demo_entries: async ({ db }, at) =>
    idOf(
      await db
        .insert(schema.demoEntries)
        .values({ source: token(), role: "owner", enteredAt: at })
        .returning({ id: schema.demoEntries.id }),
    ),
  demo_previews: demoPreviewRetentionFixture,
  inbound_messages: async ({ db, shop }, at) =>
    idOf(
      await db
        .insert(schema.inboundMessages)
        .values({
          shopId: shop.id,
          channel: "email",
          fromAddress: "diver@example.com",
          body: "Hello",
          receivedAt: at,
          providerMessageId: token(),
        })
        .returning({ id: schema.inboundMessages.id }),
    ),
  staff_replies: async ({ db, shop, people }, at) =>
    idOf(
      await db
        .insert(schema.staffReplies)
        .values({
          shopId: shop.id,
          personId: people[0],
          channel: "email",
          toAddress: "diver@example.com",
          body: "Hello",
          locale: "en-US",
          status: "sent",
          sentAt: at,
        })
        .returning({ id: schema.staffReplies.id }),
    ),
  claude_usage: async ({ db, shop }, at) =>
    idOf(
      await db
        .insert(schema.claudeUsage)
        .values({
          shopId: shop.id,
          feature: "inbox_sort",
          model: "claude-haiku-5-5",
          outcome: "ok",
          createdAt: at,
        })
        .returning({ id: schema.claudeUsage.id }),
    ),
  claude_call_content: async ({ db, shop }, at) => {
    const usageId = idOf(
      await db
        .insert(schema.claudeUsage)
        .values({
          shopId: shop.id,
          feature: "inbox_sort",
          model: "claude-haiku-5-5",
          outcome: "ok",
        })
        .returning({ id: schema.claudeUsage.id }),
    );
    return idOf(
      await db
        .insert(schema.claudeCallContent)
        .values({ usageId, shopId: shop.id, systemText: "Sort.", contentText: "Hi", createdAt: at })
        .returning({ id: schema.claudeCallContent.id }),
    );
  },
  assist_results: async ({ db, shop }, at, n) =>
    idOf(
      await db
        .insert(schema.assistResults)
        .values({
          shopId: shop.id,
          feature: "review_flags",
          subjectKey: `review-${n}`,
          value: { flags: [] },
          inputDigest: "0",
          createdAt: at,
          updatedAt: at,
        })
        .returning({ id: schema.assistResults.id }),
    ),
  website_setup_drafts: async ({ db, shop }, at) =>
    idOf(
      await db
        .insert(schema.websiteSetupDrafts)
        .values({ shopId: shop.id, host: "example.com", lines: [], readAt: at })
        .onConflictDoUpdate({ target: schema.websiteSetupDrafts.shopId, set: { readAt: at } })
        .returning({ id: schema.websiteSetupDrafts.shopId }),
    ),
  weekly_digest_sends: async ({ db, shop, people }, at, n) =>
    idOf(
      await db
        .insert(schema.weeklyDigestSends)
        .values({ shopId: shop.id, personId: people[n], weekOf: "2026-01-05", createdAt: at })
        .returning({ id: schema.weeklyDigestSends.id }),
    ),
  shop_backup_delivery_claims: async ({ db, shop }, at, n) =>
    writeBackupDeliveryClaimFixture(db, shop.id, at, n),
  crew_notices: async ({ db, shop, reef, people }, at) =>
    idOf(
      await db
        .insert(schema.crewNotices)
        .values({
          shopId: shop.id,
          personId: people[0],
          tripId: reef.id,
          change: "assigned",
          createdAt: at,
        })
        .returning({ id: schema.crewNotices.id }),
    ),
  notification_send_queue: async ({ db, shop }, at) =>
    idOf(
      await db
        .insert(schema.notificationSendQueue)
        .values({
          shopId: shop.id,
          idempotencyKey: token(),
          nextAttemptAt: at,
          status: "sent",
          updatedAt: at,
        })
        .returning({ id: schema.notificationSendQueue.id }),
    ),
  waiver_deliveries: async ({ db, shop, waiverRecordId }, at, n) =>
    idOf(
      await db
        .insert(schema.waiverDeliveries)
        .values({
          shopId: shop.id,
          waiverRecordId,
          channel: n === 0 ? "email" : "sms",
          status: "sent",
          attemptedAt: at,
        })
        .returning({ id: schema.waiverDeliveries.id }),
    ),
  setup_requests: async ({ db }, at) =>
    idOf(
      await db
        .insert(schema.setupRequests)
        .values({
          shopName: "Retention Divers",
          region: "Florida",
          currentSystem: "paper",
          contactName: "Ret Ention",
          email: `${token()}@example.com`,
          source: "pricing",
          locale: "en-US",
          createdAt: at,
        })
        .returning({ id: schema.setupRequests.id }),
    ),
  incident_reports: async ({ db, shop, reef, people }, at) =>
    idOf(
      await db
        .insert(schema.incidentReports)
        .values({ shopId: shop.id, tripId: reef.id, createdByPersonId: people[0], occurredAt: at })
        .returning({ id: schema.incidentReports.id }),
    ),
  lost_items: async ({ db, shop, reef }, at) =>
    idOf(
      await db
        .insert(schema.lostItems)
        .values({
          shopId: shop.id,
          tripId: reef.id,
          description: "blue mask",
          status: "returned",
          resolvedAt: at,
        })
        .returning({ id: schema.lostItems.id }),
    ),
  email_bounces: async ({ db, shop }, at) =>
    idOf(
      await db
        .insert(schema.emailBounces)
        .values({
          shopId: shop.id,
          providerMessageId: token(),
          event: "bounce",
          recipient: `${token()}@example.com`,
          bounceType: "Permanent",
          occurredAt: at,
        })
        .returning({ id: schema.emailBounces.id }),
    ),
  departure_notes: departureNoteRetentionFixture,
  group_lists: groupListRetentionFixture,
} satisfies Record<RetainedTable, (fixture: Fixture, at: Date, n: 0 | 1) => Promise<string>>;

describe("every retention window deletes", () => {
  it.each(keysOf(RETENTION_DAYS))(
    "%s: takes the row past its window and keeps the one inside it",
    async (table) => {
      const base = await retentionContext();
      const { db, shop } = base;
      const [record] = await db
        .select({ id: schema.waiverRecords.id })
        .from(schema.waiverRecords)
        .where(eq(schema.waiverRecords.shopId, shop.id))
        .limit(1);
      const staff = await db
        .select({ id: schema.peopleWithRemoved.id })
        .from(schema.peopleWithRemoved)
        .where(eq(schema.peopleWithRemoved.shopId, shop.id))
        .limit(2);
      if (!record || staff.length < 2) throw new Error("seeded fixtures missing");
      // Clear the seat's own one-per-kind rows so the two written here are the only ones.
      await db
        .delete(schema.waiverDeliveries)
        .where(eq(schema.waiverDeliveries.waiverRecordId, record.id));
      await db
        .delete(schema.notificationDeliveries)
        .where(eq(schema.notificationDeliveries.bookingId, base.entry.booking.id));
      await db
        .delete(schema.bookingCapabilities)
        .where(eq(schema.bookingCapabilities.bookingId, base.entry.booking.id));
      await db.delete(schema.tripReadMarks).where(eq(schema.tripReadMarks.tripId, base.reef.id));
      await db.delete(schema.weeklyDigestSends).where(eq(schema.weeklyDigestSends.shopId, shop.id));
      const fixture: Fixture = {
        ...base,
        waiverRecordId: record.id,
        people: [staff[0]?.id ?? "", staff[1]?.id ?? ""],
      };
      const days = RETENTION_DAYS[table];
      const write = STALE_AND_FRESH[table];
      const stale = await write(fixture, daysAgo(days + 1), 0);
      const fresh = await write(fixture, daysAgo(days - 1), 1);

      await pruneExpiredRecords(db, { now: NOW });

      const arm = PRUNE_ARMS[table];
      const left = await db
        .select({ id: arm.id })
        .from(arm.from)
        .where(retentionIdentityMatches(arm.id, [stale, fresh]));
      expect(left.map((row) => row.id)).toEqual([fresh]);
    },
  );
});

/**
 * Unbounded tables that the retention docblock does not argue.
 *
 * "Deliberate" is the whole value of that fate, so the cheapest half of it is
 * checked mechanically: the file's leading docblock must carry a paragraph
 * naming the table that gives a reason after its bold lead. Whether the
 * argument is any good is a reviewer's call; that somebody wrote one is a
 * test's.
 */
function unarguedUnboundedTables(source: string, names: readonly string[]): string[] {
  const docblock = source.slice(0, source.indexOf("*/"));
  // Unwrapped before matching: a paragraph that says "ADR\n * 20260804-…"
  // cites its decision exactly as well as one that fits the id on a line, and
  // a guard that disagreed would be a guard against re-wrapping a comment.
  const paragraphs = docblock
    .split(/\n \*\n/)
    .map((text) => text.replace(/^\s*\*[ \t]?/gm, "").replace(/\s+/g, " "));
  const reason = (text: string) => text.replace(/\*\*[^*]*\*\*/g, "").trim().length >= 40;
  return names.filter((name) => !paragraphs.some((text) => text.includes(name) && reason(text)));
}

describe("unbounded retention", () => {
  it("holds every deliberately unbounded trail to a paragraph that argues it", () => {
    const source = readFileSync("src/features/records/retention/rules.ts", "utf8");
    const unbounded = [...schemaTablesWhere((facts) => facts.retention === "unbounded").keys()];
    expect(unbounded).toContain("roll_call_events");
    expect(
      unarguedUnboundedTables(source, unbounded),
      "a table is unbounded by decision with no paragraph in src/features/records/retention/rules.ts saying " +
        "why",
    ).toEqual([]);
  });

  it("refuses an unbounded trail whose paragraph is missing or gives no reason", () => {
    const source = [
      "/**",
      " * **`argued_events` is deliberately unbounded.** Chosen by the product owner",
      " * over a 30-day window.",
      " *",
      " * **`asserted_events` is deliberately unbounded.** Because it is.",
      " */",
      "export const RETENTION_DAYS = {};",
    ].join("\n");
    expect(
      unarguedUnboundedTables(source, ["argued_events", "asserted_events", "absent_events"]),
    ).toEqual(["asserted_events", "absent_events"]);
  });
});
