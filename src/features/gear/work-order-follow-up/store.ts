import {
  and,
  asc,
  desc,
  eq,
  getViewSelectedFields,
  gte,
  inArray,
  isNotNull,
  isNull,
  lte,
  ne,
  or,
  sql,
} from "drizzle-orm";
import { canPerson } from "@/db/accounts/authz";
import type { AppDb, DbExecutor } from "@/db/client";
import { issuePersonCourtesyEmailUnsubscribeToken } from "@/db/messages/courtesy-email";
import {
  inHandOrRefusedForGood,
  notificationProviderForDb,
  sendNotification,
  sendUnderClaim,
} from "@/db/messages/notifications";
import { type TextDoors, textDoors, textsFor } from "@/db/messages/text-door";
import { whatsAppProvidersForShops } from "@/db/messages/whatsapp-accounts";
import { canAcceptPayments, getShopStripeAccount } from "@/db/money/stripe-accounts";
import { queryAll } from "@/db/platform/query-helpers";
import type { NotificationDeliveryStatus } from "@/db/schema";
import {
  type CustomerGearNotice,
  type CustomerGearNoticeChannelValue,
  type CustomerGearNoticeStatusValue,
  customerGearItems,
  customerGearNotices,
  customerGearReminderSettings,
  gearItems,
  includingRemoved,
  people,
  peopleWithRemoved,
  shops,
  workOrderEvents,
  workOrderItems,
  workOrders,
} from "@/db/schema/index";
import { shopClock } from "@/features/day/shop-clock";
import {
  customerGearDueDates,
  serviceReminderIsDue,
  workOrderIsPastPromise,
  workOrderIsUncollected,
} from "@/lib/gear/work-order-follow-up";
import type { WorkOrderStatus } from "@/lib/gear/work-orders";
import {
  type CourtesyProvider,
  type CustomerGearPiece,
  deliveryAsStored,
  gearServiceDueText,
  type NotificationDelivery,
  type NotificationProvider,
  publicAppUrl,
  recipientLocale,
  type SmsProvider,
  sendCourtesyMessage,
  smsRecipient,
  workOrderReadyText,
} from "@/lib/messages/notifications";
import { asError } from "@/lib/platform/unknown-value";
import {
  type CalendarDate,
  calendarDateInTimezone,
  shiftCalendarDate,
} from "@/lib/time/calendar-date";
import { nowDate } from "@/lib/time/clock";
import { getWorkOrderBill, type WorkOrderBillSummary } from "./bill";

/**
 * What the bench tells a customer and the money it raises (ADR
 * 20261008-work-order-follow-up): the ready-for-pickup message, the bill, the
 * service-due reminder, and the two Today questions about a ticket.
 *
 * Every message goes through the same picker every other diver message does:
 * email when the customer has an address (the tracked channel), otherwise a
 * text over the shop's own WhatsApp or platform SMS
 * (`src/lib/messages/notifications/courtesy.ts`). One message per event, never both.
 */

export type FollowUpProviders = {
  emailProvider?: NotificationProvider;
  smsProvider?: SmsProvider;
  /** Per-shop WhatsApp senders, keyed by shop id; defaults to whatever the shops have connected. */
  whatsAppProviders?: Map<string, CourtesyProvider>;
};

function noticeStatusOf(
  delivery: NotificationDelivery,
): Extract<CustomerGearNoticeStatusValue, NotificationDeliveryStatus> {
  return deliveryAsStored(delivery).status;
}

async function settleNotice(
  db: DbExecutor,
  noticeId: string,
  outcome: {
    status: CustomerGearNoticeStatusValue;
    channel: CustomerGearNoticeChannelValue | null;
  },
) {
  await db
    .update(customerGearNotices)
    .set({ status: outcome.status, channel: outcome.channel, updatedAt: nowDate() })
    .where(eq(customerGearNotices.id, noticeId));
}

