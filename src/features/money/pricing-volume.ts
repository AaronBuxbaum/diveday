import {
  type AnyColumn,
  and,
  asc,
  desc,
  eq,
  gte,
  isNotNull,
  isNull,
  lt,
  min,
  or,
} from "drizzle-orm";
import type { AppDb, DbExecutor } from "@/db/client";
import { getShopCurrency } from "@/db/money/stripe-accounts";
import { fareCheckouts } from "@/db/schema";
import {
  collectionEntries,
  pricingVolumeStatements,
  shopSubscriptions,
  shops,
} from "@/db/schema/index";
import { realShop } from "@/features/reports/founder-metrics";
import type { PlanTerms } from "@/lib/money/billing/pricing-plans";
import { percentFeeCents } from "@/lib/money/billing/pricing-plans";
import type { ShopCurrency } from "@/lib/money/money";
import {
  addMonths,
  compareMonths,
  type MonthRef,
  monthKey,
  parseMonthKey,
} from "@/lib/time/calendar";
import { nowDate } from "@/lib/time/clock";
import { shopMonthBounds, utcToWallTime } from "@/lib/time/zoned";

export type PricingStatement = typeof pricingVolumeStatements.$inferSelect;

type InstantRange = { from: Date; to: Date };

const earlierOf = (a: Date, b: Date) => new Date(Math.min(a.getTime(), b.getTime()));
const laterOf = (a: Date, b: Date) => new Date(Math.max(a.getTime(), b.getTime()));

export function statementCoverage(
  month: MonthRef,
  timeZone: string,
  previous?: Pick<PricingStatement, "month" | "coversTo">,
): InstantRange {
  const bounds = shopMonthBounds(month, timeZone);
  if (!previous) return bounds;
  const followsDirectly = previous.month === statementMonth(addMonths(month, -1));
  return {
    from: followsDirectly ? previous.coversTo : laterOf(previous.coversTo, bounds.from),
    to: bounds.to,
  };
}

export function billableWindow(
  coverage: InstantRange,
  freeUntil: Date | null,
  endedAt?: Date | null,
): InstantRange {
  const to = endedAt ? earlierOf(endedAt, coverage.to) : coverage.to;
  const from = freeUntil ? laterOf(freeUntil, coverage.from) : coverage.from;
  return { from: earlierOf(from, to), to };
}

const MAX_COLLECTION_ENTRIES_PER_CLOSE = 50_000;

async function entriesBefore(db: DbExecutor, shopId: string, currency: ShopCurrency, to: Date) {
  const rows = await db
    .select()
    .from(collectionEntries)
    .where(
      and(
        eq(collectionEntries.shopId, shopId),
        eq(collectionEntries.currency, currency),
        lt(collectionEntries.recordedAt, to),
      ),
    )
    .orderBy(asc(collectionEntries.id))
    .limit(MAX_COLLECTION_ENTRIES_PER_CLOSE + 1);
  if (rows.length > MAX_COLLECTION_ENTRIES_PER_CLOSE) throw new Error("pricing_close_entry_limit");
  return rows;
}

type Entry = typeof collectionEntries.$inferSelect;
function lotReturned(entries: Entry[], id: number): number {
  const reversals = entries.filter(
    (entry) => entry.reversesEntryId === id && entry.amountCents < 0,
  );
  const restored = entries.filter(
    (entry) =>
      entry.amountCents > 0 && reversals.some((reversal) => entry.reversesEntryId === reversal.id),
  );
  return (
    -reversals.reduce((sum, entry) => sum + entry.amountCents, 0) -
    restored.reduce((sum, entry) => sum + entry.amountCents, 0)
  );
}
function collectionLots(
  entries: Entry[],
  from: Date | null,
  to: Date,
): Array<{ entryId: number; amountCents: number }> {
  return entries
    .filter(
      (entry) =>
        entry.amountCents > 0 &&
        entry.reversesEntryId === null &&
        (from === null || entry.recordedAt >= from) &&
        entry.recordedAt < to,
    )
    .map((entry) => ({
      entryId: entry.id,
      amountCents: Math.max(0, entry.amountCents - lotReturned(entries, entry.id)),
    }));
}

