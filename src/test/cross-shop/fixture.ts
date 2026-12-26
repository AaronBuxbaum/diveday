import { createHash } from "node:crypto";
import { and, eq, isNull, ne, notInArray, type SQL, sql } from "drizzle-orm";
import { z } from "zod";
import { mintCapability } from "@/db/accounts/capabilities";
import { issueDiverSignIn, startDiverSession } from "@/db/accounts/diver-sign-in";
import { claimAlarmText, recordAlarmOutcome } from "@/db/boarding/incident-alert-recipients";
import type { AppDb } from "@/db/client";
import { claimRow, holdSend } from "@/db/messages/held-sends";
import { grantPackageEntitlements } from "@/db/money/dive-packages";
import {
  REFUND_FAILURE_ATTRIBUTION,
  SETTLEMENT_ON_CANCELLED_SEAT,
  SETTLEMENT_SOURCE_MISMATCH,
} from "@/db/money/payment-operations";
import { setSeatSource } from "@/db/money/payments";
import { recordSeatChange } from "@/db/platform/operations";
import { startIncidentReport } from "@/db/safety/incident-report-start";
import {
  bookingPayments,
  bookings,
  courseElearningCodes,
  divePackageEntitlements,
  includingDeleted,
  mediaDeletionAttempts,
  orderLineItems,
  orders,
  paymentOperationIntents,
  tripAssignments,
  tripsWithDeleted,
} from "@/db/schema";
import { createDemoShop } from "@/db/seed";
import { getShopBySlug } from "@/db/shop-setup/shops";
import { calendarDateInTimezone } from "@/lib/time/calendar-date";
import { nowDate } from "@/lib/time/clock";
import { instance, text } from "@/test/narrow";
import { setBookingPayment } from "@/test/seat-payment";
import { FILLED_NUMBER } from "./discover";
import { LEAK_MARKER, type ShopAFingerprint } from "./oracle";
import type { Perspective } from "./plan";

/**
 * **Two shops in one database, and everything that marks shop A's rows.**
 *
 * Shop A is the seeded demo shop (`blue-mantis`); shop B is minted beside it
 * with `createDemoShop`. A row belongs to shop A when its `shop_id` is A's,
 * when it is A's `shops` row, or when a foreign key reaches such a row (three
 * levels down). The fixture writes a `LEAK-A-<n>` marker into A's names, notes
 * and medical free text, collects every uuid primary key of A's rows, and can
 * fingerprint A's rows table by table so a write is caught by comparison.
 */

type Shop = NonNullable<Awaited<ReturnType<typeof getShopBySlug>>>;

function pickedId(picked: Record<string, unknown>, name: string): string | undefined {
  const id = picked[name];
  return id === undefined ? undefined : text(id);
}

const ident = (name: string) => `"${name.replaceAll('"', '""')}"`;

type Column = { table: string; column: string; type: string };
type ForeignKey = { table: string; column: string; parent: string; parentColumn: string };

async function readCatalog(db: AppDb) {
  const columns = (
    await db.execute<{
      table_name: string;
      column_name: string;
      data_type: string;
    }>(sql`select c.table_name, c.column_name, c.data_type
          from information_schema.columns c
          join information_schema.tables t
            on t.table_schema = c.table_schema and t.table_name = c.table_name
         where c.table_schema = 'public' and t.table_type = 'BASE TABLE'`)
  ).rows;
  const keys = (
    await db.execute<{
      table_name: string;
      column_name: string;
    }>(sql`select kcu.table_name, kcu.column_name
          from information_schema.table_constraints tc
          join information_schema.key_column_usage kcu
            on kcu.constraint_name = tc.constraint_name and kcu.table_schema = tc.table_schema
         where tc.table_schema = 'public' and tc.constraint_type = 'PRIMARY KEY'`)
  ).rows;
  const foreign = (
    await db.execute<{
      table_name: string;
      column_name: string;
      parent: string;
      parent_column: string;
    }>(sql`select cl.relname as table_name, a.attname as column_name,
               pcl.relname as parent, pa.attname as parent_column
          from pg_constraint con
          join pg_class cl on cl.oid = con.conrelid
          join pg_namespace n on n.oid = cl.relnamespace
          join pg_class pcl on pcl.oid = con.confrelid
          join pg_attribute a on a.attrelid = con.conrelid and a.attnum = con.conkey[1]
          join pg_attribute pa on pa.attrelid = con.confrelid and pa.attnum = con.confkey[1]
         where con.contype = 'f' and n.nspname = 'public' and array_length(con.conkey, 1) = 1`)
  ).rows;
  return {
    columns: columns.map((c) => ({
      table: c.table_name,
      column: c.column_name,
      type: c.data_type,
    })),
    primaryKeys: keys.map((k) => ({ table: k.table_name, column: k.column_name })),
    foreignKeys: foreign.map((f) => ({
      table: f.table_name,
      column: f.column_name,
      parent: f.parent,
      parentColumn: f.parent_column,
    })),
  };
}

/** A `where` clause per table that selects shop A's rows, for every table that has any. */
function ownershipPredicates(
  shopId: string,
  columns: Column[],
  foreignKeys: ForeignKey[],
): Map<string, string> {
  const literal = `'${shopId}'::uuid`;
  const predicates = new Map<string, string>([["shops", `x.id = ${literal}`]]);
  for (const { table, column } of columns) {
    if (column === "shop_id" && table !== "shops") predicates.set(table, `x.shop_id = ${literal}`);
  }
  // Children reached by a foreign key, three levels down.
  for (let level = 0; level < 3; level++) {
    const next = new Map<string, string[]>();
    for (const fk of foreignKeys) {
      const parent = predicates.get(fk.parent);
      if (!parent || fk.table === fk.parent) continue;
      if (predicates.get(fk.table)?.startsWith("x.shop_id")) continue;
      const clause = `x.${ident(fk.column)} in (select x.${ident(fk.parentColumn)} from ${ident(fk.parent)} x where ${parent})`;
      next.set(fk.table, [...(next.get(fk.table) ?? []), clause]);
    }
    for (const [table, clauses] of next) {
      if (predicates.has(table) && predicates.get(table)?.startsWith("x.shop_id")) continue;
      predicates.set(table, clauses.map((clause) => `(${clause})`).join(" or "));
    }
  }
  return predicates;
}

