import { hash } from "bcryptjs";
import { demoIllustration } from "@/content/demo-illustrations";
import type { DbExecutor } from "@/db/client";
import { DEMO_SHOP_SLUG } from "@/db/demo/demo-shop";
import { DEV_STAFF_LOGINS } from "@/db/demo/dev-credentials";
import { syncDemoStripeAccount } from "@/db/money/stripe-accounts";
import { violatesUniqueIndex } from "@/db/platform/query-helpers";
import {
  boats,
  peopleWithRemoved,
  personRoles,
  shops,
  userAccounts,
  waiverTemplates,
} from "@/db/schema";
import { crewPublicNameToStore } from "@/lib/crew-and-boats/crew-public-name";
import { generateDemoShopIdentity, pinnedDemoShopIdentity } from "@/lib/demo/demo-identity";
import { demoEmail } from "@/lib/messages/simulator-email";
import { mustExist } from "@/lib/platform/must-exist";
import { nowDate } from "@/lib/time/clock";
import { DEFAULT_WAIVER_BODY, DEFAULT_WAIVER_TITLE } from "@/lib/waivers/waivers";
import { seedBackup } from "./backup";
import { staffDefs } from "./cast";
import { DEMO_SHOP_TIMEZONE, dateAt } from "./clock";
import { enforceMintedDemoCap } from "./demo-lifecycle";
import { DEMO_BOAT_CAPACITIES, DEMO_SHOP_UNITS } from "./demo-shop-defaults";
import { DEMO_BOAT_IDS, MINTED_DEMO_BRAND_COLOR } from "./identifiers";
import { seedListedShops } from "./listed-shops";
import { seedPackages } from "./packages";
import { seedPreDepartureChecklist } from "./pre-departure-checklist";
import { type SeedShape, seedDemoSchedule, shapeHas } from "./schedule";
import { DEMO_SHOP_BRAND, DEMO_SHOP_DESK, demoShopSwitches } from "./shop-brand";
import { seedStaffPortraits } from "./staff-portraits";
import { seedStaffProfiles } from "./staff-profiles";

/**
 * Demo data: the Blue Mantis shop in Key Largo, dated relative to now (ADR 20260724-per-visitor-demo-shops).
 * This file seeds the stable half (shop, staff, logins); `./schedule.ts` runs `THE_DAY`, whose order is the data:
 * steps read rows earlier ones inserted, and visual baselines are pixel-keyed to it. Add a scenario as a new
 * `seed-*.ts` module plus one `THE_DAY` entry (ADR 20261104-seed-is-one-context-and-named-sets).
 */

/** The canonical demo's addresses — `dev-credentials.ts` holds the sign-ins. */
const canonicalStaffEmail = (local: string) => `${local}@demo.invalid`;

function pairedWithCast<P>(staff: readonly P[]) {
  return staff.map((person, i) => ({
    person,
    def: mustExist(staffDefs[i], "a cast member for every staff row"),
  }));
}

export async function seedIfEmpty(db: DbExecutor): Promise<void> {
  if ((await db.$count(shops)) > 0) return;
  await seedDemo(db, "history");
}

/** The demo's dusk boat, for the close-out's carry-over read outside `src/db`. */
export { DEMO_SHOP_TIMEZONE, demoFinishedDuskDeparture } from "./clock";
/** A branded minted shop's colour (not the product's teal; white text reads on it), for `e2e/storefront-brand.spec.ts`. */
export { AT_SEA_DUSK_TITLE, MINTED_DEMO_BRAND_COLOR } from "./identifiers";
export { DEMO_SHOP_BRAND } from "./shop-brand";

/**
 * The brand a minted demo wears on request, so the brand spec proves the storefront follows the shop's choices.
 * The logo is a bundled frame distinct from the cover and site photos (`brand-photos.test.ts`).
 */
export const MINTED_DEMO_BRAND: Partial<typeof shops.$inferInsert> = {
  ...DEMO_SHOP_BRAND,
  brandColor: MINTED_DEMO_BRAND_COLOR,
  brandDisplayFont: "bricolage_grotesque",
  logoUrl: `/dive-sites/${encodeURIComponent("Sand Key Light 2005.jpg")}`,
};