/** Native-currency collections actually recorded received, after same-month reversals. */
export async function processedVolumeCents(
  db: DbExecutor,
  {
    shopId,
    month,
    timeZone,
    freeUntil = null,
    endedAt = null,
    currency,
  }: {
    shopId: string;
    month: MonthRef;
    timeZone: string;
    freeUntil?: Date | null;
    endedAt?: Date | null;
    currency?: ShopCurrency;
  },
): Promise<number> {
  const ownCurrency = currency ?? (await getShopCurrency(db, shopId));
  const [previous] = await db
    .select({ month: pricingVolumeStatements.month, coversTo: pricingVolumeStatements.coversTo })
    .from(pricingVolumeStatements)
    .where(
      and(
        eq(pricingVolumeStatements.shopId, shopId),
        eq(pricingVolumeStatements.currency, ownCurrency),
        lt(pricingVolumeStatements.month, statementMonth(month)),
      ),
    )
    .orderBy(desc(pricingVolumeStatements.month))
    .limit(1);
  const window = billableWindow(statementCoverage(month, timeZone, previous), freeUntil, endedAt);
  if (window.from >= window.to) return 0;
  return collectionLots(
    await entriesBefore(db, shopId, ownCurrency, window.to),
    window.from,
    window.to,
  ).reduce((sum, lot) => sum + lot.amountCents, 0);
}

function stampedAfterFreeTime(column: AnyColumn, freeUntil: Date | null) {
  return freeUntil ? gte(column, freeUntil) : isNotNull(column);
}

/** A visible hold, not a guessed zero-dollar receipt. */
export async function hasIncompleteCollectionEvidence(
  db: DbExecutor,
  shopId: string,
  currency: ShopCurrency,
  freeUntil: Date | null = null,
): Promise<boolean> {
  const [row] = await db
    .select({ id: fareCheckouts.id })
    .from(fareCheckouts)
    .where(
      and(
        eq(fareCheckouts.shopId, shopId),
        eq(fareCheckouts.currency, currency),
        or(
          and(
            eq(fareCheckouts.status, "completed"),
            stampedAfterFreeTime(fareCheckouts.completedAt, freeUntil),
          ),
          stampedAfterFreeTime(fareCheckouts.paidAfterCloseAt, freeUntil),
        ),
        or(
          eq(fareCheckouts.collectionNeedsReview, true),
          isNull(fareCheckouts.settledTotalCents),
          and(eq(fareCheckouts.taxEnabled, true), isNull(fareCheckouts.taxCents)),
        ),
      ),
    )
    .limit(1);
  return Boolean(row);
}

export async function collectionCurrencies(
  db: DbExecutor,
  shopId: string,
): Promise<ShopCurrency[]> {
  const rows = await db
    .selectDistinct({ currency: collectionEntries.currency })
    .from(collectionEntries)
    .where(eq(collectionEntries.shopId, shopId));
  // A receipt without a lot still needs a visible hold, including after a
  // shop changes its default currency before settlement evidence arrives.
  const receipts = await db
    .selectDistinct({ currency: fareCheckouts.currency })
    .from(fareCheckouts)
    .where(
      and(
        eq(fareCheckouts.shopId, shopId),
        or(eq(fareCheckouts.status, "completed"), isNotNull(fareCheckouts.paidAfterCloseAt)),
      ),
    );
  return [
    ...new Set([
      await getShopCurrency(db, shopId),
      ...rows.map((row) => row.currency),
      ...receipts.map((row) => row.currency),
    ]),
  ].sort();
}