/** Free text a person reads: names, titles, notes, descriptions, medical and message text. */
const MARKED_COLUMN =
  /^(full_name|name|preferred_name|title|description|body|summary|message|reason|comment|medical_alert|.*_name|notes?|.*_notes?|.*_text)$/;
const UNMARKED_COLUMN =
  /(slug|email|phone|url|token|hash|key|code|locale|zone|currency|kind|status|type)$/;

async function writeMarkers(db: AppDb, owned: Map<string, string>, columns: Column[]) {
  await db.execute(sql`create temporary sequence if not exists cross_shop_marker`);
  // Signed evidence is guarded by triggers; the fixture is not a writer of the
  // app's, so it steps past them for this one pass.
  await db.execute(sql`set local session_replication_role = replica`);
  let marked = 0;
  for (const [table, predicate] of owned) {
    const text = columns.filter(
      (c) =>
        c.table === table &&
        (c.type === "text" || c.type === "character varying") &&
        MARKED_COLUMN.test(c.column) &&
        !UNMARKED_COLUMN.test(c.column),
    );
    const medical = columns.filter(
      (c) => c.table === table && c.type === "jsonb" && c.column === "medical_answers",
    );
    for (const column of [...text, ...medical]) {
      const name = ident(column.column);
      const value =
        column.type === "jsonb"
          ? `x.${name} || jsonb_build_object('sweepNote', '${LEAK_MARKER}' || nextval('cross_shop_marker'))`
          : `x.${name} || ' ${LEAK_MARKER}' || nextval('cross_shop_marker')`;
      const guard =
        column.type === "jsonb"
          ? `jsonb_typeof(x.${name}) = 'object'`
          : `coalesce(x.${name}, '') <> ''`;
      const done = (
        await db.execute<{ n: number }>(
          sql.raw(
            `with changed as (update ${ident(table)} x set ${name} = ${value} where ${predicate} and ${guard} returning 1) select count(*)::int as n from changed`,
          ),
        )
      ).rows;
      marked += done[0]?.n ?? 0;
    }
  }
  await db.execute(sql`set local session_replication_role = origin`);
  return marked;
}

async function collectIds(
  db: AppDb,
  owned: Map<string, string>,
  columns: Column[],
  primaryKeys: { table: string; column: string }[],
): Promise<Set<string>> {
  const uuid = new Set(
    columns.filter((c) => c.type === "uuid").map((c) => `${c.table}.${c.column}`),
  );
  const selects = primaryKeys
    .filter((key) => owned.has(key.table) && uuid.has(`${key.table}.${key.column}`))
    .map(
      (key) =>
        `select x.${ident(key.column)}::text as id from ${ident(key.table)} x where ${owned.get(key.table)}`,
    );
  const ids = new Set<string>();
  for (const row of (await db.execute<{ id: string }>(sql.raw(selects.join(" union all ")))).rows) {
    ids.add(row.id);
  }
  return ids;
}

/** One fingerprint per table of shop A's rows. */
function fingerprintQuery(owned: Map<string, string>): SQL {
  const parts = [...owned].map(
    ([table, predicate]) =>
      `select '${table}' as t, md5(coalesce(string_agg(x::text, '|' order by x::text), '')) as h from ${ident(table)} x where ${predicate}`,
  );
  return sql.raw(parts.join(" union all "));
}

const NO_ROWS = createHash("md5").update("").digest("hex");

function rowLockQuery(owned: Map<string, string>): SQL {
  const parts = [...owned].map(
    ([table, predicate]) =>
      `select '${table}' as t, string_agg(concat_ws(':', x.ctid, x.xmax), ',' order by x.ctid) as h from ${ident(table)} x where ${predicate}`,
  );
  return sql.raw(
    `select md5(string_agg(concat(t, h), '|' order by t)) as rows, (select string_agg(concat_ws(':', l.classid, l.objid, l.objsubid), ',' order by l.classid, l.objid) from pg_locks l where l.locktype = 'advisory') as named from (${parts.join(" union all ")}) locks`,
  );
}

/**
 * One count per foreign key from a table shop B owns rows in to a table shop A
 * owns rows in: B's rows whose key points at one of A's. A write that hands
 * shop B a row tied to shop A's trip, person or site moves one of these.
 */
function crossLinkQuery(
  ownedByA: Map<string, string>,
  ownedByB: Map<string, string>,
  foreignKeys: ForeignKey[],
): SQL | null {
  const parts = foreignKeys
    // A row whose shop is A's is A's row, not a link; `shop_id` is the ownership itself.
    .filter((fk) => fk.parent !== "shops" && ownedByB.has(fk.table) && ownedByA.has(fk.parent))
    .map(
      (fk) =>
        `select '${fk.table}.${fk.column} -> ${fk.parent}' as l, count(*)::int as n from ${ident(fk.table)} x where (${ownedByB.get(fk.table)}) and x.${ident(fk.column)} in (select x.${ident(fk.parentColumn)} from ${ident(fk.parent)} x where ${ownedByA.get(fk.parent)})`,
    );
  return parts.length === 0 ? null : sql.raw(parts.join(" union all "));
}

export type LocksHeld = { rows: string; named: string };