/** Seed the canonical demo in a named shape (`SEED_SHAPES`); the stable half survives a reset. */
// length-ok: over the limit when the rule was set
export async function seedDemo(db: DbExecutor, shape: SeedShape): Promise<void> {
  const [shop] = await db
    .insert(shops)
    .values({
      name: "Blue Mantis Divers",
      slug: DEMO_SHOP_SLUG,
      ...DEMO_SHOP_BRAND,
      ...DEMO_SHOP_DESK,
      timezone: DEMO_SHOP_TIMEZONE,
      ...DEMO_SHOP_UNITS,
      // Onboarding finished, so Today does not ask the demo which currency it works in.
      unitsConfirmedAt: nowDate(),
      // Desk hours saved, so the storefront footer prints them; every Features switch starts on but the PADI checks (`demoShopSwitches`).
      deskHoursConfirmedAt: nowDate(),
      ...demoShopSwitches(),
      // The desk takes cards and cash, and every "due at the shop" says so
      //; a new shop says nothing until it chooses.
      deskPayment: "card_and_cash",
      // A front-desk address, not a person's — this is printed on the public
      // course pages, where it backs the "Get in touch" composer.
      contactEmail: demoEmail("front.desk"),
      // Front desk confirmed, the state a real shop reaches.
      contactEmailConfirmedAt: new Date("2026-07-01T12:00:00.000Z"),
      contactPhone: "+1 305 555 0142",
      // Seeded because the offline manifest renders them.
      emergencyReference: {
        lines: [
          // i18n-exempt: a shop types its own labels here, like its packing list.
          { label: "Recompression chamber", phone: "+1 305 555 0177" },
          // i18n-exempt: the shop's own words, not DiveDay's.
          { label: "Coast Guard (Sector Key West)", phone: "+1 305 555 0188" },
          // i18n-exempt: the shop's own words, not DiveDay's.
          { label: "DAN emergency hotline", phone: "+1 919 555 0111" },
        ],
        // Only the fallback now: a departure on a
        // boat prints that boat's own name, call sign and MMSI, seeded below.
        vessel: "Both boats keep VHF 16",
        shoreContact: "Front desk, +1 305 555 0142",
        plan: "Give O2, call the chamber first, then the Coast Guard on 16.",
      },
      // The canonical demo collects sales tax, so its report's "Tax collected" is real (`tax_cents` in history.ts).
      // `e2e/tax.spec.ts` covers the tax-off default on minted shops.
      taxEnabled: true,
      morningReportEnabled: true,
      // A real street exercises the address end to end without publishing anything actionable.
      addressStreet: "100 Ocean Drive",
      addressLocality: "Key Largo",
      addressRegion: "FL",
      addressPostalCode: "33037",
      addressCountry: "US",
      latitude: 25.0865,
      longitude: -80.4473,
      // The demo opts into nitrox so the rental-fit flow has something to show.
      rentalItems: [
        "bcd",
        "regulator",
        "wetsuit",
        "mask",
        "fins",
        "weights",
        "dive_computer",
        "gopro",
        // No drysuit on the demo's list: it is an add-on a
        // shop ticks for itself, and new shops start without it too.
        "nitrox",
      ],
      rentalPricing: {
        setCents: 4500,
        perItemCents: {
          bcd: 1500,
          regulator: 1500,
          wetsuit: 1200,
          mask: 400,
          fins: 400,
          weights: 500,
          dive_computer: 1000,
          gopro: 2000,
        },
        nitroxCents: 1200,
      },
      isDemo: true,
      hasShoreDiving: true,
      hasPoolDiving: true,
    })
    .returning();
  if (!shop) throw new Error("seed: failed to insert demo shop");

  await db.insert(boats).values([
    {
      id: DEMO_BOAT_IDS["Mantis I"],
      shopId: shop.id,
      name: "Mantis I",
      photoUrl: demoIllustration("fleet").url,
      capacity: DEMO_BOAT_CAPACITIES["Mantis I"],
      description:
        "The small boat — fourteen passenger places, plus room aboard for its three-person crew.",
      // Each hull's radio identity, for its departures' emergency card. Fictional, US MMSI range.
      callSign: "WDM2201",
      mmsi: "338055502",
    },
    {
      id: DEMO_BOAT_IDS["Mantis II"],
      shopId: shop.id,
      name: "Mantis II",
      photoUrl: demoIllustration("boat").url,
      capacity: DEMO_BOAT_CAPACITIES["Mantis II"],
      description:
        "The big boat: camera table, warm freshwater showers, and a ladder on each side.",
      callSign: "WDM2202",
      mmsi: "338055501",
      workingChannel: "VHF 68",
      // Papers dated past `BOAT_PAPER_HORIZON_DAYS`, so none raises an errand. Fictional.
      certifiedPassengers: DEMO_BOAT_CAPACITIES["Mantis II"],
      certifiedTotalPersons: DEMO_BOAT_CAPACITIES["Mantis II"] + 3,
      coiExpiresOn: dateAt(730),
      inspectionDueOn: dateAt(240),
      registrationExpiresOn: dateAt(300),
      insuranceExpiresOn: dateAt(200),
    },
  ]);

  await db.insert(waiverTemplates).values({
    shopId: shop.id,
    title: "Blue Mantis Diving Release",
    version: 1,
    body: DEFAULT_WAIVER_BODY,
    createdAt: nowDate(),
  });

  const staff = await db
    .insert(peopleWithRemoved)
    .values(
      staffDefs.map((s) => ({
        shopId: shop.id,
        fullName: s.fullName,
        email: canonicalStaffEmail(s.local),
        emergencyContactName: s.emergencyContact?.[0] ?? null,
        emergencyContactPhone: s.emergencyContact?.[1] ?? null,
        // Two of six said yes to being named, so both states show; languages: see `staffDefs`.
        crewPublicConsentAt: s.namedToDivers ? nowDate() : null,
        // Paired with the stamp by a check constraint; the stored name is the default the cast would keep.
        crewPublicName: s.namedToDivers ? crewPublicNameToStore(null, s.fullName) : null,
      })),
    )
    .returning();

  await db.insert(personRoles).values(
    pairedWithCast(staff).flatMap(({ person, def }) =>
      def.roles.map((role) => ({
        personId: person.id,
        role,
      })),
    ),
  );

  // Staff sign in through the demo bypass token, so "password" stops working if `isDemo` is turned off.
  // Cost 4 keeps seeding fast; real account flows use a production cost.
  const logins = Object.values(DEV_STAFF_LOGINS);
  const accountRows = logins.map(async (login) => {
    const person = staff.find((p) => p.email === login.email);
    if (!person) throw new Error(`seed: no staff person for ${login.email}`);
    return {
      personId: person.id,
      email: login.email,
      hashedPassword: await hash(crypto.randomUUID(), 4),
    };
  });
  // The fan-out is bcrypt, not queries: one `.values()` insert.
  const accounts = await Promise.all(accountRows); // diveday:allow-db-concurrency: bcrypt, not queries
  await db.insert(userAccounts).values(accounts);

  await seedStaffPortraits(
    db,
    shop.id,
    pairedWithCast(staff).map(({ person, def }) => ({ id: person.id, local: def.local })),
  );
  await seedStaffProfiles(
    db,
    shop.id,
    pairedWithCast(staff).map(({ person, def }) => ({ id: person.id, local: def.local })),
  );
  // Checklist items are settings (ADR 20260824-pre-departure-safety-check): seeded once, before the dawn boat records against them.
  await seedPreDepartureChecklist(db, shop.id);
  // Packages are configuration a reset leaves; before the schedule, whose regular holds a card.
  await seedPackages(db, shop.id);
  await seedDemoSchedule(db, shop.id, shape, { initialStaffRota: true });
  // Pay-at-booking in Stripe test mode, when configured (ADR
  // 20261009-demo-test-mode-payments); nothing otherwise.
  await syncDemoStripeAccount(db, shop.id);

  // A backup destination is a settings row outside the resettable schedule (ADR 20260804-shop-owned-backup-export).
  await seedBackup(db, shop.id);
  // Two listed shops beside a demo no listing may show. Stable half: real
  // rows a reset never touches.
  await seedListedShops(db);
}