/** The pieces a ticket covers, as a message names them. */
async function piecesOnTicket(db: DbExecutor, workOrderId: string): Promise<CustomerGearPiece[]> {
  const rows = await db
    .select({ kind: customerGearItems.kind, brandModel: customerGearItems.brandModel })
    .from(workOrderItems)
    .innerJoin(customerGearItems, eq(customerGearItems.id, workOrderItems.customerGearItemId))
    .where(eq(workOrderItems.workOrderId, workOrderId))
    .orderBy(
      asc(workOrderItems.createdAt),
      asc(customerGearItems.kind),
      asc(customerGearItems.brandModel),
      asc(workOrderItems.id),
    );
  return rows.map((row) => ({
    kind: row.kind,
    ...(row.brandModel?.trim() ? { brandModel: row.brandModel.trim().slice(0, 120) } : {}),
  }));
}

export type ReadyNoticeOutcome =
  | {
      ok: true;
      status: CustomerGearNoticeStatusValue;
      channel: CustomerGearNoticeChannelValue | null;
    }
  | {
      ok: false;
      /**
       * - `not_found` — no live ticket by that id in this shop.
       * - `not_customer` — a ticket on the shop's own unit; nobody to tell.
       * - `not_ready` — the ticket is not on ready.
       * - `already` — this move to ready was already announced.
       */
      reason: "not_found" | "not_customer" | "not_ready" | "already";
    };

/**
 * Tell the customer their gear is ready to collect.
 *
 * **Automatic** (no `resendByPersonId`): announces the ticket's latest move to
 * ready, at most once — the notice row is claimed on that move's event id,
 * which is unique, before any provider is called. A ticket that goes back on
 * the bench and comes ready again is a new move and a new message.
 *
 * **Resend** (`resendByPersonId` set): a staffer asked for it, so it is sent
 * whatever went before, and recorded under their name.
 *
 * Nothing for a ticket on the shop's own unit, and nothing unless the ticket
 * is ready now: a Resend pressed on a stale tab after the gear was collected
 * must not tell the customer to come and get it.
 */
export async function sendWorkOrderReadyNotice(
  db: AppDb,
  input: { shopId: string; workOrderId: string; resendByPersonId?: string },
  providers: FollowUpProviders = {},
): Promise<ReadyNoticeOutcome> {
  const [row] = await db
    .select({ workOrder: workOrders, person: peopleWithRemoved, shop: shops })
    .from(workOrders)
    .innerJoin(shops, eq(shops.id, workOrders.shopId))
    .leftJoin(includingRemoved(peopleWithRemoved), eq(peopleWithRemoved.id, workOrders.personId))
    .where(
      and(
        eq(workOrders.id, input.workOrderId),
        eq(workOrders.shopId, input.shopId),
        isNull(workOrders.deletedAt),
      ),
    )
    .limit(1);
  // Gear servicing switched off (the Features page): no ticket email goes out.
  if (!row?.shop.workOrdersEnabled) return { ok: false, reason: "not_found" };
  const { workOrder, person, shop } = row;
  if (!workOrder.personId || !person) return { ok: false, reason: "not_customer" };
  if (workOrder.status !== "ready") return { ok: false, reason: "not_ready" };

  let eventId: string | null = null;
  if (!input.resendByPersonId) {
    const [event] = await db
      .select({ id: workOrderEvents.id })
      .from(workOrderEvents)
      .where(
        and(
          eq(workOrderEvents.shopId, workOrder.shopId),
          eq(workOrderEvents.workOrderId, workOrder.id),
          eq(workOrderEvents.toStatus, "ready"),
        ),
      )
      .orderBy(desc(workOrderEvents.seq))
      .limit(1);
    // A ticket can only reach ready through a recorded move, so a missing
    // event is a row written some other way; there is no move to announce.
    if (!event) return { ok: false, reason: "already" };
    eventId = event.id;
  }

  const [claimed] = await db
    .insert(customerGearNotices)
    .values({
      shopId: shop.id,
      kind: "ready_for_pickup",
      personId: person.id,
      workOrderId: workOrder.id,
      workOrderEventId: eventId,
      sentByPersonId: input.resendByPersonId ?? null,
      createdAt: nowDate(),
      updatedAt: nowDate(),
    })
    .onConflictDoNothing()
    .returning({ id: customerGearNotices.id });
  if (!claimed) return { ok: false, reason: "already" };

  const pieces = await piecesOnTicket(db, workOrder.id);
  const locale = recipientLocale(person.locale, shop.defaultLocale);
  const workPerformed = workOrder.workPerformed?.trim() || undefined;
  const phone = smsRecipient(person.phone);

  // A removed or erased record is somebody the shop can no longer write to.
  if (person.deletedAt) {
    await settleNotice(db, claimed.id, { status: "no_contact", channel: null });
    return { ok: true, status: "no_contact", channel: null };
  }

  if (person.email) {
    const delivery = await sendNotification(
      db,
      {
        kind: "work_order_ready",
        noticeId: claimed.id,
        workOrderId: workOrder.id,
        shopId: shop.id,
        to: person.email,
        locale,
        diverName: person.fullName,
        shopName: shop.name,
        ticketNumber: workOrder.number,
        pieces,
        ...(workPerformed ? { workPerformed: workPerformed.slice(0, 4000) } : {}),
      },
      notificationProviderForDb(providers.emailProvider),
    );
    const status = noticeStatusOf(delivery);
    await settleNotice(db, claimed.id, { status, channel: "email" });
    return { ok: true, status, channel: "email" };
  }

  if (phone) {
    const senders = providers.whatsAppProviders ?? (await whatsAppProvidersForShops(db, [shop.id]));
    const whatsapp = senders.get(shop.id) ?? null;
    const { channel, delivery } = await sendCourtesyMessage(
      {
        to: phone,
        body: workOrderReadyText(locale, {
          shopName: shop.name,
          ticketNumber: workOrder.number,
          pieces,
          workPerformed,
        }),
        locale,
        shopName: shop.name,
      },
      {
        sms: textsFor(db, shop.id, providers.smsProvider),
        whatsapp,
      },
    );
    const status = noticeStatusOf(delivery);
    await settleNotice(db, claimed.id, { status, channel });
    return { ok: true, status, channel };
  }

  await settleNotice(db, claimed.id, { status: "no_contact", channel: null });
  return { ok: true, status: "no_contact", channel: null };
}