export type Caller = {
  shop: Shop;
  shopId: string;
  staffId: string;
  accountId: string;
  now: Date;
  startsAt: Date;
  endsAt: Date;
};

const SHOP_A_IDS = [
  "tripId",
  "bookingId",
  "personId",
  "siteId",
  "boatId",
  "courseId",
  "seriesId",
  "orderId",
  "certificationId",
  "gearItemId",
  "packageId",
  "formId",
  "interestId",
  "blowoutId",
  "blowoutDiverId",
  "reservationId",
  "waiverRecordId",
  "refusedPersonId",
  "noteId",
  "promoId",
  "checkoutId",
  "checkoutBookingId",
  "depositBookingId",
  "gearTripId",
  "messageId",
  "credentialId",
  "itemId",
  "blockId",
  "templateId",
  "studentId",
  "studentTripId",
  "toTripId",
  "toPersonId",
  "email",
  "phone",
  "reportId",
] as const;

type ShopAIds = Record<(typeof SHOP_A_IDS)[number], string>;

export type ShopA = Caller &
  ShopAIds & { tripIds: string[]; bookingIds: string[]; personIds: string[]; siteIds: string[] };

export type TwoShops = {
  a: Shop;
  b: Shop;
  callerA: Caller;
  callerB: Caller;
  shopA: ShopA;
  fingerprint: ShopAFingerprint;
  markers: number;
  ownedTables: number;
  /** Shop B calling with shop A's ids. */
  asB: Perspective;
  /** Shop A calling with its own ids: proves the sweep can see A's data at all. */
  asA: Perspective;
  /** Rows this transaction has inserted, updated or deleted so far, across every table. */
  writeCount(executor: AppDb): Promise<number>;
  /** The tables whose shop A rows differ from the start, read through `executor`. */
  changedTables(executor: AppDb): Promise<string[]>;
  /**
   * Foreign keys (`table.column -> parent`) on which shop B now owns more rows
   * pointing at shop A's rows than when the fixture was built.
   */
  crossLinks(executor: AppDb): Promise<string[]>;
  /** How many foreign keys `crossLinks` watches. */
  watchedLinks: number;
  locksHeld(executor: AppDb): Promise<LocksHeld>;
  rebased(executor: AppDb): Promise<TwoShops>;
};

async function first(db: AppDb, query: SQL): Promise<string | undefined> {
  return (await db.execute<{ v: string }>(query)).rows[0]?.v;
}

async function many(db: AppDb, query: SQL): Promise<string[]> {
  return (await db.execute<{ v: string }>(query)).rows.map((row) => row.v);
}

const MINTED_TYPES = new Set(["uuid", "timestamp with time zone", "timestamp without time zone"]);

function seedOrder(table: string, alias: string, columns: Column[]): string {
  const minted = columns
    .filter((column) => column.table === table && MINTED_TYPES.has(column.type))
    .map((column) => `'${column.column}'`);
  const row = `(to_jsonb(${alias}) - array[${minted.join(", ") || "''"}]::text[])::text`;
  return `regexp_replace(${row}, '${LEAK_MARKER}[0-9]+', '', 'g')`;
}

