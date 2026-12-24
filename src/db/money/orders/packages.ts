import { and, eq, isNull } from "drizzle-orm";
import type { AppDb } from "@/db/client";
import { type PackageGiftInput, recordPackageGift } from "@/db/money/package-gifts";
import { canAcceptPayments, getShopStripeAccount } from "@/db/money/stripe-accounts";
import { invoicingProviderFromEnvironment } from "@/db/money/stripe-providers";
import { createPerson, findOrCreatePerson } from "@/db/people/people";
import type { Order } from "@/db/schema";
import { divePackages, includingRemoved, peopleWithRemoved, personRoles, shops } from "@/db/schema";
import { isStaff } from "@/lib/accounts/authz";
import { packageOnSale } from "@/lib/money/dive-packages";
import type { InvoicingProvider } from "@/lib/money/payments/invoicing";
import { toEmail } from "@/lib/people/email";
import { log } from "@/lib/platform/log";
import { issueOrder, type NewOrderLineItem, orderPreconditions } from "./create";

export type DiverPackageOrderOutcome =
  | { ok: true; order: Order }
  | {
      ok: false;
      reason:
        | "not_on_sale"
        | "not_connected"
        | "tax_location_required"
        | "invalid"
        | "stripe_failed";
    };

/**
 * Who a public package purchase is recorded against.
 *
 * Anyone can type any email into a public form, so the address alone never
 * attaches the order to the person who holds it. It attaches only when the
 * typed name matches the one on file and that person is a plain diver. A staff
 * member's record, or a name that does not match, gets a fresh diver record
 * under the typed name instead, holding no email (the shop already has a
 * record at that address), and the desk merges the two if they are one
 * person. Stripe still bills the typed address and name.
 */
async function publicBuyer(
  db: AppDb,
  input: { shopId: string; fullName: string; email: string },
): Promise<{ personId: string; attached: boolean }> {
  const found = await findOrCreatePerson(db, {
    shopId: input.shopId,
    fullName: input.fullName,
    email: toEmail(input.email),
    origin: "public_order",
  });
  if (found.created) return { personId: found.person.id, attached: true };
  if (found.nameMatches) {
    const roles = await db
      .select({ role: personRoles.role })
      .from(personRoles)
      .where(eq(personRoles.personId, found.person.id));
    if (!isStaff(roles.map((row) => row.role))) {
      return { personId: found.person.id, attached: true };
    }
  }
  const personId = await db.transaction(async (tx) => {
    const fresh = await createPerson(tx, {
      shopId: input.shopId,
      fullName: input.fullName,
      email: null,
      phone: null,
      origin: "public_order",
    });
    return fresh.id;
  });
  return { personId, attached: false };
}

/**
 * Take back the emailless record `publicBuyer` made for this request, after
 * the order it was for was refused: a public form that fails must leave
 * nothing behind. Only that record — no email lookup can reach it, so no other
 * request can have matched it. A fresh record *with* the typed email stays:
 * a second click may already have found it and be raising its own order
 * against it, and a stray diver row, bounded by the rate limit, is the cheaper
 * mistake. Best effort: a row something already references keeps its foreign
 * key, the delete fails, and the row stays.
 */
async function discardUnusedBuyer(db: AppDb, shopId: string, personId: string): Promise<void> {
  try {
    await db.transaction(async (tx) => {
      const [own] = await tx
        .select({ id: peopleWithRemoved.id })
        .from(includingRemoved(peopleWithRemoved))
        .where(
          and(
            eq(peopleWithRemoved.id, personId),
            eq(peopleWithRemoved.shopId, shopId),
            isNull(peopleWithRemoved.email),
          ),
        );
      if (!own) return;
      await tx.delete(personRoles).where(eq(personRoles.personId, personId));
      await tx
        // biome-ignore lint/plugin/personDelete: takes back the emailless buyer this refused public order created a moment ago, before anything names it
        .delete(peopleWithRemoved)
        .where(
          and(
            eq(peopleWithRemoved.id, personId),
            eq(peopleWithRemoved.shopId, shopId),
            isNull(peopleWithRemoved.email),
          ),
        );
    });
  } catch (error) {
    log("orders.public_buyer_kept", "warn", {
      personId,
      error: error instanceof Error ? error.message : String(error),
    });
  }
}

