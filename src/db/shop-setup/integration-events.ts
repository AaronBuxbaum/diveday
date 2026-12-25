import {
  and,
  asc,
  desc,
  eq,
  getViewSelectedFields,
  inArray,
  isNull,
  lt,
  lte,
  or,
  sql,
} from "drizzle-orm";
import type { DbExecutor } from "@/db/client";
import { unshownOrder } from "@/db/platform/query-helpers";
import {
  bookings,
  checkoutBookingsOfEitherPurpose,
  fareCheckouts,
  type IntegrationEvent,
  includingDeleted,
  includingRemoved,
  integrationDeliveries,
  integrationEvents,
  orderLineItems,
  orders,
  peopleWithRemoved,
  shopIntegrations,
  tipCheckouts,
  tripsWithDeleted,
} from "@/db/schema";
import { allocateSettledTotal } from "@/lib/money/payments/settlement";
import { isRecord } from "@/lib/platform/unknown-value";
import { nowDate } from "@/lib/time/clock";

/**
 * The customer an order event is about.
 *
 * **Stored as an id and nothing else.** `name` and `email` are resolved at
 * delivery time by {@link hydrateIntegrationEventPayload} and never written to
 * `integration_events.payload`, which is kept for 400 days
 * (`RETENTION_DAYS.integration_events`) and which erasure could not scrub even
 * if it tried — the table carries no `person_id` and no index that could find
 * one diver's rows without a full-table JSON scan.
 *
 * The consequence is deliberate and is the better behaviour anyway: a delivery
 * sends whatever `people` says *now*, so an event replayed after an erasure
 * carries the blanked row rather than reproducing a name the diver asked us to
 * forget.
 */
type OrderIntegrationCustomer = { id: string; name: string; email: string | null };

type OrderIntegrationPayload = {
  /**
   * What sold (ADR 20261014-checkouts-reach-integrations):
   * a staff `order`, a diver's online booking `checkout`, or a post-dive
   * `tip`. All three travel as `order.*` events in one shape, so every
   * adapter and every shop's existing subscription carries them unchanged.
   * Absent on an event queued before checkouts and tips joined, which was
   * always an order.
   */
  source?: "order" | "checkout" | "tip";
  /** The sold thing's id: an order's, a checkout's or a tip's, by `source`. */
  orderId: string;
  customer: { id: string } | OrderIntegrationCustomer | null;
  status: string;
  currency: string;
  totalCents: number;
  amountPaidCents: number;
  refundedCents: number;
  refundCents?: number;
  description: string | null;
  createdAt: string;
  lineItems: Array<{
    id: string;
    kind: string;
    description: string;
    quantity: number;
    unitAmountCents: number;
  }>;
};

/**
 * The idempotency keys of the money events, in one place so the live write
 * path and the owner's backfill (`integration-backfill.ts`) can never
 * disagree about what "already sent" means.
 */
export const checkoutPaidKey = (checkoutId: string) => `checkout:${checkoutId}:paid`;
export const checkoutRefundKey = (checkoutId: string, refundedCents: number) =>
  `checkout:${checkoutId}:refund:${refundedCents}`;
export const tipPaidKey = (tipId: string) => `tip:${tipId}:paid`;

/**
 * Fan an event out to one integration only, at a chosen time. The backfill's
 * choice: the owner picked this provider, and another one that
 * has its own closed periods must not hear about it. `nextAttemptAt` is what
 * the queue orders by, so spacing it by a millisecond per event sends oldest
 * first.
 */
export type OnlyIntegration = { id: string; nextAttemptAt: Date };

export function eventIsSubscribed(settings: unknown, eventType: string): boolean {
  if (!isRecord(settings) || Array.isArray(settings)) return false;
  const eventTypes = settings.eventTypes;
  return Array.isArray(eventTypes) && eventTypes.includes(eventType);
}

