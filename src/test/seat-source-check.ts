import { sql } from "drizzle-orm";
import { expect } from "vitest";
import { z } from "zod";
import type { DbExecutor } from "@/db/client";
import type { bookingPaymentEvents } from "@/db/schema";
import { capturedPaymentStatuses } from "@/lib/money/payment-source";

const disagreement = z.object({
  bookingId: z.string(),
  operation: z.string(),
  status: z.string(),
  sourceKind: z.string().nullable(),
  seatCents: z.number(),
  sourcesCents: z.number(),
});

export type SourceDisagreement = z.infer<typeof disagreement>;

const captured = sql.join(
  [...capturedPaymentStatuses].map((status) => sql`${status}::payment_status`),
  sql`, `,
);

export async function seatsWhoseSourcesDisagree(db: DbExecutor): Promise<SourceDisagreement[]> {
  const result = await db.execute(sql`
    select seat.booking_id as "bookingId", seat.operation, seat.status, seat.source_kind as "sourceKind",
      seat.held as "seatCents", sources.held as "sourcesCents"
    from (
      select *, case when status in (${captured}) then coalesce(amount_cents, 0) else 0 end as held
      from booking_payment_events
    ) seat
    cross join lateral (
      select coalesce(sum(newest.source_held_cents), 0)::int as held
      from (
        select distinct on (line.source_kind, line.checkout_id, line.order_id) line.source_held_cents
        from booking_payment_events line
        where line.shop_id = seat.shop_id and line.booking_id = seat.booking_id
          and (line.occurred_at, line.seq) <= (seat.occurred_at, seat.seq)
          and not exists (
            select 1 from booking_payment_events decision
            where decision.shop_id = seat.shop_id and decision.booking_id = seat.booking_id
              and decision.source_kind = 'decision'
              and (decision.occurred_at, decision.seq) <= (seat.occurred_at, seat.seq)
              and (decision.occurred_at, decision.seq) > (line.occurred_at, line.seq)
          )
        order by line.source_kind, line.checkout_id, line.order_id, line.occurred_at desc, line.seq desc
      ) newest
    ) sources
    where sources.held <> seat.held
    order by seat.seq`);
  return z.object({ rows: z.array(disagreement) }).parse(result).rows;
}

type TrailEntry = Pick<
  typeof bookingPaymentEvents.$inferSelect,
  "sourceKind" | "checkoutId" | "orderId" | "sourceHeldCents"
>;

export function heldBySource(newestFirst: readonly TrailEntry[]): Map<string, number> {
  const held = new Map<string, number>();
  for (const { sourceKind, checkoutId, orderId, sourceHeldCents } of newestFirst) {
    if (sourceKind === "decision") break;
    const source = checkoutId ?? orderId ?? sourceKind ?? "unnamed";
    if (!held.has(source)) held.set(source, sourceHeldCents ?? 0);
  }
  return held;
}

let expectedDisagreement: string | null = null;

export function sourcesDisagreeBecause(why: string) {
  expectedDisagreement = why;
}

const TRANSACTION_ABORTED = "25P02";

const isAborted = (error: unknown): boolean =>
  error instanceof Error &&
  (("code" in error && error.code === TRANSACTION_ABORTED) || isAborted(error.cause));

export async function expectSeatSourcesToAddUp(db: DbExecutor) {
  const why = expectedDisagreement;
  expectedDisagreement = null;
  const found = await seatsWhoseSourcesDisagree(db).catch((error: unknown) => {
    if (isAborted(error)) return null;
    throw error;
  });
  if (!found) return;
  if (why) expect(found, `no longer disagrees: ${why}`).not.toEqual([]);
  else expect(found, "a seat's sources do not add up to its total").toEqual([]);
}