/** The newest ready message on a ticket, for the ticket's own card. */
export async function latestReadyNotice(
  db: DbExecutor,
  shopId: string,
  workOrderId: string,
): Promise<CustomerGearNotice | null> {
  const [notice] = await db
    .select()
    .from(customerGearNotices)
    .where(
      and(
        eq(customerGearNotices.shopId, shopId),
        eq(customerGearNotices.workOrderId, workOrderId),
        eq(customerGearNotices.kind, "ready_for_pickup"),
      ),
    )
    .orderBy(desc(customerGearNotices.seq))
    .limit(1);
  return notice ?? null;
}

/** Which of these pieces have their service reminders turned off. */
export async function piecesWithRemindersOff(
  db: DbExecutor,
  shopId: string,
  customerGearItemIds: readonly string[],
): Promise<Set<string>> {
  if (customerGearItemIds.length === 0) return new Set();
  const rows = await db
    .select({ id: customerGearReminderSettings.customerGearItemId })
    .from(customerGearReminderSettings)
    .where(
      and(
        eq(customerGearReminderSettings.shopId, shopId),
        inArray(customerGearReminderSettings.customerGearItemId, [...customerGearItemIds]),
        isNotNull(customerGearReminderSettings.remindersOffAt),
      ),
    );
  return new Set(rows.map((row) => row.id));
}

export type SetRemindersOutcome = { ok: true } | { ok: false; reason: "not_found" };

/** Turn a piece's service reminders off or back on. */
export async function setCustomerGearReminders(
  db: AppDb,
  input: { shopId: string; customerGearItemId: string; on: boolean; actorPersonId?: string },
): Promise<SetRemindersOutcome> {
  const [piece] = await db
    .select({ id: customerGearItems.id })
    .from(customerGearItems)
    .where(
      and(
        eq(customerGearItems.id, input.customerGearItemId),
        eq(customerGearItems.shopId, input.shopId),
        isNull(customerGearItems.deletedAt),
      ),
    )
    .limit(1);
  if (!piece) return { ok: false, reason: "not_found" };
  const now = nowDate();
  const values = {
    remindersOffAt: input.on ? null : now,
    changedByPersonId: input.actorPersonId ?? null,
    updatedAt: now,
  };
  await db
    .insert(customerGearReminderSettings)
    .values({ shopId: input.shopId, customerGearItemId: piece.id, createdAt: now, ...values })
    .onConflictDoUpdate({ target: customerGearReminderSettings.customerGearItemId, set: values });
  return { ok: true };
}