async function loadOrderIntegrationPayload(
  db: DbExecutor,
  shopId: string,
  orderId: string,
  overrides: Partial<
    Pick<OrderIntegrationPayload, "status" | "amountPaidCents" | "refundedCents" | "refundCents">
  > = {},
): Promise<OrderIntegrationPayload | null> {
  const [row] = await db
    .select({
      order: orders,
      person: { id: peopleWithRemoved.id },
      isRehearsal: tripsWithDeleted.isRehearsal,
    })
    .from(orders)
    .leftJoin(includingRemoved(peopleWithRemoved), eq(peopleWithRemoved.id, orders.personId))
    // An order tied to a seat names that seat's departure; one that is not
    // tied to a seat has no departure to ask about.
    .leftJoin(bookings, and(eq(bookings.id, orders.bookingId), eq(bookings.shopId, shopId)))
    // diveday:allow-rehearsal: read only to refuse; a rehearsal's order never
    // reaches an integration (ADR 20261012-rehearsal-departures). Orders on a
    // rehearsal seat are refused at creation as well, so this is the second wall.
    .leftJoin(includingDeleted(tripsWithDeleted), eq(tripsWithDeleted.id, bookings.tripId))
    .where(and(eq(orders.shopId, shopId), eq(orders.id, orderId)))
    .limit(1);
  if (!row || row.isRehearsal === true) return null;

  const lineItems = await db
    .select({
      id: orderLineItems.id,
      kind: orderLineItems.kind,
      description: orderLineItems.description,
      quantity: orderLineItems.quantity,
      unitAmountCents: orderLineItems.unitAmountCents,
    })
    .from(orderLineItems)
    .where(and(eq(orderLineItems.shopId, shopId), eq(orderLineItems.orderId, orderId)))
    .orderBy(
      asc(orderLineItems.createdAt),
      asc(orderLineItems.description),
      asc(orderLineItems.id),
    );

  return {
    source: "order",
    orderId: row.order.id,
    // Identity by reference only — see OrderIntegrationCustomer above.
    customer: row.person ? { id: row.person.id } : null,
    status: overrides.status ?? row.order.status,
    currency: row.order.currency,
    totalCents: row.order.totalCents,
    amountPaidCents: overrides.amountPaidCents ?? row.order.amountPaidCents,
    refundedCents: overrides.refundedCents ?? row.order.refundedCents,
    ...(overrides.refundCents === undefined ? {} : { refundCents: overrides.refundCents }),
    description: row.order.description,
    createdAt: row.order.createdAt.toISOString(),
    lineItems,
  };
}

/** Insert one event and fan it out to currently connected, subscribed providers. */
export async function enqueueIntegrationEvent(
  db: DbExecutor,
  input: {
    shopId: string;
    eventType: string;
    entityType: string;
    entityId: string;
    idempotencyKey: string;
    payload: Record<string, unknown>;
    onlyIntegration?: OnlyIntegration;
  },
): Promise<IntegrationEvent | null> {
  const { onlyIntegration, ...eventValues } = input;
  const [inserted] = await db
    .insert(integrationEvents)
    .values(eventValues)
    .onConflictDoNothing({
      target: [integrationEvents.shopId, integrationEvents.idempotencyKey],
    })
    .returning();
  const event =
    inserted ??
    (
      await db
        .select()
        .from(integrationEvents)
        .where(
          and(
            eq(integrationEvents.shopId, input.shopId),
            eq(integrationEvents.idempotencyKey, input.idempotencyKey),
          ),
        )
        .limit(1)
    )[0];
  if (!event) return null;

  const integrations = await db
    .select()
    .from(shopIntegrations)
    .where(
      and(
        eq(shopIntegrations.shopId, input.shopId),
        eq(shopIntegrations.status, "connected"),
        // A disconnect stamps the row rather than deleting it, so
        // "connected" alone would keep queuing orders for a provider the shop
        // took away last month.
        isNull(shopIntegrations.deletedAt),
        ...(onlyIntegration ? [eq(shopIntegrations.id, onlyIntegration.id)] : []),
      ),
    );
  for (const integration of integrations) {
    if (!eventIsSubscribed(integration.settings, input.eventType)) continue;
    await db
      .insert(integrationDeliveries)
      .values({
        shopId: input.shopId,
        integrationId: integration.id,
        eventId: event.id,
        status: "pending",
        ...(onlyIntegration ? { nextAttemptAt: onlyIntegration.nextAttemptAt } : {}),
      })
      .onConflictDoNothing({
        target: [integrationDeliveries.integrationId, integrationDeliveries.eventId],
      });
  }
  return event;
}