/** Shop A's own ids, by the parameter names the sweep fills. */
async function targetsIn(
  db: AppDb,
  shopId: string,
  columns: Column[],
): Promise<Record<string, unknown>> {
  const tripIds = await many(
    db,
    sql.raw(`select t.id::text as v from trips t where t.shop_id = '${shopId}'
         order by (select count(*) from bookings b where b.trip_id = t.id) desc,
           ${seedOrder("trips", "t", columns)} limit 3`),
  );
  const tripId = tripIds[0];
  const bookingIds = await many(
    db,
    sql.raw(`select b.id::text as v from bookings b where b.trip_id = '${tripId}'
         order by ${seedOrder("bookings", "b", columns)} limit 5`),
  );
  const personIds = await many(
    db,
    sql.raw(`select p.id::text as v from people p
         where p.id in (select person_id from bookings where trip_id = '${tripId}')
         order by ${seedOrder("people", "p", columns)} limit 5`),
  );
  const person = (
    await db.execute<{ email: string | null; phone: string | null }>(
      sql`select email, phone from people where id = ${personIds[0] ?? null}`,
    )
  ).rows[0];
  const any = (table: string) =>
    first(
      db,
      sql.raw(
        `select x.id::text as v from ${ident(table)} x where x.shop_id = '${shopId}'
           order by ${seedOrder(table, "x", columns)} limit 1`,
      ),
    );
  const depositBookingId = await first(
    db,
    sql.raw(`select b.id::text as v from bookings b
         join booking_payments p on p.booking_id = b.id join trips t on t.id = b.trip_id
         where b.shop_id = '${shopId}' and b.status = 'booked' and p.status = 'deposit_paid'
           and p.provider is null and t.status = 'scheduled' and t.deleted_at is null
         order by ${seedOrder("bookings", "b", columns)} limit 1`),
  );
  const checkoutId = await any("booking_checkouts");
  const checkoutBookingId = await first(
    db,
    sql`select booking_id::text as v from booking_checkout_bookings
          where checkout_id = ${checkoutId ?? null} order by booking_id limit 1`,
  );
  const gearTripId = await first(
    db,
    sql.raw(`select b.trip_id::text as v from gear_reservations r join bookings b on b.id = r.booking_id
         where r.shop_id = '${shopId}' and r.returned_at is null
         order by ${seedOrder("gear_reservations", "r", columns)} limit 1`),
  );
  const seatsBelowLevel = await db.execute<{
    person_id: string;
    trip_id: string;
    starts_at: string;
  }>(
    sql.raw(`select c.person_id::text, t.id::text as trip_id, t.starts_at::text
         from trip_requirements q join trips t on t.id = q.trip_id
         join cards c on c.shop_id = t.shop_id and c.kind = 'level' and c.level = 'open_water'
         where t.shop_id = '${shopId}' and t.course_id is null
           and q.minimum_certification_level in ('advanced_open_water', 'rescue')
           and c.status = 'verified' and c.deleted_at is null
         order by t.starts_at, t.title, c.identifier limit 20`),
  );
  const studentsNearFunDives = await db.execute<{
    person_id: string;
    trip_id: string;
    starts_at: string;
  }>(
    sql.raw(`select b.person_id::text, t.id::text as trip_id, t.starts_at::text
         from bookings b join trips c on c.id = b.trip_id and c.course_id is not null
         join trips t on t.shop_id = c.shop_id and t.course_id is null and t.status = 'scheduled'
           and t.starts_at between c.starts_at - interval '14 days' and c.ends_at
         where b.shop_id = '${shopId}' and b.status = 'booked'
         order by t.starts_at desc, t.title, ${seedOrder("bookings", "b", columns)} limit 200`),
  );
  const {
    rows: [reviewedCard],
  } = await db.execute<{ id: string; reviewed_at: string }>(
    sql.raw(`select c.id::text, c.reviewed_at::text from cards c
         where c.shop_id = '${shopId}' and c.kind = 'level' and c.status = 'verified'
           and c.reviewed_at is not null and c.agency_checked_at is null
           and c.self_declared_at is null and c.issued_by_shop_at is null and c.deleted_at is null
         order by ${seedOrder("cards", "c", columns)} limit 1`),
  );
  const {
    rows: [student],
  } = await db.execute<{ person_id: string; trip_id: string }>(
    sql.raw(`select b.person_id::text, b.trip_id::text from bookings b
         join trips t on t.id = b.trip_id join courses c on c.id = t.course_id
         where b.shop_id = '${shopId}' and b.status = 'booked' and b.participant_type = 'diver'
           and b.identity_unconfirmed_at is null and t.deleted_at is null
         order by t.starts_at, ${seedOrder("bookings", "b", columns)} limit 1`),
  );
  const siteIds = await many(
    db,
    sql.raw(`select x.id::text as v from dive_sites x where x.shop_id = '${shopId}'
         order by ${seedOrder("dive_sites", "x", columns)} limit 3`),
  );
  const ids: Record<string, unknown> = {
    tripId,
    tripIds,
    bookingId: bookingIds[0],
    bookingIds,
    personId: personIds[0],
    personIds,
    siteId: siteIds[0],
    siteIds,
    boatId: await any("boats"),
    courseId: await any("courses"),
    seriesId: await any("trip_series"),
    orderId: await any("orders"),
    certificationId: await any("cards"),
    reviewedCardId: reviewedCard?.id,
    reviewedCardAt: reviewedCard && new Date(reviewedCard.reviewed_at),
    studentId: student?.person_id,
    studentTripId: student?.trip_id,
    gearItemId: await any("gear_items"),
    packageId: await any("dive_packages"),
    formId: await any("course_forms"),
    interestId: await any("interests"),
    reportId: await any("incident_reports"),
    blowoutId: await any("trip_blowouts"),
    blowoutDiverId: await any("trip_blowout_divers"),
    reservationId: await any("gear_reservations"),
    waiverRecordId: await any("waiver_records"),
    refusedPersonId: await first(
      db,
      sql.raw(`select x.person_id::text as v from waiver_records x where x.shop_id = '${shopId}'
           and x.medical_clearance_declined_at is not null and x.superseded_at is null
           order by ${seedOrder("waiver_records", "x", columns)} limit 1`),
    ),
    noteId: await any("internal_notes"),
    promoId: await any("deals"),
    checkoutId,
    checkoutBookingId,
    depositBookingId,
    gearTripId,
    seatsBelowLevel: seatsBelowLevel.rows.map((seat) => ({
      personId: seat.person_id,
      trip: { id: seat.trip_id, courseId: null, startsAt: new Date(seat.starts_at) },
    })),
    studentsNearFunDives: studentsNearFunDives.rows.map((seat) => ({
      personId: seat.person_id,
      departure: { id: seat.trip_id, startsAt: new Date(seat.starts_at) },
    })),
    messageId: await any("inbound_messages"),
    credentialId: await any("staff_credentials"),
    itemId: await any("pre_departure_checklist_items"),
    blockId: await any("crew_availability_blocks"),
    templateId: await any("waiver_templates"),
    toTripId: tripIds[1],
    toPersonId: personIds[1],
    email: person?.email ?? undefined,
    phone: person?.phone ?? undefined,
  };
  const aliases: Record<string, string> = {
    knownTripId: "tripId",
    expectedTripId: "tripId",
    fromTripId: "tripId",
    sourceTripId: "tripId",
    departureTripId: "tripId",
    leadBookingId: "bookingId",
    diverId: "personId",
    expectedPersonId: "personId",
    fromPersonId: "personId",
    recordId: "waiverRecordId",
    diveSiteId: "siteId",
    courseIds: "courseId",
    gearItemIds: "gearItemId",
    interestIds: "interestId",
    seatsLeftBehind: "bookingIds",
  };
  for (const [alias, name] of Object.entries(aliases)) {
    const value = ids[name];
    ids[alias] = alias.endsWith("Ids") && typeof value === "string" ? [value] : value;
  }
  return Object.fromEntries(Object.entries(ids).filter(([, value]) => value !== undefined));
}