/** When each of these pieces was last reminded about, newest first per piece. */
export async function lastServiceReminders(
  db: DbExecutor,
  shopId: string,
  customerGearItemIds: readonly string[],
): Promise<Map<string, { dueOn: string; status: CustomerGearNoticeStatusValue; at: Date }>> {
  if (customerGearItemIds.length === 0) return new Map();
  const rows = await db
    .select({
      itemId: customerGearNotices.customerGearItemId,
      dueOn: customerGearNotices.dueOn,
      status: customerGearNotices.status,
      at: customerGearNotices.createdAt,
    })
    .from(customerGearNotices)
    .where(
      and(
        eq(customerGearNotices.shopId, shopId),
        eq(customerGearNotices.kind, "service_due"),
        inArray(customerGearNotices.customerGearItemId, [...customerGearItemIds]),
      ),
    )
    .orderBy(desc(customerGearNotices.seq));
  const out = new Map<string, { dueOn: string; status: CustomerGearNoticeStatusValue; at: Date }>();
  for (const row of rows) {
    if (!row.itemId || !row.dueOn || out.has(row.itemId)) continue;
    out.set(row.itemId, { dueOn: row.dueOn, status: row.status, at: row.at });
  }
  return out;
}

/** What the reminder pass knows about one of a diver's pieces. */
export type ServiceReminderState = {
  off: boolean;
  /** When the last service reminder for this piece actually went, if one did. */
  lastSentAt: Date | null;
};

/** The diver record's read: each piece's switch and its last reminder sent. */
export async function serviceReminderStates(
  db: DbExecutor,
  shopId: string,
  customerGearItemIds: readonly string[],
): Promise<Map<string, ServiceReminderState>> {
  const [off, last] = await queryAll(db, [
    () => piecesWithRemindersOff(db, shopId, customerGearItemIds),
    () => lastServiceReminders(db, shopId, customerGearItemIds),
  ]);
  return new Map(
    customerGearItemIds.map((id) => {
      const reminder = last.get(id);
      return [
        id,
        { off: off.has(id), lastSentAt: reminder?.status === "sent" ? reminder.at : null },
      ];
    }),
  );
}

export type ServiceReminderRunSummary = {
  /** Live customer pieces with a due date inside the window, before any rule. */
  scanned: number;
  sent: number;
  /** Due, and waiting for the shop's own daytime (`src/lib/messages/send-window.ts`). */
  held: number;
  /** Already reminded about this date, reminders off, or on the bench right now. */
  skipped: number;
  /** Turned optional email off and left no phone to text. */
  optedOut: number;
  /** No email and no textable phone on the record. */
  noContact: number;
  failed: number;
};

export type SendServiceRemindersOptions = FollowUpProviders & {
  now?: Date;
  /** Origin for the unsubscribe link; defaults to the configured public app URL. */
  appOrigin?: string;
};

async function serviceDuePieces(db: AppDb, now: Date) {
  // A day either side of the UTC calendar covers every shop's own today; the
  // exact window is decided per shop below, on that shop's calendar.
  const utcToday = calendarDateInTimezone(now, "UTC");
  return db
    .select({ piece: customerGearItems, person: getViewSelectedFields(people), shop: shops })
    .from(customerGearItems)
    .innerJoin(people, eq(people.id, customerGearItems.personId))
    .innerJoin(shops, eq(shops.id, customerGearItems.shopId))
    .leftJoin(
      customerGearReminderSettings,
      eq(customerGearReminderSettings.customerGearItemId, customerGearItems.id),
    )
    .where(
      and(
        isNull(customerGearItems.deletedAt),
        isNull(customerGearReminderSettings.remindersOffAt),
        // A shop that switched gear servicing off sends no service reminders.
        eq(shops.workOrdersEnabled, true),
        // Any of the piece's dates in the window; which dates count for its
        // kind is `customerGearDueDates`' call, below.
        or(
          ...[
            customerGearItems.serviceDueOn,
            customerGearItems.inspectionDueOn,
            customerGearItems.hydroDueOn,
          ].map((due) =>
            and(
              gte(due, shiftCalendarDate(utcToday, -1)),
              lte(due, shiftCalendarDate(utcToday, 32)),
            ),
          ),
        ),
      ),
    );
}

