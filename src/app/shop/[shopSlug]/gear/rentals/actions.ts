"use server";

import { z } from "zod";
import { canPersonManageOrders } from "@/db/accounts/authz";
import { createOrder, type NewOrderLineItem, recordCounterOrder } from "@/db/money/orders";
import { canAcceptPayments, getShopStripeAccount } from "@/db/money/stripe-accounts";
import { certificationAgency, certificationLevel } from "@/db/schema";
import { getShopById } from "@/db/shop-setup/shops";
import { getCounterRentalTicket } from "@/features/gear/counter-rental-reads";
import {
  checkOutCounterRental,
  correctCounterTankFill,
  counterRentalPerson,
  createCounterRental,
  linkCounterRentalOrder,
  recordCounterRentalCardSighting,
  releaseCounterRental,
  returnCounterRental,
} from "@/features/gear/gear-counter-rentals";
import { customerAddressFromForm } from "@/features/money/payments";
import { createDiver } from "@/features/people/divers";
import { allValues, formValue, readForm, text } from "@/features/platform/form-parse";
import { arrive, defineAction, land, reasonNotice } from "@/features/platform/server-action";
import { dispatchIntegrationsAfterResponse } from "@/features/shop-setup/integrations";
import { requestLocale } from "@/i18n/request";
import { staffTranslator } from "@/i18n/staff-messages";
import { isPlausibleCardNumber } from "@/lib/certifications/card-number";
import {
  counterRentalCoreKinds,
  counterRentalDays,
  isOneCoreSet,
  parseTankFill,
} from "@/lib/gear/counter-rentals";
import { GEAR_RETURN_OUTCOMES } from "@/lib/gear/gear";
import { majorToMinor } from "@/lib/money/money";
import {
  blankableDiverEmailSchema,
  blankableDiverNameSchema,
  diverPhoneSchema,
} from "@/lib/people/person-fields";
import { shopPath } from "@/lib/platform/staff-notices";
import { calendarDateInTimezone } from "@/lib/time/calendar-date";
import { nowDate } from "@/lib/time/clock";
import {
  CONFIRM_FIELD_PREFIX,
  counterRentalFormPath,
  FILL_FIELD_PREFIX,
  PAYMENT_FIELD,
  PRICE_FIELD_PREFIX,
  RENTAL_PAYMENTS,
  RENTAL_UNITS_MAX,
  SET_PRICE_FIELD,
  UNIT_FIELD,
} from "./rental-form";

/**
 * The counter-rental writes (ADR 20260815-minimal-gear-register). Gear is any-staff work
 * (H-20260724-initial-gear-policy-sizing), so renting a unit out is open to
 * every staff member; sending the invoice beside it is billing, which stays
 * owner/manager work behind the same gates as the new-order form (H-20260724-staff-role-reach,
 * a connected Stripe account) — re-checked here, not trusted
 * from what the form rendered.
 */

const dateSchema = z.string().trim().max(10);
// Same bounds the new-order action holds a typed price to (CR-016).
const priceSchema = z.coerce.number().nonnegative().max(100_000);

const rentalSchema = z.object({
  personId: z.uuid(),
  from: dateSchema,
  until: dateSchema,
  units: z.array(z.uuid()).max(RENTAL_UNITS_MAX),
});

/**
 * The rental form as posted: who, when and which units, then a price and a
 * "lend anyway" tick per unit (`price-<id>`, `confirm-<id>`) and the payment
 * on the catch-all, each read as `FormData.get` read it.
 */
const counterRentalForm = z
  .object({ personId: text(), from: text(), until: text(), [UNIT_FIELD]: allValues() })
  .catchall(formValue());
const rentalPersonForm = z.object({ fullName: text(), email: text(), phone: text() });
/** Where a refused card sighting lands back, read raw. */
const cardSeenLanding = z.object({ personId: text(), from: text(), until: text() });