async function ownerOf(db: AppDb, shop: Shop) {
  const owner = (
    await db.execute<{
      person_id: string;
      account_id: string | null;
    }>(sql`select p.id::text as person_id, ua.id::text as account_id
            from people p
            join person_roles r on r.person_id = p.id and r.role = 'owner'
            left join user_accounts ua on ua.person_id = p.id
           where p.shop_id = ${shop.id}
           order by p.id limit 1`)
  ).rows[0];
  if (!owner) throw new Error(`cross-shop fixture: shop ${shop.slug} has no owner`);
  return owner;
}

/** Who is calling: the shop's owner, and the plain values any caller supplies. */
async function callerIn(db: AppDb, shop: Shop): Promise<Record<string, unknown>> {
  const owner = await ownerOf(db, shop);
  const caller: Record<string, unknown> = {
    actorPersonId: owner.person_id,
    recordedByPersonId: owner.person_id,
    deletedByPersonId: owner.person_id,
    viewerPersonId: owner.person_id,
    staffPersonId: owner.person_id,
    createdByPersonId: owner.person_id,
    calledByPersonId: owner.person_id,
    sentByPersonId: owner.person_id,
    reviewedByPersonId: owner.person_id,
    issuedByPersonId: owner.person_id,
    releasedByPersonId: owner.person_id,
    byPersonId: owner.person_id,
    userAccountId: owner.account_id ?? undefined,
    now: nowDate(),
    asOf: nowDate(),
    windowStart: new Date(nowDate().getTime() - 400 * 86_400_000),
    windowEnd: new Date(nowDate().getTime() + 400 * 86_400_000),
    timeZone: shop.timezone,
    permission: "addDiver",
    limit: 50,
    pageSize: 50,
    buddyCreditCents: 0,
    note: "Swept",
    body: "Swept",
    reason: "Swept",
    title: "Swept",
    name: "Swept",
    fullName: "Swept",
    namePattern: "\\S",
    replacement: "Swept",
    label: "Swept",
    // Who is acting, where a write asks: the staff door is the less guarded one.
    actor: "staff",
    // A crew notice's kind of news.
    change: "assigned",
    currency: shop.currency ?? "usd",
    // A diver's texted keyword, as the inbound webhook hands it over.
    word: "CANCEL",
    receivedAt: nowDate(),
    providerMessageId: "SMswept",
    url: "https://example.com/swept",
    sentAt: nowDate(),
    // A shop-scoped link's kind: the dock board display is the one a shop holds.
    purpose: "dock_board",
    reviewedAt: nowDate(),
    todayLocal: calendarDateInTimezone(nowDate(), shop.timezone),
    locale: "es-ES",
    startsAt: new Date(nowDate().getTime() + 30 * 86_400_000),
    endsAt: new Date(nowDate().getTime() + 30 * 86_400_000 + 4 * 3_600_000),
    diveNumber: 1,
    capacity: 8,
    seatName: "Swept",
    sourceSizesChosen: true,
  };
  return Object.fromEntries(Object.entries(caller).filter(([, value]) => value !== undefined));
}

function callerOf(shop: Shop, values: Record<string, unknown>): Caller {
  return {
    shop,
    shopId: shop.id,
    staffId: text(values.actorPersonId),
    accountId: text(values.userAccountId),
    now: instance(values.now, Date),
    startsAt: instance(values.startsAt, Date),
    endsAt: instance(values.endsAt, Date),
  };
}

function shopAFrom(caller: Caller, targets: Record<string, unknown>): ShopA {
  const ids = z
    .record(z.enum(SHOP_A_IDS), z.string())
    .parse(Object.fromEntries(SHOP_A_IDS.map((name) => [name, targets[name]])));
  const list = (name: string) => instance(targets[name], Array).map(text);
  return {
    ...caller,
    ...ids,
    tripIds: list("tripIds"),
    bookingIds: list("bookingIds"),
    personIds: list("personIds"),
    siteIds: list("siteIds"),
  };
}

/** Rows the seeded demo shop has none of, so every filled name has a value of A's. */
async function addWhatTheSeedLacks(db: AppDb, a: Shop, picked: Record<string, unknown>) {
  const owner = await ownerOf(db, a);
  const tripId = pickedId(picked, "tripId");
  if (!tripId) throw new Error("cross-shop fixture: shop A has no trip");
  const report = await startIncidentReport(db, {
    shopId: a.id,
    tripId,
    actorPersonId: owner.person_id,
  });
  if (!report.ok) throw new Error(`cross-shop fixture: no incident report (${report.reason})`);
  const told = { id: report.reportId, shopId: a.id };
  await recordAlarmOutcome(db, told, owner.person_id, true);
  await claimAlarmText(db, told, owner.person_id);
  // A diver signed in to shop A: the session token is the sweep's `token`, so
  // every reader keyed by one is asked for shop A's session as shop B.
  const email = await first(
    db,
    sql`select email as v from people where shop_id = ${a.id} and email is not null
          and deleted_at is null and anonymized_at is null and merged_into_person_id is null
        order by id = ${pickedId(picked, "personId") ?? null} desc nulls last, email limit 1`,
  );
  const issued = email ? await issueDiverSignIn(db, { shopId: a.id, email }) : null;
  const session = issued ? await startDiverSession(db, { token: issued.token }) : null;
  if (!session) throw new Error("cross-shop fixture: no diver session in shop A");
  const held = await holdSend(db, {
    shopId: a.id,
    payload: { kind: "departure_note", tripId, body: "Meet at the dock at seven." },
    actorPersonId: owner.person_id,
  });
  const leaving = await holdSend(db, {
    shopId: a.id,
    payload: { kind: "departure_note", tripId, body: "The van leaves at six." },
    actorPersonId: owner.person_id,
  });
  await claimRow(db, a.id, leaving.id);
  const feed = await mintCapability(db, {
    purpose: "calendar_assignments",
    shopId: a.id,
    subjectId: text(owner.person_id),
  });
  const [deletion] = await db
    .insert(mediaDeletionAttempts)
    .values({ shopId: a.id, kind: "recap_photo", url: "https://media.example/swept.jpg" })
    .returning({ id: mediaDeletionAttempts.id });
  if (!deletion) throw new Error("cross-shop fixture: no queued media deletion in shop A");
  const packageId = pickedId(picked, "packageId");
  const orderId = pickedId(picked, "orderId");
  const personId = pickedId(picked, "personId");
  if (packageId && orderId && personId) {
    await grantPackageEntitlements(db, {
      shopId: a.id,
      packageId,
      personId,
      orderId,
      diveCount: 2,
      validUntil: null,
    });
  }
  const holdId = await holdReceiptsOnCancelledSeat(db, a, picked);
  await assignCourseCode(db, a, picked);
  await crewCourseInstructorsOnFunDives(db, a, owner.person_id);
  const emptied = await parkRefundOnEmptiedCheckout(db, a, picked);
  await db.transaction((tx) =>
    recordSeatChange(tx, {
      shopId: a.id,
      tripId: emptied.emptiedTripId,
      bookingId: emptied.emptiedBookingId,
      actorPersonId: owner.person_id,
      code: "booking_removed",
    }),
  );
  const handedBack = await reopenSeatHandedBack(db, a, picked);
  await spendDivesOnSeat(db, a, picked, handedBack.handedBackBookingId);
  return {
    ...emptied,
    ...handedBack,
    gearOnlyBookingId: await payForGearAlone(db, a, picked, owner.person_id),
    backOnTripId: await putTripBackOn(db, a),
    reopenedLeadBookingId: await reopenPartyLead(db, picked),
    token: session.token,
    sendId: held.id,
    claimedSendId: leaving.id,
    calendarFeedId: feed.id,
    mediaDeletionId: deletion.id,
    reportId: report.reportId,
    holdId,
    targetOwnerId: owner.person_id,
  };
}