/** Bounded new accounting progresses independently of recent provider retries. */
export async function pricingMonthsToClose(
  db: DbExecutor,
  shopId: string,
  currency: ShopCurrency,
  last: MonthRef,
  timeZone: string,
): Promise<MonthRef[]> {
  const where = and(
    eq(pricingVolumeStatements.shopId, shopId),
    eq(pricingVolumeStatements.currency, currency),
  );
  const retries = await db
    .select({ month: pricingVolumeStatements.month })
    .from(pricingVolumeStatements)
    .where(and(where, isNull(pricingVolumeStatements.reportedAt)))
    .orderBy(desc(pricingVolumeStatements.month))
    .limit(8);
  const [latest] = await db
    .select({ month: pricingVolumeStatements.month })
    .from(pricingVolumeStatements)
    .where(where)
    .orderBy(desc(pricingVolumeStatements.month))
    .limit(1);
  const latestMonth = parseMonthKey(latest?.month.slice(0, 7));
  let start = latestMonth ? addMonths(latestMonth, 1) : last;
  if (!latest) {
    const [first] = await db
      .select({ at: min(collectionEntries.recordedAt) })
      .from(collectionEntries)
      .where(and(eq(collectionEntries.shopId, shopId), eq(collectionEntries.currency, currency)));
    const receiptWhere = and(
      eq(fareCheckouts.shopId, shopId),
      eq(fareCheckouts.currency, currency),
    );
    const [completed] = await db
      .select({ at: min(fareCheckouts.completedAt) })
      .from(fareCheckouts)
      .where(
        and(
          receiptWhere,
          eq(fareCheckouts.status, "completed"),
          isNotNull(fareCheckouts.completedAt),
        ),
      );
    const [late] = await db
      .select({ at: min(fareCheckouts.paidAfterCloseAt) })
      .from(fareCheckouts)
      .where(and(receiptWhere, isNotNull(fareCheckouts.paidAfterCloseAt)));
    const dates = [first?.at, completed?.at, late?.at].filter(
      (at): at is Date => at instanceof Date,
    );
    if (dates.length) {
      const wall = utcToWallTime(new Date(Math.min(...dates.map((at) => at.getTime()))), timeZone);
      start = { year: wall.year, month: wall.month };
    }
  }
  const months = retries
    .map((row) => parseMonthKey(row.month.slice(0, 7)))
    .filter((month): month is MonthRef => month !== null && compareMonths(month, last) <= 0);
  for (
    let month = start;
    compareMonths(month, last) <= 0 && months.length < 24;
    month = addMonths(month, 1)
  )
    months.push(month);
  if (months.length === 0 && latestMonth && compareMonths(latestMonth, last) === 0)
    months.push(last);
  return months.sort(compareMonths);
}

export function meterIdentifier(shopId: string, month: MonthRef, currency: ShopCurrency): string {
  return `diveday-fee-${shopId}-${monthKey(month)}-${currency}`;
}
function statementMonth(month: MonthRef): string {
  return `${monthKey(month)}-01`;
}

function heldCheckoutsIn(
  tx: DbExecutor,
  shopId: string,
  currency: ShopCurrency,
  window: { from: Date; to: Date },
) {
  return tx
    .select({ id: fareCheckouts.id })
    .from(fareCheckouts)
    .where(
      and(
        eq(fareCheckouts.shopId, shopId),
        eq(fareCheckouts.currency, currency),
        or(
          and(
            eq(fareCheckouts.status, "completed"),
            gte(fareCheckouts.completedAt, window.from),
            lt(fareCheckouts.completedAt, window.to),
          ),
          and(
            gte(fareCheckouts.paidAfterCloseAt, window.from),
            lt(fareCheckouts.paidAfterCloseAt, window.to),
          ),
        ),
        or(
          eq(fareCheckouts.collectionNeedsReview, true),
          and(eq(fareCheckouts.status, "completed"), isNull(fareCheckouts.settledTotalCents)),
          and(eq(fareCheckouts.taxEnabled, true), isNull(fareCheckouts.taxCents)),
        ),
      ),
    )
    .orderBy(asc(fareCheckouts.id));
}