export async function enqueueOrderIntegrationEvent(
  db: DbExecutor,
  input: {
    shopId: string;
    orderId: string;
    eventType: "order.created" | "order.paid" | "order.refunded" | "order.voided";
    idempotencyKey: string;
    status?: string;
    amountPaidCents?: number;
    refundedCents?: number;
    refundCents?: number;
  },
): Promise<IntegrationEvent | null> {
  const payload = await loadOrderIntegrationPayload(db, input.shopId, input.orderId, input);
  if (!payload) return null;
  return enqueueIntegrationEvent(db, {
    shopId: input.shopId,
    eventType: input.eventType,
    entityType: "order",
    entityId: input.orderId,
    idempotencyKey: input.idempotencyKey,
    payload,
  });
}

/**
 * **A diver's online booking checkout, as one sale** (H-20261014-checkouts-reach-the-books).
 * One receipt per checkout, never per seat: the party lead paid once, so the
 * books get one sale naming them, with the fare, the gear and the
 * pass-through fees on lines of their own. Tax is not a line, as on an order.
 * Lines are Stripe's settled figure split back across what was asked, so a
 * code's discount lands on every line it discounted and the lines sum to what
 * the shop received, less tax.
 *
 * Null for a checkout that never completed or belongs to a rehearsal
 * departure, which never reaches an integration (ADR
 * 20261012-rehearsal-departures).
 */
async function loadCheckoutIntegrationPayload(
  db: DbExecutor,
  shopId: string,
  checkoutId: string,
  overrides: Partial<Pick<OrderIntegrationPayload, "status" | "refundCents">> = {},
): Promise<OrderIntegrationPayload | null> {
  const [row] = await db
    .select({
      checkout: getViewSelectedFields(fareCheckouts),
      tripTitle: tripsWithDeleted.title,
      isRehearsal: tripsWithDeleted.isRehearsal,
    })
    .from(fareCheckouts)
    // diveday:allow-rehearsal: read only to refuse; a rehearsal's checkout never reaches an integration.
    .innerJoin(
      includingDeleted(tripsWithDeleted),
      and(eq(tripsWithDeleted.id, fareCheckouts.tripId), eq(tripsWithDeleted.shopId, shopId)),
    )
    .where(and(eq(fareCheckouts.shopId, shopId), eq(fareCheckouts.id, checkoutId)))
    .limit(1);
  if (!row || row.isRehearsal || row.checkout.status !== "completed") return null;
  const { checkout } = row;

  const seats = await db
    .select({
      bookingId: checkoutBookingsOfEitherPurpose.bookingId,
      personId: bookings.personId,
      partyLeadBookingId: bookings.partyLeadBookingId,
      createdAt: bookings.createdAt,
      tripCents: checkoutBookingsOfEitherPurpose.tripCents,
      gearCents: checkoutBookingsOfEitherPurpose.gearCents,
      passThroughCents: checkoutBookingsOfEitherPurpose.passThroughCents,
    })
    .from(checkoutBookingsOfEitherPurpose)
    .innerJoin(
      bookings,
      and(eq(bookings.id, checkoutBookingsOfEitherPurpose.bookingId), eq(bookings.shopId, shopId)),
    )
    .where(
      and(
        eq(checkoutBookingsOfEitherPurpose.shopId, shopId),
        eq(checkoutBookingsOfEitherPurpose.checkoutId, checkoutId),
      ),
    )
    .orderBy(...unshownOrder(asc(bookings.createdAt), asc(bookings.id)));
  // The party lead is the one seat that points at no lead; a checkout of one
  // seat is its own lead either way.
  const lead = seats.find((seat) => seat.partyLeadBookingId === null) ?? seats[0];
  if (!lead) return null;

  const asked = {
    fare: seats.reduce((sum, seat) => sum + (seat.tripCents ?? checkout.amountPerDiverCents), 0),
    gear: seats.reduce((sum, seat) => sum + seat.gearCents, 0),
    passThrough: seats.reduce((sum, seat) => sum + seat.passThroughCents, 0),
  };
  const settledCents = checkout.settledTotalCents ?? checkout.totalCents;
  const netCents = Math.max(0, settledCents - (checkout.taxCents ?? 0));
  const split = allocateSettledTotal(
    [
      { key: "fare", askedCents: asked.fare },
      { key: "gear", askedCents: asked.gear },
      { key: "pass_through", askedCents: asked.passThrough },
    ],
    netCents,
  );
  // Words for an accountant's ledger, not a person's screen: the departure's
  // own title, as the order adapters already write "DiveDay order …".
  const describe: Record<"fare" | "gear" | "pass_through", string> = {
    fare: checkout.isDeposit ? `${row.tripTitle} (deposit)` : row.tripTitle,
    gear: `${row.tripTitle} (gear)`,
    pass_through: `${row.tripTitle} (fees collected for others)`,
  };
  // 20260815-pos-order-emission-completeness
  const askedFor = { fare: asked.fare, gear: asked.gear, pass_through: asked.passThrough };
  const lineItems = (["fare", "gear", "pass_through"] as const).flatMap((kind) => {
    const cents = split.get(kind) ?? 0;
    return askedFor[kind] > 0
      ? [
          {
            id: `${checkoutId}:${kind}`,
            kind: kind === "fare" && checkout.isDeposit ? "deposit" : kind,
            description: describe[kind],
            quantity: 1,
            unitAmountCents: cents,
          },
        ]
      : [];
  });

  return {
    source: "checkout",
    orderId: checkout.id,
    customer: { id: lead.personId },
    status: overrides.status ?? (checkout.refundedCents > 0 ? "partly_refunded" : "paid"),
    currency: checkout.currency,
    totalCents: settledCents,
    amountPaidCents: Math.max(0, settledCents - checkout.refundedCents),
    refundedCents: checkout.refundedCents,
    ...(overrides.refundCents === undefined ? {} : { refundCents: overrides.refundCents }),
    description: row.tripTitle,
    createdAt: (checkout.completedAt ?? checkout.createdAt).toISOString(),
    lineItems,
  };
}