async function putTripBackOn(db: AppDb, a: Shop): Promise<string> {
  const tripId = await first(
    db,
    sql`select t.id::text as v from trips t
         where t.shop_id = ${a.id} and t.status = 'scheduled' and t.deleted_at is null
           and not t.conditions_hold and not t.is_rehearsal and t.starts_at > ${nowDate()}
           and exists (select 1 from bookings b where b.trip_id = t.id and b.status = 'booked')
         order by t.starts_at, t.title limit 1`,
  );
  if (!tripId) throw new Error("cross-shop fixture: no booked departure to put back on");
  await db
    .update(tripsWithDeleted)
    .set({ backOnUntoldAt: nowDate() })
    .where(and(eq(tripsWithDeleted.id, tripId), eq(tripsWithDeleted.shopId, a.id)));
  return tripId;
}

async function holdReceiptsOnCancelledSeat(
  db: AppDb,
  a: Shop,
  picked: Record<string, unknown>,
): Promise<string> {
  const hold = {
    shopId: a.id,
    bookingId: text(picked.bookingId),
    kind: "refund" as const,
    amountCents: FILLED_NUMBER,
    errorMessage: SETTLEMENT_ON_CANCELLED_SEAT,
  };
  const [byCheckout] = await db
    .insert(paymentOperationIntents)
    .values([
      { ...hold, checkoutId: text(picked.checkoutId), stripeObjectId: "py_swept_checkout" },
      { ...hold, orderId: text(picked.orderId), stripeObjectId: "py_swept_order" },
      {
        ...hold,
        errorMessage: SETTLEMENT_SOURCE_MISMATCH,
        orderId: text(picked.orderId),
        stripeObjectId: "py_swept_mismatch",
      },
    ])
    .returning({ id: paymentOperationIntents.id });
  if (!byCheckout) throw new Error("cross-shop fixture: no held receipt in shop A");
  return byCheckout.id;
}

async function unpaidSeat(db: AppDb, a: Shop, picked: Record<string, unknown>) {
  const pickedIds = instance(picked.bookingIds, Array).map(text);
  const [seat] = await db
    .select({ id: bookings.id, tripId: bookings.tripId, personId: bookings.personId })
    .from(bookings)
    .leftJoin(bookingPayments, eq(bookingPayments.bookingId, bookings.id))
    .where(
      and(
        eq(bookings.shopId, a.id),
        eq(bookings.status, "booked"),
        isNull(bookingPayments.bookingId),
        notInArray(bookings.id, [...pickedIds, text(picked.bookingId)]),
      ),
    )
    .orderBy(bookings.createdAt, bookings.id)
    .limit(1);
  if (!seat) throw new Error("cross-shop fixture: no unpaid seat left in shop A");
  return seat;
}

async function spendDivesOnSeat(
  db: AppDb,
  a: Shop,
  picked: Record<string, unknown>,
  bookingId: string,
): Promise<void> {
  const [seat] = await db
    .select({ personId: bookings.personId, plannedDives: tripsWithDeleted.plannedDives })
    .from(bookings)
    .innerJoin(includingDeleted(tripsWithDeleted), eq(tripsWithDeleted.id, bookings.tripId))
    .where(eq(bookings.id, bookingId));
  if (!seat) throw new Error("cross-shop fixture: no seat to spend dives on in shop A");
  const spent = {
    shopId: a.id,
    packageId: text(picked.packageId),
    orderId: text(picked.orderId),
    personId: seat.personId,
    bookingId,
    consumedAt: nowDate(),
  };
  await db
    .insert(divePackageEntitlements)
    .values(Array.from({ length: seat.plannedDives }, () => spent));
}

