import { and, count, eq, gte, isNull, lt, sql } from "drizzle-orm";
import type { DbExecutor } from "@/db/client";
import { demoEntries, type SetupRequest, setupRequests } from "@/db/schema/index";
import type { DemoRoleId } from "@/lib/demo/demo-roles";
import type { PricingPlan } from "@/lib/money/billing/pricing-plans";
import type { SourceCount } from "@/lib/reports/founder-metrics";
import type { FunnelSource } from "@/lib/reports/funnel";
import type { SetupRequestInput } from "@/lib/shop-setup/setup-requests";
import { nowDate } from "@/lib/time/clock";

/**
 * The funnel's two committed conversions, as rows DiveDay owns (ADR
 * 20261007-founder-metrics): somebody entered the live demo, and somebody asked
 * to be set up. Both are also analytics events; these rows are what the
 * founder digest counts, because an event in a vendor's dashboard is a number
 * nobody reads on a Monday.
 */

export type FunnelRange = { startsAt: Date; endsAt: Date };

/** Record one demo entry. Called from `announceDemoEntry`, after the mint succeeded. */
export async function recordDemoEntry(
  db: DbExecutor,
  input: { source: FunnelSource | "unknown"; role: DemoRoleId; at?: Date },
): Promise<void> {
  await db
    .insert(demoEntries)
    .values({ source: input.source, role: input.role, enteredAt: input.at ?? nowDate() });
}

/** Demo entries in `[startsAt, endsAt)`, by source. */
export async function countDemoEntriesBySource(
  db: DbExecutor,
  range: FunnelRange,
): Promise<SourceCount[]> {
  return db
    .select({ source: demoEntries.source, count: count() })
    .from(demoEntries)
    .where(and(gte(demoEntries.enteredAt, range.startsAt), lt(demoEntries.enteredAt, range.endsAt)))
    .groupBy(demoEntries.source);
}

/** Store one set-up request, exactly as the form validated it. */
export async function recordSetupRequest(
  db: DbExecutor,
  input: Omit<SetupRequestInput, "currentSystemGuide" | "runsShore" | "runsPool"> & {
    currentSystemGuide?: string | null;
    runsShore?: boolean;
    runsPool?: boolean;
    receiptPending?: boolean;
    source: FunnelSource | "unknown";
    locale: string;
    /** The configured plan shown when the request was submitted. */
    pricingPlan?: PricingPlan | null;
    at?: Date;
  },
): Promise<SetupRequest> {
  const [row] = await db
    .insert(setupRequests)
    .values({
      shopName: input.shopName,
      region: input.region,
      runsBoat: input.runsBoat,
      runsShore: input.runsShore ?? false,
      runsPool: input.runsPool ?? false,
      // An unanswered optional tool is stored without inventing an answer.
      currentSystem: input.currentSystem ?? "",
      currentSystemGuide: input.currentSystemGuide ?? null,
      contactName: input.contactName,
      email: input.email,
      phone: input.phone,
      source: input.source,
      locale: input.locale,
      receiptStatus: input.receiptPending ? "pending" : null,
      pricingPlan: input.pricingPlan ?? null,
      createdAt: input.at ?? nowDate(),
    })
    .returning();
  if (!row) throw new Error("recordSetupRequest: insert returned no row");
  return row;
}

/**
 * Set-up requests stored at or after `since`. The global cap's count
 * (`SETUP_REQUESTS_PER_HOUR`), read on `setup_requests_created_idx`.
 */
export async function countSetupRequestsSince(db: DbExecutor, since: Date): Promise<number> {
  const [row] = await db
    .select({ count: count() })
    .from(setupRequests)
    .where(gte(setupRequests.createdAt, since));
  return row?.count ?? 0;
}

/** The onboarding mail for this request left. */
export async function markSetupRequestNotified(
  db: DbExecutor,
  id: string,
  at: Date = nowDate(),
): Promise<void> {
  await db.update(setupRequests).set({ notifiedAt: at }).where(eq(setupRequests.id, id));
}

/** Set-up requests in `[startsAt, endsAt)`, by source. */
export async function countSetupRequestsBySource(
  db: DbExecutor,
  range: FunnelRange,
): Promise<SourceCount[]> {
  return db
    .select({ source: setupRequests.source, count: count() })
    .from(setupRequests)
    .where(
      and(gte(setupRequests.createdAt, range.startsAt), lt(setupRequests.createdAt, range.endsAt)),
    )
    .groupBy(setupRequests.source);
}

/**
 * Set-up requests in the range whose onboarding mail never left. The digest
 * names the number so a lead the mail lost is found on Monday, not never.
 */
export async function countUnnotifiedSetupRequests(
  db: DbExecutor,
  range: FunnelRange,
): Promise<number> {
  const [row] = await db
    .select({ count: count() })
    .from(setupRequests)
    .where(
      and(
        gte(setupRequests.createdAt, range.startsAt),
        lt(setupRequests.createdAt, range.endsAt),
        isNull(setupRequests.notifiedAt),
      ),
    );
  return row?.count ?? 0;
}

/**
 * **Erase every set-up request a person sent**, by the address they gave
 * (ADR 20261007-setup-request-form). The table belongs to no shop, so no
 * shop's erasure reaches it: this is the one way its rows leave, run when
 * someone asks DiveDay to forget them. Matched case-insensitively, because the
 * form stores the address lowered and a request to forget may not be. Returns
 * how many rows went, so the reply to the person can say so.
 */
export async function deleteSetupRequestsByEmail(db: DbExecutor, email: string): Promise<number> {
  const address = email.trim().toLowerCase();
  if (!address) return 0;
  const gone = await db
    .delete(setupRequests)
    .where(eq(sql`lower(${setupRequests.email})`, address))
    .returning({ id: setupRequests.id });
  return gone.length;
}

/**
 * The same erasure by phone number, for a person who gave one and asks by it.
 * The form stores the number as typed and no country, so both sides are
 * compared by their digits alone, and one side may carry a calling code (one
 * to three digits) the other left off: "305 555 0100" and "+1 (305) 555-0100"
 * are one number. A fragment under seven digits matches nothing.
 */
export async function deleteSetupRequestsByPhone(db: DbExecutor, phone: string): Promise<number> {
  const digits = phone.replace(/\D/g, "");
  if (digits.length < MIN_PHONE_DIGITS) return 0;
  const stored = sql`regexp_replace(${setupRequests.phone}, '[^0-9]', '', 'g')`;
  const gone = await db
    .delete(setupRequests)
    .where(
      sql`${stored} = ${digits}
        or (length(${stored}) - ${digits.length} between 1 and 3 and right(${stored}, ${digits.length}) = ${digits})
        or (${digits.length} - length(${stored}) between 1 and 3 and length(${stored}) >= ${MIN_PHONE_DIGITS} and right(${digits}, length(${stored})) = ${stored})`,
    )
    .returning({ id: setupRequests.id });
  return gone.length;
}

const MIN_PHONE_DIGITS = 7;