/** A completed checkout's sale (`order.paid`) or one refund against it (`order.refunded`). */
export async function enqueueCheckoutIntegrationEvent(
  db: DbExecutor,
  input: {
    shopId: string;
    checkoutId: string;
    eventType: "order.paid" | "order.refunded";
    idempotencyKey: string;
    status?: string;
    refundCents?: number;
    onlyIntegration?: OnlyIntegration;
  },
): Promise<IntegrationEvent | null> {
  const payload = await loadCheckoutIntegrationPayload(db, input.shopId, input.checkoutId, {
    ...(input.status === undefined ? {} : { status: input.status }),
    ...(input.refundCents === undefined ? {} : { refundCents: input.refundCents }),
  });
  if (!payload) return null;
  return enqueueIntegrationEvent(db, {
    shopId: input.shopId,
    eventType: input.eventType,
    entityType: "checkout",
    entityId: input.checkoutId,
    idempotencyKey: input.idempotencyKey,
    payload,
    ...(input.onlyIntegration ? { onlyIntegration: input.onlyIntegration } : {}),
  });
}

/**
 * **A post-dive tip, as a sale of its own** (H-20261014-checkouts-reach-the-books): income
 * on one line, named as a tip, from the diver who left it. A tip has its own
 * Stripe checkout, days after the booking's, so it is its own receipt rather
 * than a line added to a sale the books already closed.
 */