/**
 * Mint a disposable `isDemo` shop with the full dataset (ADR 20260724-per-visitor-demo-shops). Staff emails are
 * namespaced under the slug; sign-in uses the `isDemo` bypass token. Names carry no random suffix, so
 * `insertDemoShop` retries a collision.
 */

/** Name attempts before giving up: five collisions in a row means something is wrong. */
const DEMO_IDENTITY_ATTEMPTS = 5;

/** Insert the shop row, regenerating the whole identity on a collision, since staff emails derive from the slug. */
async function insertDemoShop(db: DbExecutor, pinnedSlug?: string, brand = false, isDemo = true) {
  let lastError: unknown;
  for (let attempt = 0; attempt < DEMO_IDENTITY_ATTEMPTS; attempt += 1) {
    // A pinned slug collision is a leftover fixture: surface it, never rename.
    const identity = pinnedSlug ? pinnedDemoShopIdentity(pinnedSlug) : generateDemoShopIdentity();
    try {
      // Own savepoint: a taken slug would otherwise abort the caller's transaction and the retry with it.
      const [shop] = await db.transaction((savepoint) =>
        savepoint
          .insert(shops)
          .values({
            name: identity.name,
            slug: identity.slug,
            timezone: DEMO_SHOP_TIMEZONE,
            ...DEMO_SHOP_UNITS,
            // Units and front-desk address left unconfirmed: the one fixture that can honestly show those states.
            contactEmail: identity.emailFor("hello"),
            contactEmailConfirmedAt: new Date("2026-07-01T12:00:00.000Z"),
            contactPhone: "+1 305 555 0142",
            // A minted shop needs an address, or the catalog's distance sort renders "Shop location required".
            // The shop's own detail, so `/api/test/reset` keeps it (`RESET_KEEPS`).
            addressStreet: "100 Ocean Drive",
            addressLocality: "Key Largo",
            addressRegion: "FL",
            addressPostalCode: "33037",
            addressCountry: "US",
            latitude: 25.0865,
            longitude: -80.4473,
            rentalItems: [
              "bcd",
              "regulator",
              "wetsuit",
              "mask",
              "fins",
              "weights",
              "dive_computer",
              "gopro",
              "nitrox",
            ],
            rentalPricing: {
              setCents: 4500,
              perItemCents: {
                bcd: 1500,
                regulator: 1500,
                wetsuit: 1200,
                mask: 400,
                fins: 400,
                weights: 500,
                dive_computer: 1000,
                gopro: 2000,
              },
              nitroxCents: 1200,
            },
            isDemo,
            ...demoShopSwitches(),
            hasShoreDiving: true,
            hasPoolDiving: true,
            ...(brand ? MINTED_DEMO_BRAND : {}),
          })
          .returning(),
      );
      if (!shop) throw new Error("createDemoShop: failed to insert shop");
      return { shop, identity };
    } catch (error) {
      if (!violatesUniqueIndex(error, "shops_slug_key")) throw error;
      lastError = error;
    }
  }
  throw new Error(
    `createDemoShop: no free demo shop name after ${DEMO_IDENTITY_ATTEMPTS} attempts`,
    { cause: lastError },
  );
}