/**
 * Lend the picked units, then charge for them the way the staffer chose:
 * record cash or a card-machine payment as a paid order, send an invoice
 * through the ordinary staff order path, or charge nothing.
 *
 * **The rental is written first, and the invoice only after it stood.** The
 * other order bills for a unit the exclusion constraint may yet refuse, and
 * an invoice cannot be unsent. Everything about the invoice that can be
 * checked before the rental is (role, step-up, payments, an email to send it
 * to, the prices), so the one partial outcome left is Stripe itself failing,
 * which leaves the rental standing and says so.
 */
export const createCounterRentalAction = defineAction({
  gate: "staff",
  run: async (ctx) => {
    const formData = ctx.form;
    const { session } = ctx;
    const db = ctx.db;
    const slug = session.user.shopSlug;
    const fields = readForm(counterRentalForm, formData);
    const parsed = rentalSchema.safeParse({
      personId: fields.personId,
      from: fields.from,
      until: fields.until,
      units: fields[UNIT_FIELD].map(String),
    });
    const blankForm = counterRentalFormPath(slug);
    if (!parsed.success) return land(blankForm, "invalid");
    const { personId, from, until, units } = parsed.data;
    const form = counterRentalFormPath(slug, { personId, from, until });

    const shop = await getShopById(db, session.user.shopId);
    if (!shop) return land(blankForm, "invalid");
    const todayLocal = calendarDateInTimezone(nowDate(), shop.timezone);

    const payment = RENTAL_PAYMENTS.find((value) => value === (fields[PAYMENT_FIELD] ?? null));
    if (!payment) return land(form, "needs-payment");
    const wantsInvoice = payment === "invoice";
    if (wantsInvoice) {
      if (!(await canPersonManageOrders(db, shop.id, session.user.personId))) {
        return land(form, "not-authorized");
      }
      if (!canAcceptPayments(await getShopStripeAccount(db, shop.id))) {
        return land(form, "payment-not-connected");
      }
      const person = await counterRentalPerson(db, shop.id, personId);
      if (person && !person.email) return land(form, "needs-email");
    }
    // The prices are read for every payment that charges: an invoice bills them,
    // and cash or a card machine records them as paid. "No charge" reads none.
    const lineCents = new Map<string, number>();
    let setCents: number | null = null;
    if (payment !== "none") {
      for (const unitId of units) {
        const raw = String(fields[`${PRICE_FIELD_PREFIX}${unitId}`] ?? "").trim();
        if (!raw) continue;
        const price = priceSchema.safeParse(raw);
        if (!price.success) return land(form, "invalid");
        lineCents.set(unitId, majorToMinor(price.data, shop.currency));
      }
      const rawSet = String(fields[SET_PRICE_FIELD] ?? "").trim();
      if (rawSet) {
        const price = priceSchema.safeParse(rawSet);
        if (!price.success) return land(form, "invalid");
        setCents = majorToMinor(price.data, shop.currency);
      }
    }

    // A tank's gas, as the staffer chose it. Unreadable is refused, never
    // guessed; the writer decides whether it may go out.
    const tankFills: Record<string, number> = {};
    for (const unitId of units) {
      const fill = parseTankFill(String(fields[`${FILL_FIELD_PREFIX}${unitId}`] ?? ""));
      if (fill === "invalid") return land(form, "fill-invalid");
      if (fill !== null) tankFills[unitId] = fill;
    }

    const outcome = await createCounterRental(db, {
      shopId: shop.id,
      personId,
      gearItemIds: units,
      reservedFrom: from,
      reservedUntil: until,
      todayLocal,
      // A flagged soft-goods unit the staffer ticked "lend anyway" on. Life
      // support is refused whatever is posted here.
      confirmedFlaggedIds: units.filter(
        (unitId) => fields[`${CONFIRM_FIELD_PREFIX}${unitId}`] === "on",
      ),
      tankFills,
      fillRecordedByPersonId: session.user.personId,
    });
    if (!outcome.ok) {
      // The unit travels by id, never by name: the page looks its label up in
      // this shop, so a URL cannot put words of its own on the screen.
      return land(form, reasonNotice(outcome.reason), {
        extra: "unitId" in outcome ? { unit: outcome.unitId } : undefined,
      });
    }

    const ticket = shopPath(slug, "gear", "rentals", outcome.ticketId);
    const gear = shopPath(slug, "gear");
    const billed = [...lineCents.values(), setCents ?? 0].some((cents) => cents > 0);
    if (payment === "none" || !billed) return land(ticket, "rented", { also: [gear] });

    // The invoice's words come from the staffer's bundle, as on the new-order
    // form, and are frozen onto the invoice by `createOrder`. One line per unit
    // with a price above zero: a unit lent free is not a line on a bill.
    //
    // **The set line**, when the form offered one and the rental really is one
    // core set (re-checked here against what was written, not trusted from the
    // form): one line at the set price, and the set's units carry no line of
    // their own. Anything picked beside the set is priced as itself.
    const rental = await getCounterRentalTicket(db, shop.id, outcome.ticketId);
    const t = staffTranslator(await requestLocale(shop.defaultLocale));
    const days = counterRentalDays(from, until);
    const rented = rental?.units ?? [];
    const coreKinds = counterRentalCoreKinds(shop.rentalItems);
    const asSet =
      setCents !== null &&
      isOneCoreSet(
        coreKinds,
        rented.map((unit) => unit.kind),
      );
    const setLine: NewOrderLineItem[] =
      asSet && setCents !== null && setCents > 0
        ? [
            {
              kind: "rental",
              description: t("counterRentals.setLine", { days }),
              quantity: 1,
              unitAmountCents: setCents,
            },
          ]
        : [];
    const lineItems: NewOrderLineItem[] = [
      ...setLine,
      ...rented.flatMap((unit): NewOrderLineItem[] => {
        if (asSet && coreKinds.includes(unit.kind)) return [];
        const cents = lineCents.get(unit.gearItemId) ?? 0;
        if (cents <= 0) return [];
        return [
          {
            kind: "rental",
            description: t("counterRentals.invoiceLine", { label: unit.label, days }),
            quantity: 1,
            unitAmountCents: cents,
          },
        ];
      }),
    ];
    if (lineItems.length === 0) return land(ticket, "rented", { also: [gear] });

    // **Cash or the shop's own card machine**: the money already changed hands
    // at the counter, so the order is written paid, with no Stripe call and no
    // owner/manager gate (taking cash is day work, like the rental itself).
    if (payment === "cash" || payment === "card_machine") {
      const recorded = await recordCounterOrder(db, {
        shopId: shop.id,
        personId,
        createdByPersonId: session.user.personId,
        collection: payment,
        lineItems,
      });
      if (!recorded.ok) return land(ticket, "rented-not-recorded", { also: [gear] });
      await linkCounterRentalOrder(db, {
        shopId: shop.id,
        reservationIds: outcome.reservationIds,
        orderId: recorded.order.id,
      });
      dispatchIntegrationsAfterResponse();
      return land(ticket, "rented-paid", { also: [gear] });
    }

    const order = await createOrder(db, {
      shopId: shop.id,
      personId,
      createdByPersonId: session.user.personId,
      customerAddress: shop.taxEnabled ? customerAddressFromForm(formData) : undefined,
      lineItems,
    });
    if (!order.ok) return land(ticket, "rented-not-invoiced", { also: [gear] });

    await linkCounterRentalOrder(db, {
      shopId: shop.id,
      reservationIds: outcome.reservationIds,
      orderId: order.order.id,
    });
    // `createOrder` queued an `order.created` event for the shop's integrations;
    // drain it after the response, as the new-order form does.
    dispatchIntegrationsAfterResponse();
    return land(ticket, "rented-invoiced", { also: [gear] });
  },
});

