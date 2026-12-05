import type { AppDb } from "@/db/client";
import { canAcceptPayments } from "@/db/money/stripe-accounts";
import type { Shop, ShopStripeAccount } from "@/db/schema/index";
import { countDiveSites } from "@/db/sites/dive-sites";
import { getCurrentWaiverTemplate } from "@/db/waivers/waivers-templates";
import { emergencyCardHasNumbers } from "@/lib/safety/emergency-reference";
import { isSampleRelease } from "@/lib/waivers/waivers";
import { readShopSetupFacts, type ShopSetupFacts } from "./setup-facts";

/** The persisted facts each first-run step reads, in `FirstRunChecklist`'s props. */
export type FirstRunSteps = {
  contactDone: boolean;
  profileDone: boolean;
  unitsDone: boolean;
  diveSiteCount: number;
  releaseDone: boolean;
  /** The emergency card carries a number to dial (fifth loop, item 3). */
  emergencyDone: boolean;
  /** A public departure exists (desk-ops-01). */
  tripDone: boolean;
  /** The private departure sign-up made, while nothing is on sale: the step opens it. */
  privateTrip: { id: string; title: string } | null;
  /** Any diver is on file, imported or typed (desk-ops-03). */
  diversDone: boolean;
  /** Anyone besides the owner has been invited (desk-ops-03). */
  teamDone: boolean;
  /** The switching guide the set-up request named; the import step opens on it. */
  switchingFrom: string | null;
  stripeDone: boolean;
};

export type FirstRunFacts = { steps: FirstRunSteps; doneCount: number };

type FirstRunShop = Pick<
  Shop,
  | "id"
  | "contactEmail"
  | "contactPhone"
  | "tagline"
  | "description"
  | "logoUrl"
  | "unitsConfirmedAt"
  | "emergencyReference"
>;

/** The reads behind the checklist that the shop row and Stripe account do not answer. */
export type FirstRunReads = {
  diveSiteCount: number;
  releaseDone: boolean;
  setup: ShopSetupFacts;
};

/**
 * The checklist's own reads: its dive sites, its live release and the setup facts. Started
 * beside Today's first wave, so the checklist costs the page no round trip of its own.
 */
export async function readFirstRun(db: AppDb, shopId: string): Promise<FirstRunReads> {
  const [diveSiteCount, release, setup] = await Promise.all([
    countDiveSites(db, shopId),
    getCurrentWaiverTemplate(db, shopId),
    readShopSetupFacts(db, shopId),
  ]);
  return { diveSiteCount, releaseDone: !isSampleRelease(release?.body), setup };
}

/**
 * **What a shop has done, from what it has saved**, or null once every step is done
 * (desk-ops-01, #5068). First run is decided by the steps, never by the trip count: a shop
 * that typed a boat at sign-up has a departure on its first morning and still everything else
 * to do. The owner can hide the group sooner (`shops.setup_hidden_at`), which the caller asks
 * before reading anything.
 *
 * The release step is done once the live text is the shop's own words, never DiveDay's sample
 * that sign-up published (third UX review, item 30). The public-link row is a guided action,
 * not a completion state, so the count leaves it out.
 */
export function firstRunFrom(
  reads: FirstRunReads,
  shop: FirstRunShop,
  stripeAccount: ShopStripeAccount | null,
): FirstRunFacts | null {
  const steps: FirstRunSteps = {
    contactDone: Boolean(shop.contactEmail || shop.contactPhone),
    profileDone: Boolean(shop.tagline || shop.description || shop.logoUrl),
    unitsDone: Boolean(shop.unitsConfirmedAt),
    diveSiteCount: reads.diveSiteCount,
    releaseDone: reads.releaseDone,
    emergencyDone: emergencyCardHasNumbers(shop.emergencyReference),
    tripDone: reads.setup.publicTrip,
    privateTrip: reads.setup.privateTrip,
    diversDone: reads.setup.hasDivers,
    teamDone: reads.setup.teamInvited,
    switchingFrom: reads.setup.switchingFrom,
    stripeDone: canAcceptPayments(stripeAccount),
  };
  const done = [
    steps.contactDone,
    steps.profileDone,
    steps.unitsDone,
    steps.diveSiteCount > 0,
    steps.releaseDone,
    steps.emergencyDone,
    steps.tripDone,
    steps.diversDone,
    steps.teamDone,
    steps.stripeDone,
  ];
  const doneCount = done.filter(Boolean).length;
  return doneCount === done.length ? null : { steps, doneCount };
}

/** {@link readFirstRun} then {@link firstRunFrom}, for a caller with nothing to overlap. */
export async function loadFirstRunFacts(
  db: AppDb,
  shop: FirstRunShop,
  stripeAccount: ShopStripeAccount | null,
): Promise<FirstRunFacts | null> {
  return firstRunFrom(await readFirstRun(db, shop.id), shop, stripeAccount);
}

/**
 * Whether divers are still signing DiveDay's sample release: the one setup
 * step that outlives first run on Today (fourth UX review, item 21). An owner
 * who goes straight to Schedule and adds a boat, the natural first move, ends
 * first run with the release unread.
 */
export async function liveReleaseIsSample(db: AppDb, shopId: string): Promise<boolean> {
  const release = await getCurrentWaiverTemplate(db, shopId);
  return isSampleRelease(release?.body);
}