async function payForGearAlone(
  db: AppDb,
  a: Shop,
  picked: Record<string, unknown>,
  createdByPersonId: string,
): Promise<string> {
  const seat = await unpaidSeat(db, a, picked);
  const invoice = { shopId: a.id, description: "Rental gear", currency: "usd" as const };
  const [order] = await db
    .insert(orders)
    .values({
      ...invoice,
      bookingId: seat.id,
      personId: seat.personId,
      createdByPersonId,
      status: "paid",
      paidAt: nowDate(),
      totalCents: FILLED_NUMBER,
      amountPaidCents: FILLED_NUMBER,
      stripeAccountId: "acct_swept_gear",
      stripeCustomerId: "cus_swept_gear",
      stripeInvoiceId: "in_swept_gear",
    })
    .returning({ id: orders.id });
  if (!order) throw new Error("cross-shop fixture: no gear invoice in shop A");
  await db.insert(orderLineItems).values({
    shopId: a.id,
    orderId: order.id,
    kind: "rental",
    description: "Rental gear",
    quantity: 1,
    unitAmountCents: FILLED_NUMBER,
  });
  await setBookingPayment(db, {
    shopId: a.id,
    bookingId: seat.id,
    status: "deposit_paid",
    amountCents: FILLED_NUMBER,
    currency: "usd",
    provider: "stripe",
    providerRef: "in_swept_gear",
    operation: "order_settled",
  });
  return seat.id;
}

async function parkRefundOnEmptiedCheckout(db: AppDb, a: Shop, picked: Record<string, unknown>) {
  const seat = await unpaidSeat(db, a, picked);
  const sessionId = "cs_swept_emptied";
  await setBookingPayment(db, {
    shopId: a.id,
    bookingId: seat.id,
    status: "paid",
    amountCents: FILLED_NUMBER,
    currency: "usd",
    provider: "stripe",
    providerRef: sessionId,
  });
  const checkoutId = await first(
    db,
    sql`update booking_checkouts set refunded_cents = ${FILLED_NUMBER}
          where stripe_session_id = ${sessionId} returning id::text as v`,
  );
  if (!checkoutId) throw new Error("cross-shop fixture: no emptied checkout in shop A");
  const [parked] = await db
    .insert(paymentOperationIntents)
    .values({
      shopId: a.id,
      checkoutId,
      kind: "refund",
      amountCents: FILLED_NUMBER,
      errorMessage: `unattributed_refund:${FILLED_NUMBER}`,
      stripeObjectId: "ch_swept_emptied",
    })
    .returning({ id: paymentOperationIntents.id });
  if (!parked) throw new Error("cross-shop fixture: no parked refund in shop A");
  await db
    .update(bookings)
    .set({ pendingCheckoutIntentId: parked.id })
    .where(eq(bookings.id, seat.id));
  return {
    emptiedBookingId: seat.id,
    emptiedTripId: seat.tripId,
    emptiedCheckoutId: checkoutId,
    parkedRefundId: parked.id,
  };
}

async function reopenSeatHandedBack(db: AppDb, a: Shop, picked: Record<string, unknown>) {
  const { id: handedBackBookingId } = await unpaidSeat(db, a, picked);
  const seat = { shopId: a.id, bookingId: handedBackBookingId, currency: "usd" as const };
  const sessionId = "cs_swept_handed_back";
  await setBookingPayment(db, {
    ...seat,
    status: "paid",
    amountCents: FILLED_NUMBER,
    provider: "stripe",
    providerRef: sessionId,
  });
  await setSeatSource(db, {
    ...seat,
    status: "refunded",
    source: { from: "decision" },
  });
  await db
    .update(bookings)
    .set({ rebookedAt: nowDate() })
    .where(eq(bookings.id, handedBackBookingId));
  const handedBackCheckoutId = await first(
    db,
    sql`select id::text as v from booking_checkouts where stripe_session_id = ${sessionId}`,
  );
  if (!handedBackCheckoutId) throw new Error("cross-shop fixture: no checkout handed back");
  await db.insert(paymentOperationIntents).values({
    shopId: a.id,
    checkoutId: handedBackCheckoutId,
    kind: "refund",
    amountCents: FILLED_NUMBER,
    errorMessage: REFUND_FAILURE_ATTRIBUTION,
    stripeObjectId: "re_swept_came_back",
  });
  return { handedBackBookingId, handedBackCheckoutId };
}

async function crewCourseInstructorsOnFunDives(db: AppDb, a: Shop, assignerId: string) {
  await db
    .update(tripAssignments)
    .set({ assignedByPersonId: assignerId })
    .where(and(eq(tripAssignments.shopId, a.id), ne(tripAssignments.personId, assignerId)));
  await db.execute(sql`insert into trip_assignments (shop_id, trip_id, person_id, assigned_by_person_id)
    select distinct c.shop_id, t.id, i.person_id, ${assignerId}::uuid
      from trips c
      join trip_assignments i on i.trip_id = c.id
      join person_roles r on r.person_id = i.person_id and r.role = 'instructor'
      join trips t on t.shop_id = c.shop_id and t.course_id is null and t.status = 'scheduled'
        and t.starts_at between c.starts_at - interval '14 days' and c.ends_at
     where c.shop_id = ${a.id} and c.course_id is not null
    on conflict do nothing`);
}

async function assignCourseCode(db: AppDb, a: Shop, picked: Record<string, unknown>) {
  await db.insert(courseElearningCodes).values({
    shopId: a.id,
    courseId: text(picked.courseId),
    bookingId: text(picked.bookingId),
    code: "SWEPT-ELEARNING",
    assignedAt: nowDate(),
  });
}

async function reopenPartyLead(db: AppDb, picked: Record<string, unknown>): Promise<string> {
  const [leadId, memberId] = instance(picked.bookingIds, Array).map(text);
  if (!leadId || !memberId) {
    throw new Error("cross-shop fixture: no two seats to make a party of");
  }
  await db.update(bookings).set({ seatReopenedAt: nowDate() }).where(eq(bookings.id, leadId));
  await db.update(bookings).set({ partyLeadBookingId: leadId }).where(eq(bookings.id, memberId));
  return leadId;
}