/**
 * A diver buying one dive package for themselves from the shop's public pages
 * (no staff session). The invoice is raised on the shop's connected account
 * exactly as a staff-raised one is, so `invoice.paid` reaches the same
 * `grantPackageEntitlementsForPaidOrder` and nothing about the grant is new.
 *
 * What makes this safe without a role check:
 * - the price comes from the package row, never from the caller;
 * - only a live package that is still on sale can be bought;
 * - one line, quantity one, kind `dive_package` — nothing else can be billed;
 * - Stripe does not email the invoice, so a public form cannot make the
 *   shop's account write to an address somebody else typed;
 * - the Stripe customer carries the name typed here, not the stored one.
 *
 * The order records the diver as its own creator: nobody on the staff raised
 * it, and `created_by_person_id` is a person in this shop, which they are.
 */
export async function createDiverPackageOrder(
  db: AppDb,
  input: {
    shopId: string;
    packageId: string;
    fullName: string;
    email: string;
    /** The invoice line, composed by the caller from its own bundle. */
    lineDescription: string;
    /**
     * A gift: the dives go to this person's email when the order
     * is paid, and the gift mail on `sendOn`. The buyer above pays and keeps
     * the receipt.
     */
    gift?: PackageGiftInput;
  },
  invoicing: InvoicingProvider = invoicingProviderFromEnvironment(),
): Promise<DiverPackageOrderOutcome> {
  // A shop that switched dive packages off (the Features page) sells none,
  // whatever a hand-built post names.
  const [row] = await db
    .select({ pkg: divePackages, timezone: shops.timezone })
    .from(divePackages)
    .innerJoin(shops, and(eq(shops.id, divePackages.shopId), eq(shops.divePackagesEnabled, true)))
    .where(
      and(
        eq(divePackages.id, input.packageId),
        eq(divePackages.shopId, input.shopId),
        isNull(divePackages.deletedAt),
      ),
    )
    .limit(1);
  const pkg = row?.pkg;
  if (!pkg || !packageOnSale(pkg, row.timezone)) return { ok: false, reason: "not_on_sale" };

  // Before a person row exists: a shop that cannot take money must not collect
  // a stranger's details for an order it will never raise.
  if (!canAcceptPayments(await getShopStripeAccount(db, input.shopId))) {
    return { ok: false, reason: "not_connected" };
  }

  const lineItems: NewOrderLineItem[] = [
    {
      kind: "dive_package",
      description: input.lineDescription,
      quantity: 1,
      unitAmountCents: pkg.priceCents,
      packageId: pkg.id,
    },
  ];
  // Before a person row exists too: everything the order can be refused for
  // without asking Stripe is asked here, so a refusal leaves nothing behind.
  const checked = await orderPreconditions(db, { shopId: input.shopId, lineItems });
  if (!checked.ok) return checked;

  const buyer = await publicBuyer(db, input);
  const outcome = await issueOrder(
    db,
    {
      shopId: input.shopId,
      personId: buyer.personId,
      // Nobody on the staff raised it. The diver stands as its own creator,
      // and `source: "public"` is what the order page reads as "bought online".
      createdByPersonId: buyer.personId,
      lineItems,
    },
    invoicing,
    {
      sendEmail: false,
      daysUntilDue: 1,
      customerName: input.fullName,
      source: "public",
      ...(buyer.attached ? {} : { customerEmail: input.email }),
    },
  );
  if (outcome.ok) {
    // After the order exists, so a refused one leaves no recipient behind; and
    // long before it can be paid, which only happens on Stripe's page.
    if (input.gift) {
      await recordPackageGift(db, {
        shopId: input.shopId,
        orderId: outcome.order.id,
        recipient: input.gift,
      });
    }
    return outcome;
  }
  // Stripe refused, or something after it did: the emailless record this
  // request made was only ever for this order.
  if (!buyer.attached) await discardUnusedBuyer(db, input.shopId, buyer.personId);
  return {
    ok: false,
    reason: outcome.reason === "not_authorized" ? "invalid" : outcome.reason,
  };
}