type ServiceDuePiece = Awaited<ReturnType<typeof serviceDuePieces>>[number];

async function piecesOnTheBench(db: AppDb, rows: ServiceDuePiece[]) {
  // Pieces the shop is holding right now: a reminder to bring in a regulator
  // that is on the bench reads as the shop having lost track of it.
  return new Set(
    (
      await db
        .select({ id: workOrderItems.customerGearItemId })
        .from(workOrderItems)
        .innerJoin(workOrders, eq(workOrders.id, workOrderItems.workOrderId))
        .where(
          and(
            inArray(
              workOrderItems.customerGearItemId,
              rows.map((row) => row.piece.id),
            ),
            isNull(workOrders.deletedAt),
            ne(workOrders.status, "picked_up"),
          ),
        )
    ).map((row) => row.id),
  );
}

type ServiceReach = { by: "email"; to: string; origin: string } | { by: "phone"; to: string };

type ServiceChannels = {
  email: NotificationProvider;
  texts: TextDoors;
  whatsApp: () => Promise<Map<string, CourtesyProvider>>;
};

type ServiceNotice = {
  row: ServiceDuePiece;
  date: ReturnType<typeof customerGearDueDates>[number];
  reach: ServiceReach;
  locale: ReturnType<typeof recipientLocale>;
  named: CustomerGearPiece;
  noticeId: string;
};

async function deliverServiceNotice(
  db: AppDb,
  { row: { person, shop }, date, reach, locale, named, noticeId }: ServiceNotice,
  channels: ServiceChannels,
): Promise<{ delivery: NotificationDelivery; channel: CustomerGearNoticeChannelValue }> {
  if (reach.by === "email") {
    const token = await issuePersonCourtesyEmailUnsubscribeToken(db, {
      shopId: shop.id,
      personId: person.id,
    });
    const delivery = await sendNotification(
      db,
      {
        kind: "gear_service_due",
        noticeId,
        shopId: shop.id,
        to: reach.to,
        locale,
        diverName: person.fullName,
        shopName: shop.name,
        piece: named,
        clock: date.clock,
        dueOn: date.dueOn,
        unsubscribeUrl: new URL(`/unsubscribe/${token}`, `${reach.origin}/`).toString(),
      },
      channels.email,
    );
    return { delivery, channel: "email" };
  } else {
    const whatsAppProviders = await channels.whatsApp();
    const { channel, delivery } = await sendCourtesyMessage(
      {
        to: reach.to,
        body: gearServiceDueText(locale, {
          shopName: shop.name,
          piece: named,
          clock: date.clock,
          dueOn: date.dueOn,
        }),
        locale,
        shopName: shop.name,
      },
      { sms: channels.texts(db, shop.id), whatsapp: whatsAppProviders.get(shop.id) ?? null },
    );
    return { delivery, channel };
  }
}

/**
 * **Service-due reminders**: every customer piece with a date coming up in
 * the next month gets one message about it, through the channel picker,
 * across every shop.
 *
 * Once per piece per clock per date, held by the database: the notice row is
 * claimed on that triple, which is unique, before any provider is called, so a
 * rerun, an overlapping pass or a crash between claim and send cannot repeat
 * one. A send that may yet go gives the claim back. A new date is a new reminder.
 *
 * Skipped, with nothing written so a later fix still gets a reminder through:
 * a piece whose reminders are off, a deleted piece or person, a piece that is
 * on an open ticket right now (the shop is holding it), a person who turned
 * optional email off and has no phone, and a person with no way to reach
 * them. Only customers' own gear: the shop's fleet runs its clocks on the
 * register and Today, never by message.
 *
 * Sent only inside the shop's own daytime, so this rides the shop tick and
 * a held reminder goes out on the shop's next morning.
 */