/** What earlier statements' collections have since returned and not yet credited. */
function lateCredits(
  earlier: PricingStatement[],
  entries: Awaited<ReturnType<typeof entriesBefore>>,
): PricingStatement["credits"] {
  const credits: PricingStatement["credits"] = [];
  for (const original of earlier) {
    let cumulativeReturned = 0;
    for (const lot of original.collections) {
      const totalReturned = lotReturned(entries, lot.entryId);
      const positive = entries.find((entry) => entry.id === lot.entryId);
      // The lot's allocation already netted same-month refunds. Only the
      // amount returned after that net balance can produce a late credit.
      const returnedBefore = positive ? positive.amountCents - lot.amountCents : 0;
      cumulativeReturned += Math.min(lot.amountCents, totalReturned - returnedBefore);
    }
    const credited = earlier
      .flatMap((statement) => statement.credits)
      .filter((credit) => credit.statementId === original.id);
    const alreadyBasis = credited.reduce((sum, credit) => sum + credit.basisCents, 0);
    const alreadyFee = credited.reduce((sum, credit) => sum + credit.feeCents, 0);
    const basisCents = cumulativeReturned - alreadyBasis;
    const feeCents =
      original.grossFeeCents -
      percentFeeCents(
        Math.max(0, original.volumeCents - cumulativeReturned),
        original.basisPoints,
      ) -
      alreadyFee;
    if (basisCents !== 0 || feeCents !== 0)
      credits.push({ statementId: original.id, basisCents, feeCents });
  }
  return credits;
}

/**
 * One immutable statement per shop, month and currency. The shop row serializes
 * all closes, not only two closes of the same month. Credits are fee amounts
 * computed at the original statement's rate and rounding, never old volume
 * repriced at today's rate. A linked reversal cannot refund a free collection.
 */
export async function closePricingMonth(
  db: AppDb,
  input: {
    shopId: string;
    month: MonthRef;
    timeZone: string;
    terms: PlanTerms;
    freeUntil: Date | null;
    endedAt?: Date | null;
    currency?: ShopCurrency;
    now?: Date;
  },
): Promise<PricingStatement> {
  const month = statementMonth(input.month);
  const currency = input.currency ?? (await getShopCurrency(db, input.shopId));
  return db.transaction(async (tx) => {
    const [shop] = await tx
      .select({ id: shops.id })
      .from(shops)
      .where(eq(shops.id, input.shopId))
      .for("no key update");
    if (!shop) throw new Error("pricing_close_shop_missing");
    const existing = await getPricingStatement(tx, input.shopId, month, currency);
    if (existing) return existing;
    const earlier = await tx
      .select()
      .from(pricingVolumeStatements)
      .where(
        and(
          eq(pricingVolumeStatements.shopId, input.shopId),
          eq(pricingVolumeStatements.currency, currency),
        ),
      )
      .orderBy(desc(pricingVolumeStatements.month));
    // mutation-ok: a statement for this very month was returned above
    if (earlier.some((statement) => statement.month > month))
      throw new Error("pricing_close_out_of_order");
    const coverage = statementCoverage(input.month, input.timeZone, earlier[0]);
    const { now = nowDate() } = input;
    if (coverage.to > now) throw new Error("pricing_close_month_not_finished");
    const window = billableWindow(coverage, input.freeUntil, input.endedAt);
    const held = await heldCheckoutsIn(tx, input.shopId, currency, window);
    const entries = await entriesBefore(tx, input.shopId, currency, coverage.to);
    const alreadyCovered = (at: Date) =>
      earlier.some((statement) => at >= statement.coversFrom && at < statement.coversTo);
    if (
      entries.some((entry) => {
        if (
          entry.amountCents <= 0 ||
          entry.reversesEntryId !== null ||
          entry.recordedAt >= coverage.from ||
          entry.recordedAt < (input.freeUntil ?? new Date(0)) ||
          (input.endedAt && entry.recordedAt >= input.endedAt)
        )
          return false;
        return !alreadyCovered(entry.recordedAt);
      })
    )
      throw new Error("pricing_close_missing_earlier_month");
    const billed = new Set(
      earlier.flatMap((statement) => statement.collections.map((lot) => lot.entryId)),
    );
    const heldEarlier = new Set(earlier.flatMap((statement) => statement.heldCheckouts));
    const confirmedLate = collectionLots(entries, null, coverage.from).filter((lot) => {
      const entry = entries.find((candidate) => candidate.id === lot.entryId);
      return (
        entry !== undefined &&
        !billed.has(lot.entryId) &&
        entry.sourceType === "checkout" &&
        heldEarlier.has(entry.sourceId)
      );
    });
    const collections = [...confirmedLate, ...collectionLots(entries, window.from, window.to)];
    const monthCollectedCents = collections.reduce((sum, lot) => sum + lot.amountCents, 0);
    const credits = lateCredits(earlier, entries);
    const grossFeeCents = percentFeeCents(monthCollectedCents, input.terms.basisPoints);
    const refundCreditCents =
      (earlier[0]?.feeCreditCarryCents ?? 0) +
      credits.reduce((sum, credit) => sum + credit.feeCents, 0);
    const [row] = await tx
      .insert(pricingVolumeStatements)
      .values({
        shopId: input.shopId,
        month,
        coversFrom: coverage.from,
        coversTo: coverage.to,
        currency,
        collections,
        heldCheckouts: held.map((checkout) => checkout.id),
        credits,
        monthCollectedCents,
        volumeCents: monthCollectedCents,
        basisPoints: input.terms.basisPoints,
        lateRefundCents: credits.reduce((sum, credit) => sum + credit.basisCents, 0),
        grossFeeCents,
        refundCreditCents,
        feeCreditCarryCents: Math.max(0, refundCreditCents - grossFeeCents),
        feeCents: Math.max(0, grossFeeCents - refundCreditCents),
        stripeMeterIdentifier: meterIdentifier(input.shopId, input.month, currency),
        createdAt: nowDate(),
      })
      .returning();
    if (!row) throw new Error("pricing_close_statement_missing");
    return row;
  });
}