export async function buildTwoShops(db: AppDb): Promise<TwoShops> {
  const a = await getShopBySlug(db, "blue-mantis");
  if (!a) throw new Error('cross-shop fixture: seeded demo shop "blue-mantis" missing');
  const { slug } = await createDemoShop(db, { shape: "lean", slug: "cross-shop-b" });
  const b = await getShopBySlug(db, slug);
  if (!b) throw new Error("cross-shop fixture: shop B was not minted");
  const { columns, primaryKeys, foreignKeys } = await readCatalog(db);
  const picked = await targetsIn(db, a.id, columns);
  const signedIn = await addWhatTheSeedLacks(db, a, picked);

  const owned = ownershipPredicates(a.id, columns, foreignKeys);
  const markers = await writeMarkers(db, owned, columns);
  const query = fingerprintQuery(owned);
  const linkQuery = crossLinkQuery(
    owned,
    ownershipPredicates(b.id, columns, foreignKeys),
    foreignKeys,
  );
  const read = async (executor: AppDb) =>
    new Map(
      (await executor.execute<{ t: string; h: string }>(query)).rows.map((row) => [row.t, row.h]),
    );
  const readLinks = async (executor: AppDb) =>
    new Map(
      linkQuery
        ? (await executor.execute<{ l: string; n: number }>(linkQuery)).rows.map((row) => [
            row.l,
            row.n,
          ])
        : [],
    );
  const targets = { ...picked, ...signedIn };
  const valuesB = { ...targets, ...(await callerIn(db, b)) };
  const valuesA = { ...targets, ...(await callerIn(db, a)) };
  const callerA = callerOf(a, valuesA);
  const callerB = callerOf(b, valuesB);
  const shopA = shopAFrom(callerA, targets);

  const settledAt = async (settled: AppDb): Promise<TwoShops> => {
    const ids = await collectIds(settled, owned, columns, primaryKeys);
    const baseline = await read(settled);
    const locks = rowLockQuery(
      new Map([...owned].filter(([table]) => baseline.get(table) !== NO_ROWS)),
    );
    const linkBaseline = await readLinks(settled);
    return {
      a,
      b,
      callerA,
      callerB,
      shopA,
      fingerprint: { ids },
      markers,
      ownedTables: owned.size,
      asB: { shop: b, values: valuesB },
      asA: { shop: a, values: valuesA },
      async writeCount(executor) {
        const counted = (
          await executor.execute<{ n: string | number }>(
            sql`select coalesce(sum(n_tup_ins + n_tup_upd + n_tup_del), 0) as n from pg_stat_xact_user_tables`,
          )
        ).rows;
        return Number(counted[0]?.n ?? 0);
      },
      async changedTables(executor) {
        const now = await read(executor);
        return [...baseline].filter(([table, hash]) => now.get(table) !== hash).map(([t]) => t);
      },
      async crossLinks(executor) {
        const now = await readLinks(executor);
        return [...now].filter(([link, n]) => n > (linkBaseline.get(link) ?? 0)).map(([l]) => l);
      },
      watchedLinks: linkBaseline.size,
      async locksHeld(executor) {
        const [row] = (await executor.execute<{ rows: string; named: string | null }>(locks)).rows;
        return { rows: row?.rows ?? "", named: row?.named ?? "" };
      },
      rebased: settledAt,
    };
  };
  return settledAt(db);
}

/** Every parameter name the sweep fills; the sweep test checks each has a value. */
export const FILLABLE_NAMES: ReadonlySet<string> = new Set([
  "permission",
  "tripId",
  "tripIds",
  "bookingId",
  "bookingIds",
  "personId",
  "personIds",
  "siteId",
  "siteIds",
  "boatId",
  "courseId",
  "seriesId",
  "orderId",
  "certificationId",
  "gearItemId",
  "packageId",
  "formId",
  "interestId",
  "reportId",
  "blowoutId",
  "blowoutDiverId",
  "reservationId",
  "waiverRecordId",
  "recordId",
  "templateId",
  "sendId",
  "toTripId",
  "toPersonId",
  "fromPersonId",
  "email",
  "phone",
  "token",
  "knownTripId",
  "expectedTripId",
  "fromTripId",
  "sourceTripId",
  "departureTripId",
  "leadBookingId",
  "diverId",
  "expectedPersonId",
  "diveSiteId",
  "courseIds",
  "gearItemIds",
  "interestIds",
  "actorPersonId",
  "recordedByPersonId",
  "deletedByPersonId",
  "viewerPersonId",
  "staffPersonId",
  "createdByPersonId",
  "calledByPersonId",
  "sentByPersonId",
  "userAccountId",
  "now",
  "asOf",
  "timeZone",
  "limit",
  "pageSize",
  "buddyCreditCents",
  "note",
  "body",
  "reason",
  "title",
  "name",
  "fullName",
  "namePattern",
  "replacement",
  "label",
  "actor",
  "change",
  "currency",
  "word",
  "receivedAt",
  "providerMessageId",
  "url",
  "sentAt",
  "purpose",
  "noteId",
  "promoId",
  "checkoutId",
  "reviewedAt",
  "todayLocal",
  "locale",
  "startsAt",
  "endsAt",
  "messageId",
  "credentialId",
  "itemId",
  "blockId",
  "reviewedByPersonId",
  "issuedByPersonId",
  "releasedByPersonId",
  "byPersonId",
  "diveNumber",
  "capacity",
  "seatName",
  "sourceSizesChosen",
  "seatsLeftBehind",
  "holdId",
]);