const personSchema = z
  .object({
    fullName: blankableDiverNameSchema,
    email: blankableDiverEmailSchema,
    phone: diverPhoneSchema,
  })
  .refine(({ fullName, email, phone }) => Boolean(fullName || email || phone));

/**
 * Put a new person on file from the rent-out form and carry on renting to
 * them. `createDiver` is the roster's own create — "enter once, reuse
 * everywhere" — and refuses an email somebody already has, which sends the
 * staffer back to the search rather than splitting one person in two.
 */
export const addCounterRentalPersonAction = defineAction({
  gate: "staff",
  run: async (ctx) => {
    const formData = ctx.form;
    const { session } = ctx;
    const db = ctx.db;
    const slug = session.user.shopSlug;
    const blankForm = counterRentalFormPath(slug);
    const parsed = personSchema.safeParse(readForm(rentalPersonForm, formData));
    if (!parsed.success) return land(blankForm, "invalid");
    const person = await createDiver(db, { shopId: session.user.shopId, ...parsed.data });
    if (!person) return land(blankForm, "duplicate");
    return land(counterRentalFormPath(slug, { personId: person.id }), undefined, {
      also: [shopPath(slug, "divers")],
    });
  },
});

const cardSeenSchema = z.object({
  personId: z.uuid(),
  from: dateSchema,
  until: dateSchema,
  card: z.union([
    z.literal("specialty:drysuit").transform(() => ({ card: "drysuit" as const })),
    z
      .string()
      .startsWith("level:")
      .transform((value) => value.slice("level:".length))
      .pipe(z.enum(certificationLevel.enumValues))
      .transform((level) => ({ card: "level" as const, level })),
  ]),
  agency: z.enum(certificationAgency.enumValues),
  identifier: z.string().trim().max(120).refine(isPlausibleCardNumber),
});

