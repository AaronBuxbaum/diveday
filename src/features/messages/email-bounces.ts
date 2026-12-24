import { and, asc, count, desc, eq, gte, inArray, lt } from "drizzle-orm";
import type { AppDb, DbExecutor } from "@/db/client";
import { emailBounces, includingRemoved, peopleWithRemoved, shops } from "@/db/schema/index";
import type { SesBounceReport } from "@/features/messages/email-events";
import { toEmail } from "@/lib/people/email";
import { firstRow } from "@/lib/platform/must-exist";

/**
 * Keep every bounce and complaint SES reported (`email_bounces`). A
 * redelivered SNS event is the same row, so this inserts once per message,
 * recipient and event. A shop or sender id that names no row (a tag on mail
 * from a reaped demo shop, a deleted person) is kept as null rather than
 * losing the bounce over a foreign key.
 */
export async function recordEmailBounces(
  db: AppDb,
  reports: readonly SesBounceReport[],
): Promise<number> {
  if (reports.length === 0) return 0;
  const shopIds = [...new Set(reports.flatMap((report) => (report.shopId ? [report.shopId] : [])))];
  const personIds = [
    ...new Set(reports.flatMap((report) => (report.sentByPersonId ? [report.sentByPersonId] : []))),
  ];
  const knownShops = new Set(
    shopIds.length
      ? (await db.select({ id: shops.id }).from(shops).where(inArray(shops.id, shopIds))).map(
          (row) => row.id,
        )
      : [],
  );
  const knownPeople = new Set(
    personIds.length
      ? (
          await db
            .select({ id: peopleWithRemoved.id })
            .from(includingRemoved(peopleWithRemoved))
            .where(inArray(peopleWithRemoved.id, personIds))
        ).map((row) => row.id)
      : [],
  );
  const inserted = await db
    .insert(emailBounces)
    .values(
      reports.map((report) => ({
        shopId: report.shopId && knownShops.has(report.shopId) ? report.shopId : null,
        providerMessageId: report.providerMessageId,
        event: report.event,
        recipient: toEmail(report.recipient),
        bounceType: report.bounceType,
        bounceSubType: report.bounceSubType,
        smtpStatus: report.smtpStatus,
        complaintType: report.complaintType,
        kind: report.kind,
        purpose: report.purpose,
        sentByPersonId:
          report.sentByPersonId && knownPeople.has(report.sentByPersonId)
            ? report.sentByPersonId
            : null,
        occurredAt: report.occurredAt,
      })),
    )
    .onConflictDoNothing()
    .returning({ id: emailBounces.id });
  return inserted.length;
}

export type EmailBounceLine = {
  occurredAt: Date;
  event: "bounce" | "complaint";
  recipient: string;
  bounceType: string | null;
  bounceSubType: string | null;
  smtpStatus: string | null;
  complaintType: string | null;
  kind: string | null;
  purpose: string | null;
  shopName: string | null;
  shopSlug: string | null;
  sentByName: string | null;
};

/**
 * The bounces and complaints in `[startsAt, endsAt)`, newest first, with the
 * shop and the staff member who sent each one, for the founder's digest.
 * `limit` caps the list; `total` is the whole count.
 */
export async function listEmailBounces(
  db: DbExecutor,
  range: { startsAt: Date; endsAt: Date },
  limit = 50,
): Promise<{ total: number; lines: EmailBounceLine[] }> {
  const inRange = and(
    gte(emailBounces.occurredAt, range.startsAt),
    lt(emailBounces.occurredAt, range.endsAt),
  );
  const { total } = firstRow(
    await db.select({ total: count() }).from(emailBounces).where(inRange),
    "the count of bounces",
  );
  const rows = await db
    .select({
      occurredAt: emailBounces.occurredAt,
      event: emailBounces.event,
      recipient: emailBounces.recipient,
      bounceType: emailBounces.bounceType,
      bounceSubType: emailBounces.bounceSubType,
      smtpStatus: emailBounces.smtpStatus,
      complaintType: emailBounces.complaintType,
      kind: emailBounces.kind,
      purpose: emailBounces.purpose,
      shopName: shops.name,
      shopSlug: shops.slug,
      sentByName: peopleWithRemoved.fullName,
    })
    .from(emailBounces)
    .leftJoin(shops, eq(shops.id, emailBounces.shopId))
    .leftJoin(
      includingRemoved(peopleWithRemoved),
      eq(peopleWithRemoved.id, emailBounces.sentByPersonId),
    )
    .where(inRange)
    .orderBy(desc(emailBounces.occurredAt), asc(emailBounces.recipient), asc(emailBounces.id))
    .limit(limit);
  return {
    total,
    // Cut to the digest schema's caps: SES writes these, and one long value
    // must not cost the founder the whole Monday mail.
    lines: rows.map((row) => ({
      occurredAt: row.occurredAt,
      event: row.event === "complaint" ? "complaint" : "bounce",
      recipient: row.recipient.slice(0, 320),
      bounceType: cut(row.bounceType, 120),
      bounceSubType: cut(row.bounceSubType, 120),
      smtpStatus: cut(row.smtpStatus, 40),
      complaintType: cut(row.complaintType, 120),
      kind: cut(row.kind, 120),
      purpose: cut(row.purpose, 120),
      shopName: cut(row.shopName, 120),
      shopSlug: cut(row.shopSlug, 120),
      sentByName: cut(row.sentByName, 200),
    })),
  };
}

function cut(value: string | null, max: number): string | null {
  return value === null ? null : value.slice(0, max);
}