export async function sendDueServiceReminders(
  db: AppDb,
  options: SendServiceRemindersOptions = {},
): Promise<ServiceReminderRunSummary> {
  const now = options.now ?? nowDate();
  const { appOrigin: origin = publicAppUrl() } = options;
  const summary: ServiceReminderRunSummary = {
    scanned: 0,
    sent: 0,
    held: 0,
    skipped: 0,
    optedOut: 0,
    noContact: 0,
    failed: 0,
  };

  const rows = await serviceDuePieces(db, now);
  if (rows.length === 0) return summary;

  const onBench = await piecesOnTheBench(db, rows);

  const emailProvider = notificationProviderForDb(options.emailProvider);
  let whatsAppProviders = options.whatsAppProviders;
  const channels: ServiceChannels = {
    email: emailProvider,
    texts: textDoors(options.smsProvider),
    whatsApp: async () => {
      whatsAppProviders ??= await whatsAppProvidersForShops(
        db,
        rows.map((row) => row.shop.id),
      );
      return whatsAppProviders;
    },
  };

  let failure: Error | undefined;
  for (const row of rows) {
    const { piece, person, shop } = row;
    const clock = shopClock(shop, now);
    const due = customerGearDueDates(piece).filter((date) =>
      serviceReminderIsDue(date.dueOn, clock.today),
    );
    if (due.length === 0) continue;
    summary.scanned += due.length;
    if (onBench.has(piece.id)) {
      summary.skipped += due.length;
      continue;
    }
    if (!clock.maySend("gear_service_due")) {
      summary.held += due.length;
      continue;
    }

    const phone = smsRecipient(person.phone);
    const reach: ServiceReach | null =
      person.email && !person.courtesyEmailOptOutAt
        ? { by: "email", to: person.email, origin }
        : phone
          ? { by: "phone", to: phone }
          : null;
    if (!reach) {
      if (person.email && person.courtesyEmailOptOutAt) summary.optedOut += due.length;
      else summary.noContact += due.length;
      continue;
    }

    const locale = recipientLocale(person.locale, shop.defaultLocale);
    const named: CustomerGearPiece = {
      kind: piece.kind,
      ...(piece.brandModel?.trim() ? { brandModel: piece.brandModel.trim().slice(0, 120) } : {}),
    };

    for (const date of due) {
      const [claimed] = await db
        .insert(customerGearNotices)
        .values({
          shopId: shop.id,
          kind: "service_due",
          personId: person.id,
          customerGearItemId: piece.id,
          dueClock: date.clock,
          dueOn: date.dueOn,
          createdAt: now,
          updatedAt: now,
        })
        .onConflictDoNothing()
        .returning({ id: customerGearNotices.id });
      if (!claimed) {
        summary.skipped += 1;
        continue;
      }

      const release = () =>
        db.delete(customerGearNotices).where(eq(customerGearNotices.id, claimed.id));
      try {
        const status = await sendUnderClaim(
          release,
          async (noteDelivery) => {
            const { delivery, channel } = await deliverServiceNotice(
              db,
              { row, date, reach, locale, named, noticeId: claimed.id },
              channels,
            );
            noteDelivery(delivery);
            const outcome = { status: noticeStatusOf(delivery), channel };
            await settleNotice(db, claimed.id, outcome);
            return outcome.status;
          },
          inHandOrRefusedForGood,
        );
        if (status === "sent") summary.sent += 1;
        else summary.failed += 1;
      } catch (error) {
        failure ??= asError(error);
      }
    }
  }
  if (failure) throw failure;
  return summary;
}

export type WorkOrderAttentionRow = {
  workOrderId: string;
  reason: "past_promise" | "uncollected";
  status: WorkOrderStatus;
  /** The customer's name, or the shop unit's label on a bench ticket. */
  subject: string;
  /** The promised day (past promise) or the day it went ready (uncollected). */
  since: CalendarDate;
  /**
   * The shop's own rental unit on a bench ticket (no customer), else null. Its
   * service is fleet safety, so Today keeps it while gear servicing is off.
   */
  fleetUnitId: string | null;
  /**
   * Set by Today while gear servicing is off (the Features page): the bench
   * pages are gone, so the row opens the unit on the gear register.
   */
  benchClosed?: true;
};