export async function enqueueTipIntegrationEvent(
  db: DbExecutor,
  input: { shopId: string; tipId: string; onlyIntegration?: OnlyIntegration },
): Promise<IntegrationEvent | null> {
  const [row] = await db
    .select({
      tip: getViewSelectedFields(tipCheckouts),
      personId: bookings.personId,
      tripTitle: tripsWithDeleted.title,
      isRehearsal: tripsWithDeleted.isRehearsal,
    })
    .from(tipCheckouts)
    .innerJoin(
      checkoutBookingsOfEitherPurpose,
      and(
        eq(checkoutBookingsOfEitherPurpose.checkoutId, tipCheckouts.id),
        eq(checkoutBookingsOfEitherPurpose.shopId, input.shopId),
      ),
    )
    .innerJoin(
      bookings,
      and(
        eq(bookings.id, checkoutBookingsOfEitherPurpose.bookingId),
        eq(bookings.shopId, input.shopId),
      ),
    )
    // diveday:allow-rehearsal: read only to refuse; a rehearsal's tip never reaches an integration.
    .innerJoin(
      includingDeleted(tripsWithDeleted),
      and(eq(tripsWithDeleted.id, bookings.tripId), eq(tripsWithDeleted.shopId, input.shopId)),
    )
    .where(and(eq(tipCheckouts.shopId, input.shopId), eq(tipCheckouts.id, input.tipId)))
    .limit(1);
  if (!row || row.isRehearsal || row.tip.status !== "completed") return null;
  const amountCents = row.tip.settledTotalCents ?? row.tip.totalCents;
  const payload: OrderIntegrationPayload = {
    source: "tip",
    orderId: row.tip.id,
    customer: { id: row.personId },
    status: "paid",
    currency: row.tip.currency,
    totalCents: amountCents,
    amountPaidCents: amountCents,
    refundedCents: 0,
    description: row.tripTitle,
    createdAt: (row.tip.completedAt ?? row.tip.createdAt).toISOString(),
    lineItems: [
      {
        id: `${row.tip.id}:tip`,
        kind: "tip",
        description: `Tip: ${row.tripTitle}`,
        quantity: 1,
        unitAmountCents: amountCents,
      },
    ],
  };
  return enqueueIntegrationEvent(db, {
    shopId: input.shopId,
    eventType: "order.paid",
    entityType: "tip",
    entityId: row.tip.id,
    idempotencyKey: tipPaidKey(row.tip.id),
    payload,
    ...(input.onlyIntegration ? { onlyIntegration: input.onlyIntegration } : {}),
  });
}

/**
 * Whether an order already has an event of this type queued.
 *
 * The accounting adapters ask it before booking a sale: an `order.voided`
 * delivered while the `order.paid` before it was still retrying found nothing
 * to undo, so the sale must never be booked after it.
 */
export async function orderHasIntegrationEvent(
  db: DbExecutor,
  input: { shopId: string; orderId: string; eventType: "order.voided" },
): Promise<boolean> {
  const [found] = await db
    .select({ id: integrationEvents.id })
    .from(integrationEvents)
    .where(
      and(
        eq(integrationEvents.shopId, input.shopId),
        eq(integrationEvents.entityType, "order"),
        eq(integrationEvents.entityId, input.orderId),
        eq(integrationEvents.eventType, input.eventType),
      ),
    )
    .limit(1);
  return Boolean(found);
}

/**
 * Fill in the identity the stored payload deliberately does not hold.
 *
 * Called once per delivery, in the dispatcher, so every adapter receives the
 * same hydrated event and no adapter has to know the payload is a reference
 * rather than a copy. A diver whose record was erased comes back as the blanked
 * row says — the anonymized name and a null email — which is exactly what a
 * delivery after an erasure should carry.
 *
 * A person row that cannot be found at all leaves `customer` as the bare id.
 * Named payers retain their foreign key, and people are not hard-deleted outside
 * a shop purge. Walk-in events carry explicit null and need no identity lookup.
 */
// no-shop-ok: a scheduled job or dev tool that walks every shop; no person calls it
export async function hydrateIntegrationEventPayload(
  db: DbExecutor,
  event: IntegrationEvent,
): Promise<IntegrationEvent> {
  const payload = event.payload;
  const customer = payload.customer;
  if (!isRecord(customer) || Array.isArray(customer)) return event;
  const personId = customer.id;
  if (typeof personId !== "string") return event;

  const [person] = await db
    .select({ fullName: peopleWithRemoved.fullName, email: peopleWithRemoved.email })
    .from(includingRemoved(peopleWithRemoved))
    .where(and(eq(peopleWithRemoved.id, personId), eq(peopleWithRemoved.shopId, event.shopId)))
    .limit(1);
  if (!person) return event;
  return {
    ...event,
    payload: {
      ...payload,
      customer: { id: personId, name: person.fullName, email: person.email },
    },
  };
}

/**
 * Whether a delivery row may be attempted at `at`: pending or failed under the attempt ceiling and
 * due, or processing but untouched for 15 minutes (its worker is presumed dead).
 */