export async function createDemoShop(
  db: DbExecutor,
  /**
   * `brand` dresses the shop in `MINTED_DEMO_BRAND`; off, it is blank shop-wide config.
   * `demo: false` mints a real-shaped shop for e2e; only `fixtureSignIn` lets its staff in.
   */
  opts: {
    shape?: SeedShape;
    slug?: string;
    brand?: boolean;
    demo?: boolean;
    onTiming?: (phase: string, durationMs: number) => void;
  } = {},
): Promise<{ slug: string; ownerEmail: string }> {
  const shape = opts.shape ?? "history";
  let phaseStart = opts.onTiming ? performance.now() : 0;
  const mark = (phase: string) => {
    if (!opts.onTiming) return;
    const now = performance.now();
    opts.onTiming(phase, now - phaseStart);
    phaseStart = now;
  };
  // Fleet-wide cap: evict the longest-idle minted demos first (an IP-rotating visitor beats the rate limit).
  await enforceMintedDemoCap(db);
  mark("mint.cap");

  const { shop, identity } = await insertDemoShop(db, opts.slug, opts.brand, opts.demo !== false);

  await db.insert(boats).values([
    {
      shopId: shop.id,
      name: "Mantis I",
      photoUrl: shop.isDemo ? demoIllustration("fleet").url : null,
      capacity: DEMO_BOAT_CAPACITIES["Mantis I"],
      description:
        "The small boat — fourteen passenger places, plus room aboard for its three-person crew.",
      // Each hull's radio identity, for its departures' emergency card. Fictional, US MMSI range.
      callSign: "WDM2201",
      mmsi: "338055502",
    },
    {
      shopId: shop.id,
      name: "Mantis II",
      photoUrl: shop.isDemo ? demoIllustration("boat").url : null,
      capacity: DEMO_BOAT_CAPACITIES["Mantis II"],
      description:
        "The big boat: camera table, warm freshwater showers, and a ladder on each side.",
      callSign: "WDM2202",
      mmsi: "338055501",
      workingChannel: "VHF 68",
      // Papers dated past `BOAT_PAPER_HORIZON_DAYS`, so none raises an errand. Fictional.
      certifiedPassengers: DEMO_BOAT_CAPACITIES["Mantis II"],
      certifiedTotalPersons: DEMO_BOAT_CAPACITIES["Mantis II"] + 3,
      coiExpiresOn: dateAt(730),
      inspectionDueOn: dateAt(240),
      registrationExpiresOn: dateAt(300),
      insuranceExpiresOn: dateAt(200),
    },
  ]);

  await db.insert(waiverTemplates).values({
    shopId: shop.id,
    title: DEFAULT_WAIVER_TITLE,
    version: 1,
    body: DEFAULT_WAIVER_BODY,
    createdAt: nowDate(),
  });

  const staff = await db
    .insert(peopleWithRemoved)
    .values(
      staffDefs.map((s) => ({
        shopId: shop.id,
        fullName: s.fullName,
        email: identity.emailFor(s.local),
        emergencyContactName: s.emergencyContact?.[0] ?? null,
        emergencyContactPhone: s.emergencyContact?.[1] ?? null,
        // No `languages` or `namedToDivers`: a minted shop is blank config for tests (ADR 20260815-per-test-private-shops).
      })),
    )
    .returning();

  await db
    .insert(personRoles)
    .values(
      pairedWithCast(staff).flatMap(({ person, def }) =>
        def.roles.map((role) => ({ personId: person.id, role })),
      ),
    );

  // Placeholder hashes: every demo sign-in uses the isDemo bypass token, so these
  // accounts never need a password that matches.
  const accountRows = pairedWithCast(staff).map(async ({ person, def }) => ({
    personId: person.id,
    email: identity.emailFor(def.local),
    hashedPassword: await hash(crypto.randomUUID(), 4),
  }));
  // Same shape as `seedDemo`'s above, and the same acknowledgement.
  const accounts = await Promise.all(accountRows); // diveday:allow-db-concurrency: bcrypt, not queries
  await db.insert(userAccounts).values(accounts);

  // The canonical demo's roster day, so a minted shop's rostering is not empty (ADR 20260815-per-test-private-shops).
  await seedStaffPortraits(
    db,
    shop.id,
    pairedWithCast(staff).map(({ person, def }) => ({ id: person.id, local: def.local })),
  );
  await seedStaffProfiles(
    db,
    shop.id,
    pairedWithCast(staff).map(({ person, def }) => ({ id: person.id, local: def.local })),
  );
  // Before the schedule, whose dawn boat records against the checklist.
  await seedPreDepartureChecklist(db, shop.id);
  mark("mint.core");
  // A `lean` test shop starts with nothing on sale (`e2e/package-purchase.spec.ts`).
  if (shapeHas(shape, "history")) await seedPackages(db, shop.id);
  mark("mint.packages");
  await seedDemoSchedule(db, shop.id, shape, {
    initialStaffRota: true,
    onTiming: opts.onTiming,
  });
  mark("mint.schedule");

  return { slug: shop.slug, ownerEmail: identity.emailFor("dana") };
}

export { bringDemoBoatsAtSeaHome } from "./boat-at-sea";
export { demoTodayDepartureStart } from "./clock";
/** The demo-shop lifecycle (`./demo-lifecycle.ts`), so `@/db/seed` stays the one import. */
export {
  DEFAULT_DEMO_SHOP_MAX_LIVE,
  DEFAULT_DEMO_TTL_MS,
  deleteDemoShopCascade,
  enforceMintedDemoCap,
  purgeMintedDemoShops,
  reapExpiredDemoShops,
} from "./demo-lifecycle";
export {
  type ClearedDemoSchedule,
  clearDemoSchedule,
  resetDemoSchedule,
} from "./demo-schedule-reset";
export { DEMO_RECAP_BOOKING_ID } from "./identifiers";
export { dressPreviewShop, PREVIEW_SAMPLE_BOATS } from "./preview-day";
export { seedRecentRecaps } from "./recent-recaps";
export { SEED_SHAPES, type SeedShape, seedDemoSchedule, shapeHas } from "./schedule";
export { syncDemoShopBrand, syncDemoShopPackingCopy, syncDemoShopWelcome } from "./shop-brand";