/**
 * The two questions Today asks about the bench: tickets still being worked
 * after the day the shop promised them, and tickets ready for a week or more
 * that nobody has collected. Both read the shop's own calendar.
 */
export async function listWorkOrdersNeedingAttention(
  db: DbExecutor,
  shopId: string,
  input: { todayLocal: CalendarDate; timezone: string },
): Promise<WorkOrderAttentionRow[]> {
  const rows = await db
    .select({
      id: workOrders.id,
      status: workOrders.status,
      promisedOn: workOrders.promisedOn,
      readyAt: workOrders.readyAt,
      personId: workOrders.personId,
      personName: peopleWithRemoved.fullName,
      unitLabel: gearItems.label,
      gearItemId: workOrders.gearItemId,
    })
    .from(workOrders)
    .leftJoin(includingRemoved(peopleWithRemoved), eq(peopleWithRemoved.id, workOrders.personId))
    .leftJoin(gearItems, eq(gearItems.id, workOrders.gearItemId))
    .where(
      and(
        eq(workOrders.shopId, shopId),
        isNull(workOrders.deletedAt),
        ne(workOrders.status, "picked_up"),
        sql`(${workOrders.promisedOn} < ${input.todayLocal} or ${workOrders.status} = 'ready')`,
      ),
    )
    .orderBy(asc(workOrders.promisedOn), asc(workOrders.receivedAt), asc(workOrders.number));

  const out: WorkOrderAttentionRow[] = [];
  for (const row of rows) {
    const subject = row.personName ?? row.unitLabel ?? "";
    if (workOrderIsPastPromise({ ...row, todayLocal: input.todayLocal }) && row.promisedOn) {
      out.push({
        workOrderId: row.id,
        reason: "past_promise",
        status: row.status,
        subject,
        since: row.promisedOn,
        fleetUnitId: row.personId ? null : row.gearItemId,
      });
      continue;
    }
    const readyOn = row.readyAt ? calendarDateInTimezone(row.readyAt, input.timezone) : null;
    // Only a customer collects: a shop unit that is done goes back on the wall.
    if (
      row.personId &&
      readyOn &&
      workOrderIsUncollected({ status: row.status, readyOn, todayLocal: input.todayLocal })
    ) {
      out.push({
        workOrderId: row.id,
        reason: "uncollected",
        status: row.status,
        subject,
        since: readyOn,
        fleetUnitId: row.personId ? null : row.gearItemId,
      });
    }
  }
  return out;
}

export type BillAndPickupFacts = {
  readyNotice: CustomerGearNotice | null;
  bill: WorkOrderBillSummary | null;
  /** The shop can take a Stripe payment right now. */
  connected: boolean;
  /** The viewer may raise an order (owner or manager, re-read from roles). */
  canBill: boolean;
  /** The customer has an address a Stripe invoice can go to. */
  customerHasEmail: boolean;
};

/** Everything a ticket's bill-and-pickup card shows, in one read. */
export async function billAndPickupFacts(
  db: DbExecutor,
  input: { shopId: string; workOrderId: string; personId: string; viewerPersonId: string },
): Promise<BillAndPickupFacts> {
  const [readyNotice, bill, account, canBill, [customer]] = await queryAll(db, [
    () => latestReadyNotice(db, input.shopId, input.workOrderId),
    () => getWorkOrderBill(db, input.shopId, input.workOrderId),
    () => getShopStripeAccount(db, input.shopId),
    () => canPerson(db, input.shopId, input.viewerPersonId, "manageOrders"),
    () =>
      db
        .select({ email: peopleWithRemoved.email })
        .from(includingRemoved(peopleWithRemoved))
        .where(
          and(eq(peopleWithRemoved.id, input.personId), eq(peopleWithRemoved.shopId, input.shopId)),
        )
        .limit(1),
  ]);
  return {
    readyNotice,
    bill,
    connected: canAcceptPayments(account),
    canBill,
    customerHasEmail: Boolean(customer?.email),
  };
}