function deliveryIsEligible(at: Date) {
  const staleProcessingBefore = new Date(at.getTime() - 15 * 60 * 1000);
  return or(
    and(
      inArray(integrationDeliveries.status, ["pending", "failed"]),
      lt(integrationDeliveries.attemptCount, 8),
      lte(integrationDeliveries.nextAttemptAt, at),
    ),
    and(
      eq(integrationDeliveries.status, "processing"),
      lt(integrationDeliveries.updatedAt, staleProcessingBefore),
    ),
  );
}

/**
 * Which end of the due set to take when `limit` bites. `oldest-first` is the scheduled backlog
 * drain: the row that has waited longest goes next. `newest-first` is the write path: a freshly
 * enqueued delivery has the latest `next_attempt_at` among due rows, so taking the newest end makes
 * "the order I just wrote is in this batch" true even when a backlog of `limit` rows is waiting.
 * The hourly scheduled drain (`INTEGRATIONS_CRON_CRONTAB`) stays `oldest-first` and owes old rows
 * their turn.
 */
export type DueDeliveryOrder = "oldest-first" | "newest-first";

// no-shop-ok: a scheduled job or dev tool that walks every shop; no person calls it
export async function listDueIntegrationDeliveries(
  db: DbExecutor,
  limit = 25,
  order: DueDeliveryOrder = "oldest-first",
) {
  const current = nowDate();
  return db
    .select({
      delivery: integrationDeliveries,
      event: integrationEvents,
      integration: shopIntegrations,
    })
    .from(integrationDeliveries)
    .innerJoin(
      integrationEvents,
      and(
        eq(integrationEvents.shopId, integrationDeliveries.shopId),
        eq(integrationEvents.id, integrationDeliveries.eventId),
      ),
    )
    .innerJoin(shopIntegrations, eq(shopIntegrations.id, integrationDeliveries.integrationId))
    .where(
      and(
        deliveryIsEligible(current),
        eq(shopIntegrations.status, "connected"),
        isNull(shopIntegrations.deletedAt),
      ),
    )
    .orderBy(
      ...(order === "newest-first"
        ? [
            desc(integrationDeliveries.nextAttemptAt),
            desc(integrationDeliveries.createdAt),
            desc(integrationDeliveries.id),
          ]
        : [
            asc(integrationDeliveries.nextAttemptAt),
            asc(integrationDeliveries.createdAt),
            asc(integrationDeliveries.id),
          ]),
    )
    .limit(limit);
}

/** Claim is a conditional update: two cron workers can select the same row, but only one wins. */
// no-shop-ok: a scheduled job or dev tool that walks every shop; no person calls it
export async function claimIntegrationDelivery(db: DbExecutor, deliveryId: string) {
  const now = nowDate();
  const [row] = await db
    .update(integrationDeliveries)
    .set({
      status: "processing",
      attemptCount: sql`${integrationDeliveries.attemptCount} + 1`,
      updatedAt: now,
      lastError: null,
    })
    .where(and(eq(integrationDeliveries.id, deliveryId), deliveryIsEligible(now)))
    .returning();
  return row ?? null;
}

// no-shop-ok: a scheduled job or dev tool that walks every shop; no person calls it
export async function markIntegrationDeliveryDelivered(
  db: DbExecutor,
  deliveryId: string,
): Promise<void> {
  const now = nowDate();
  await db
    .update(integrationDeliveries)
    .set({ status: "delivered", deliveredAt: now, updatedAt: now, lastError: null })
    .where(eq(integrationDeliveries.id, deliveryId));
}

// no-shop-ok: a scheduled job or dev tool that walks every shop; no person calls it
export async function markIntegrationDeliveryFailed(
  db: DbExecutor,
  input: { deliveryId: string; attemptCount: number; errorCode: string; retryable: boolean },
): Promise<void> {
  const now = nowDate();
  const shouldRetry = input.retryable && input.attemptCount < 8;
  const backoffMinutes = Math.min(60, 2 ** Math.max(0, input.attemptCount - 1));
  await db
    .update(integrationDeliveries)
    .set({
      status: shouldRetry ? "pending" : "failed",
      nextAttemptAt: new Date(now.getTime() + backoffMinutes * 60 * 1000),
      updatedAt: now,
      lastError: input.errorCode.slice(0, 200),
    })
    .where(eq(integrationDeliveries.id, input.deliveryId));
}