/**
 * **Card seen** — the staffer holding the person's card writes it down and
 * certifies it in one act, recorded as theirs (`recordCounterRentalCardSighting`).
 * The way past the card rule for life support, and the only one.
 */
export const recordCounterRentalCardAction = defineAction({
  gate: "staff",
  run: async (ctx) => {
    const formData = ctx.form;
    const { session } = ctx;
    const slug = session.user.shopSlug;
    const parsed = cardSeenSchema.safeParse(Object.fromEntries(formData));
    if (!parsed.success) {
      const landing = readForm(cardSeenLanding, formData);
      const personId = landing.personId;
      const back = z.uuid().safeParse(personId).success
        ? counterRentalFormPath(slug, { personId, from: landing.from, until: landing.until })
        : counterRentalFormPath(slug);
      return land(back, "card-invalid");
    }
    const { personId, from, until, card, agency, identifier } = parsed.data;
    const form = counterRentalFormPath(slug, { personId, from, until });
    const outcome = await recordCounterRentalCardSighting(ctx.db, {
      shopId: session.user.shopId,
      personId,
      seenByPersonId: session.user.personId,
      agency,
      identifier,
      sighting: card,
    });
    return land(
      form,
      reasonNotice(
        outcome.ok
          ? "card-recorded"
          : outcome.reason === "duplicate_card"
            ? "card-duplicate"
            : "card-not-recorded",
      ),
      { also: [shopPath(slug, "divers", personId)] },
    );
  },
});

const ticketSchema = z.object({ ticketId: z.uuid() });
const returnSchema = ticketSchema.extend({
  outcome: z.enum(GEAR_RETURN_OUTCOMES),
  note: z.string().trim().max(400).optional(),
  // Optional: blank is "not asked", which counts nothing on the dive clock.
  dives: z
    .union([z.literal(""), z.coerce.number().int().min(0).max(200)])
    .optional()
    .transform((value) => (value === "" || value === undefined ? null : value)),
});

function ticketLanding(slug: string, parsed: { success: boolean; data?: { ticketId: string } }) {
  if (!parsed.success || !parsed.data) {
    arrive(land(shopPath(slug, "gear"), "invalid"));
  }
  return shopPath(slug, "gear", "rentals", parsed.data.ticketId);
}

/** Hand the whole rental across — every unit still on the wall. */
export const checkOutCounterRentalAction = defineAction({
  gate: "staff",
  run: async (ctx) => {
    const formData = ctx.form;
    const { session } = ctx;
    const parsed = ticketSchema.safeParse(Object.fromEntries(formData));
    const ticket = ticketLanding(session.user.shopSlug, parsed);
    const outcome = await checkOutCounterRental(ctx.db, {
      shopId: session.user.shopId,
      ticketId: parsed.data?.ticketId ?? "",
    });
    return land(ticket, reasonNotice(outcome.ok ? "handed-over" : outcome.reason), {
      also: [shopPath(session.user.shopSlug, "gear")],
    });
  },
});

