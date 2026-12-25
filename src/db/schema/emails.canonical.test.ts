import { getColumns, is, type SQL, sql } from "drizzle-orm";
import { getTableConfig, PgTable } from "drizzle-orm/pg-core";
import { describe, expect, it } from "vitest";
import * as schema from "@/db/schema/index";
import { fileScopedShopContext } from "@/test/db";

const ctx = fileScopedShopContext();
const ID = "00000000-0000-4000-8000-000000000001";
const AT = "2026-12-24T12:00:00Z";

async function constraintBroken(query: SQL): Promise<string | undefined> {
  return ctx.db
    .transaction((tx) => tx.execute(query))
    .then(
      () => undefined,
      (error: { cause?: { constraint?: string } }) => error.cause?.constraint,
    );
}

const insertWhoseIdsNameNobody = (table: string, row: Record<string, string>) =>
  sql`insert into ${sql.identifier(table)} (${sql.join(
    Object.keys(row).map((column) => sql.identifier(column)),
    sql`, `,
  )}) values (${sql.join(Object.values(row), sql`, `)})`;

const group = {
  name: "Reef Rats",
  leader_name: "Maya",
  leader_email: "maya@example.com",
  locale: "en-US",
  trip_date: "2027-03-06",
  time_zone: "UTC",
  place: "Key Largo",
};
const shop = { shop_id: ID };
const newShop = { name: "Reef", slug: "reef-canonical", timezone: "UTC" };
const OTHER_NEEDED_COLUMNS: Record<string, Record<string, string>> = {
  "people.email": { ...shop, full_name: "Ana" },
  "shops.contact_email": newShop,
  "shops.shore_alert_email": {
    ...newShop,
    shore_alert_consent_at: AT,
    shore_alert_consent_by_person_id: ID,
  },
  "shops.bookkeeper_email": newShop,
  "booking_checkouts.customer_email": {
    ...shop,
    purpose: "fare",
    stripe_account_id: "acct",
    stripe_session_id: "cs",
    currency: "usd",
    amount_per_diver_cents: "1",
    total_cents: "1",
    trip_id: ID,
    checkout_url: "https://stripe.example",
    expires_at: AT,
  },
  "user_accounts.email": { person_id: ID },
  "bookings.delivery_email": { ...shop, trip_id: ID, person_id: ID, booked_as: "diver" },
  "setup_requests.email": {
    shop_name: "Reef",
    region: "Cebu",
    current_system: "",
    contact_name: "Ana",
    source: "direct",
    locale: "en-US",
  },
  "group_lists.leader_email": group,
  "group_lists.boat_email": group,
  "group_list_divers.email": { group_list_id: ID, full_name: "Ana" },
  "interests.email": { ...shop, scope: "date", asked_by: "diver", interest: "reef" },
  "interest_replies.to_address": {
    ...shop,
    interest_id: ID,
    channel: "email",
    locale: "en-US",
    sent_by_person_id: ID,
    status: "pending",
    sent_at: AT,
  },
  "email_bounces.recipient": { provider_message_id: "m", event: "bounce", occurred_at: AT },
  "inbound_messages.from_address": {
    ...shop,
    channel: "page",
    body: "hi",
    received_at: AT,
    provider_message_id: "m",
  },
  "staff_replies.to_address": {
    ...shop,
    person_id: ID,
    channel: "email",
    body: "hi",
    locale: "en-US",
    status: "sent",
    sent_at: AT,
  },
  "notification_send_queue.recipient_email": { ...shop, idempotency_key: "k", next_attempt_at: AT },
  "notification_send_queue.subject_email": { ...shop, idempotency_key: "k", next_attempt_at: AT },
  "capabilities.sent_to": { purpose: "shore_alert_stop", ...shop, token_hash: "h" },
  "shop_contact_email_confirmation_tokens.email": { ...shop, token_hash: "h", expires_at: AT },
  "waiver_records.guardian_email": {
    ...shop,
    person_id: ID,
    template_id: ID,
    template_title: "Release",
    template_version: "1",
    template_body: "text",
  },
};

const emailColumns = Object.values(schema).flatMap((table) =>
  is(table, PgTable)
    ? Object.values(getColumns(table))
        .filter(
          (column) =>
            column.getSQLType() === "text" &&
            /(^|_)email$|^recipient$|^(from|to)_address$|^sent_to$/.test(column.name),
        )
        .map((column) => `${getTableConfig(table).name}.${column.name}`)
    : [],
);

it("covers every column that holds an email address", () => {
  expect([...new Set(emailColumns)].sort()).toEqual(Object.keys(OTHER_NEEDED_COLUMNS).sort());
});

describe.each(Object.entries(OTHER_NEEDED_COLUMNS))("%s", (name, rest) => {
  const [table = "", column = ""] = name.split(".");
  it.each(["Ana@Example.com", " ana@example.com", "ana@example.com "])(
    "refuses %j",
    async (raw) => {
      expect(
        await constraintBroken(insertWhoseIdsNameNobody(table, { ...rest, [column]: raw })),
      ).toBe(`${table}_${column}_canonical`);
    },
  );

  it("takes the stored form", async () => {
    expect(
      await constraintBroken(
        insertWhoseIdsNameNobody(table, { ...rest, [column]: "ana@example.com" }),
      ),
    ).not.toBe(`${table}_${column}_canonical`);
  });
});

it("refuses an update to people and user_accounts too", async () => {
  expect(await constraintBroken(sql`update people set email = 'A' || email`)).toBe(
    "people_email_canonical",
  );
  expect(await constraintBroken(sql`update user_accounts set email = 'A' || email`)).toBe(
    "user_accounts_email_canonical",
  );
});

describe("an address already in the stored form", () => {
  it("is kept, and so is a diver with none", async () => {
    expect(
      await constraintBroken(
        sql`insert into people (shop_id, full_name, email) values (${ctx.shop.id}, 'Ana', 'ana-canonical@example.com'), (${ctx.shop.id}, 'Ben', null)`,
      ),
    ).toBeUndefined();
  });

  it("is held by one live diver of a shop at a time", async () => {
    expect(
      await constraintBroken(
        sql`insert into people (shop_id, full_name, email) values (${ctx.shop.id}, 'Ana', 'ana-twice@example.com'), (${ctx.shop.id}, 'Ana', 'ana-twice@example.com')`,
      ),
    ).toBe("people_shop_email_unique");
  });
});