async function getPricingStatement(
  db: DbExecutor,
  shopId: string,
  month: string,
  currency?: ShopCurrency,
): Promise<PricingStatement | null> {
  const [row] = await db
    .select()
    .from(pricingVolumeStatements)
    .where(
      and(
        eq(pricingVolumeStatements.shopId, shopId),
        eq(pricingVolumeStatements.month, month),
        currency ? eq(pricingVolumeStatements.currency, currency) : undefined,
      ),
    )
    .limit(1);
  return row ?? null;
}

/** The shop's most recent closed month, for Settings > Billing. */
export async function latestPricingStatement(
  db: DbExecutor,
  shopId: string,
  currency?: ShopCurrency,
): Promise<PricingStatement | null> {
  const [row] = await db
    .select()
    .from(pricingVolumeStatements)
    .where(
      and(
        eq(pricingVolumeStatements.shopId, shopId),
        currency ? eq(pricingVolumeStatements.currency, currency) : undefined,
      ),
    )
    .orderBy(desc(pricingVolumeStatements.month))
    .limit(1);
  return row ?? null;
}

/**
 * Stamp a statement as reported to Stripe. Only an unstamped row is stamped,
 * so the first report's instant is the one kept.
 */
export async function markPricingStatementReported(
  db: AppDb,
  statementId: string,
  at: Date,
): Promise<void> {
  await db
    .update(pricingVolumeStatements)
    .set({ reportedAt: at })
    .where(
      and(eq(pricingVolumeStatements.id, statementId), isNull(pricingVolumeStatements.reportedAt)),
    );
}

/**
 * Stamp the first time a statement's fee is sent to Stripe, before the call.
 * Only the first attempt is kept: it is what Stripe's 24-hour identifier
 * window runs from.
 */
export async function markPricingReportAttempted(
  db: AppDb,
  statementId: string,
  at: Date,
): Promise<void> {
  await db
    .update(pricingVolumeStatements)
    .set({ firstReportAttemptAt: at })
    .where(
      and(
        eq(pricingVolumeStatements.id, statementId),
        isNull(pricingVolumeStatements.firstReportAttemptAt),
      ),
    );
}

/**
 * Real shops (not a demo, not a seeded row nobody can sign into) that hold a
 * Stripe customer: the candidates the monthly close reads. Which of them is on
 * the percent plan is `effectivePricing`'s call, made by the caller.
 */
export async function listBillableShops(db: DbExecutor) {
  return db
    .select({
      shop: {
        id: shops.id,
        timezone: shops.timezone,
        createdAt: shops.createdAt,
      },
      subscription: shopSubscriptions,
    })
    .from(shopSubscriptions)
    .innerJoin(shops, eq(shops.id, shopSubscriptions.shopId))
    .where(and(realShop(), isNotNull(shopSubscriptions.stripeCustomerId)));
}