/** Bring the whole rental home, the outcome asked once. */
export const returnCounterRentalAction = defineAction({
  gate: "staff",
  run: async (ctx) => {
    const formData = ctx.form;
    const { session } = ctx;
    const parsed = returnSchema.safeParse(Object.fromEntries(formData));
    const ticket = ticketLanding(session.user.shopSlug, parsed);
    if (!parsed.data) return land(ctx.path("gear"), "invalid");
    // The units ticked "Pull for service" under a concern, read as
    // the departure's return reads them: a repeated field, unit ids only. The
    // writer reaches only units this return closes, so a forged id pulls nothing.
    const pullGearItemIds = formData
      .getAll("pull")
      .filter((value): value is string => typeof value === "string")
      .filter((value) => z.uuid().safeParse(value).success);
    const outcome = await returnCounterRental(ctx.db, {
      shopId: session.user.shopId,
      ticketId: parsed.data.ticketId,
      outcome: parsed.data.outcome,
      note: parsed.data.note,
      dives: parsed.data.dives,
      pullGearItemIds,
    });
    // A unit flagged at the return is not "back on the wall": it waits for the
    // bench, and the notice says so. "Pulled" only when a unit really moved.
    const returned =
      outcome.ok && outcome.pulled > 0
        ? "returned-pulled"
        : parsed.data.outcome === "service_concern"
          ? "returned-flagged"
          : "returned";
    return land(ticket, reasonNotice(outcome.ok ? returned : outcome.reason), {
      extra: {
        count: outcome.ok && outcome.pulled > 0 ? outcome.pulled : undefined,
      },
      also: [shopPath(session.user.shopSlug, "gear")],
    });
  },
});

/** Let go of what the person never came back for. */
export const releaseCounterRentalAction = defineAction({
  gate: "staff",
  run: async (ctx) => {
    const formData = ctx.form;
    const { session } = ctx;
    const parsed = ticketSchema.safeParse(Object.fromEntries(formData));
    const ticket = ticketLanding(session.user.shopSlug, parsed);
    const db = ctx.db;
    const outcome = await releaseCounterRental(db, {
      shopId: session.user.shopId,
      ticketId: parsed.data?.ticketId ?? "",
      releasedByPersonId: session.user.personId,
    });
    const gear = shopPath(session.user.shopSlug, "gear");
    if (!outcome.ok) return land(ticket, reasonNotice(outcome.reason), { also: [gear] });
    // Every unit released leaves no ticket to land on; the register says it.
    const left = await getCounterRentalTicket(db, session.user.shopId, parsed.data?.ticketId ?? "");
    return land(left ? ticket : gear, "released", { also: [gear] });
  },
});

const fillCorrectionSchema = ticketSchema.extend({
  reservationId: z.uuid(),
  fill: z.string().max(8),
});

/**
 * Correct one counter tank's gas from its ticket (domain reviews A3/F6,
 * security review X5): the same rules as renting it, recorded as this
 * staffer's. Refusals land on the ticket in the writer's own words.
 */
export const correctCounterTankFillAction = defineAction({
  gate: "staff",
  run: async (ctx) => {
    const formData = ctx.form;
    const { session } = ctx;
    const parsed = fillCorrectionSchema.safeParse(Object.fromEntries(formData));
    const ticket = ticketLanding(session.user.shopSlug, parsed);
    const gear = shopPath(session.user.shopSlug, "gear");
    const fill = parseTankFill(parsed.data?.fill ?? "");
    if (fill === null || fill === "invalid") {
      return land(ticket, "fill-invalid", { also: [gear] });
    }
    const outcome = await correctCounterTankFill(ctx.db, {
      shopId: session.user.shopId,
      reservationId: parsed.data?.reservationId ?? "",
      o2Percent: fill,
      byPersonId: session.user.personId,
    });
    return land(ticket, reasonNotice(outcome.ok ? "fill-corrected" : outcome.reason), {
      also: [gear],
    });
  },
});
