import { hash } from "bcryptjs";
import { demoIllustration } from "@/content/demo-illustrations";
import type { DbExecutor } from "@/db/client";
import { DEMO_SHOP_SLUG } from "@/db/demo/demo-shop";
import { DEV_STAFF_LOGINS } from "@/db/demo/dev-credentials";
import { syncDemoStripeAccount } from "@/db/money/stripe-accounts";
import { isUniqueConstraintViolation } from "@/db/platform/query-helpers";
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
 * Demo data: one Key Largo shop with staff, customers, and a week of trips.
 * Dates are relative to "now" so the schedule always shows upcoming trips.
 * The seeded Blue Mantis shop backs the customer-facing demo experience in
 * every environment (docs ADR 20260718-production-demo-seed).
 *
 * **The order the scenarios run in is the data.** This file seeds the stable
 * half (shop, staff, logins); the resettable day is `./schedule.ts`, which
 * builds one typed context (the board) and then runs `THE_DAY`, an ordered list
 * of steps each in the `demo` or the `history` set. Several read rows an
 * earlier one inserted (the roster indexes into `customerDefs`, the trips index
 * into the sites, the payments index into the bookings). Reordering them, or
 * moving work between them, changes what the demo shop contains — and the e2e
 * fleet's visual baselines are pixel-keyed to it. Add a scenario as a new
 * `seed-*.ts` module and one entry in `THE_DAY`, never by wedging rows into an
 * existing one (ADR 20261104-seed-is-one-context-and-named-sets).
 *
 * | Module | The shop story it seeds |
 * | --- | --- |
 * | `./clock.ts` | every date in the demo, anchored to the frozen clock |
 * | `./cast.ts` | the divers on file, in the order the rosters index into |
 * | `./waiver-versions.ts` | the release's own version history — two superseded wordings behind the current one |
 * | `./more-trips.ts` | the rest of the month's board beyond today's three headline boats |
 * | `./nitrox.ts` | EANx cards and the per-dive gas the wreck charter gates on |
 * | `./rental-fit.ts` | divers' saved sizes, so the gear locker has something to pull |
 * | `./gear.ts` | the rental fleet on the wall — tagged units, service clocks, a few reserved for the wreck trip |
 * | `./course-inquiries.ts` | date interests for courses off the public pages, in all three `person_id` states |
 * | `./course-materials.ts` | the links behind two courses' learning materials, and one student marked done |
 * | `./front-desk.ts` | the desk's own day: walk-ins, wait lists, inquiries, tips |
 * | `./course-photos.ts` | a species photo of its own on every course, so the storefront reads as a shop and not a template |
 * | `./packages.ts` | two dive packages on sale, so the public Packages tab and price list have something to show |
 * | `./history.ts` | the trailing quarter that gives owner reporting something to report |
 * | `./sailed-records.ts`, `./returning-divers.ts` | completed dive days and the regulars who sailed before coming back |
 * | `./rental-fleet.ts`, `./rental-history.ts` | a fleet sized for two boats and its returned equipment |
 * | `./counter-receipts.ts`, `./collection-history.ts`, `./booking-collections.ts` | local sales and the dated, non-duplicated collections behind the money |
 * | `./cert-gates.ts` | the boats a card can be refused on, one gate each, and the course carve-out |
 * | `./buddy-teams.ts` | two buddy teams on today's reef boat, plus the odd-roster remainder; the dawn boat's divers paired at the dock |
 * | `./demo-lifecycle.ts` | minting, reaping, and capping throwaway demo shops |
 * | `./backup.ts` | the shop-owned backup destination and its weekly delivery history |
 * | `./orders.ts` | the billing states past "paid": open, part-paid, refunded, void, written off |
 * | `./desk-trail.ts` | the notes and activity behind today's reef boat, so its Guests tab has a history |
 * | `./desk-handoff.ts` | the morning's desk acts on that same boat, the owner's read mark behind them, and the two divers who said the crew may know it is their first trip |
 * | `./sightings.ts` | a month of the crew's sighting log on Molasses and French, so "Seen here in the last 30 days" is a real beat on the demo's trip pages |
 * | `./diver-trail.ts` | the same table read the other way round — what the desk has done about eight of the cast, so a diver's record opens on a history rather than an empty Activity panel |
 * | `./dive-site-catalog.ts` | DiveDay's published dive-site templates — shared by every shop, never this one's |
 * | `./self-declared.ts` | the two list joiners who said what they can dive, so the marks a staffer reads before a blast are ever rendered |
 * | `./trip-legs.ts` | how far the boat really runs on the three departures where it is not the shop's usual twenty minutes |
 * | `./waiver-evidence.ts` | when releases were really signed, and which of them carry an integrity seal |
 *
 * There is no `seed-reviews.ts`:
 * verified diver reviews and the post-trip tips the recap collects are written by
 * `./history.ts` (`reviewRows` and `tipRows`, at the end of the file), because
 * both hang off a booking on a departure that has already sailed. A row here
 * naming a file that does not exist is worse than no row — it sent a session
 * looking for the demo's missing tips in a module nobody ever wrote.
 *
 * `./recent-recaps.ts` is deliberately **not** in this table, though
 * `THE_DAY` calls it in the `history` set. It is a keeper, run by the daily
 * demo-refresh pass (`src/db/demo/demo-refresh.ts`), for the tips and reviews that go
 * missing as the demo ages past the instant this seed ran — read its docstring
 * before assuming it belongs here.
 *
 * The public surface is unchanged: `@/db/seed` still exports everything it
 * always did, including the lifecycle helpers re-exported at the bottom.
 */

/** The canonical demo's addresses — `dev-credentials.ts` holds the sign-ins. */
const canonicalStaffEmail = (local: string) => `${local}@demo.invalid`;

export async function seedIfEmpty(db: DbExecutor): Promise<void> {
  if ((await db.$count(shops)) > 0) return;
  await seedDemo(db, "history");
}

/**
 * The demo's dusk boat, by title and clock, for the close-out's carry-over read
 * (`src/features/day/today/closeout-reader.ts`), which lives outside `src/db`.
 */
export { DEMO_SHOP_TIMEZONE, demoFinishedDuskDeparture } from "./clock";
/**
 * The colour a branded minted shop wears: mantis green, chosen because it is
 * not the product's teal and dark enough for white text as typed. Exported for
 * `e2e/storefront-brand.spec.ts`, which proves the storefront wears it.
 */
export { AT_SEA_DUSK_TITLE, MINTED_DEMO_BRAND_COLOR } from "./identifiers";
export { DEMO_SHOP_BRAND } from "./shop-brand";

/**
 * **The brand a visitor’s minted demo wears, and a visual or brand spec can request**: Blue Mantis's profile, in a different colour, face and logo, so
 * the brand spec proves the storefront follows the shop's own choices rather
 * than the canonical demo's. Left off, a minted shop is blank shop-wide config,
 * which is what behavioural fixtures expect.
 *
 * The logo is a bundled frame, as the cover photo is, because the fleet
 * configures no media storage, so an upload through the form is refused. A
 * different frame from the cover and from every seeded site's lead photo, so
 * the tile reads as its own picture (`brand-photos.test.ts` holds it).
 */
export const MINTED_DEMO_BRAND: Partial<typeof shops.$inferInsert> = {
  ...DEMO_SHOP_BRAND,
  brandColor: MINTED_DEMO_BRAND_COLOR,
  brandDisplayFont: "bricolage_grotesque",
  logoUrl: `/dive-sites/${encodeURIComponent("Sand Key Light 2005.jpg")}`,
};

/**
 * The stable half of the demo: the shop, its default waiver template, its
 * staff, and their logins. Seeded once and left alone — resetting the demo
 * playground never touches these, so a signed-in demo session survives a reset
 * (docs ADR 20260718-demo-mode).
 */
/** Seed the canonical demo in a named shape (`SEED_SHAPES`). */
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
      // **Blue Mantis finished its own onboarding**, like the trading shop it
      // is meant to portray. Without this the queue asks it which currency it
      // works in on every screenshot ever taken of Today, which is the same
      // "a demo shouting about its own broken setup is a worse demo" the
      // trouble-state facts already avoid.
      unitsConfirmedAt: nowDate(),
      // Its desk hours are its own, saved (the default 08:00 to 18:00), so the storefront footer
      // prints them. Every Features switch starts on for every shop, so the demo exercises all of
      // them, but for the PADI checks (`demoShopSwitches`).
      deskHoursConfirmedAt: nowDate(),
      ...demoShopSwitches(),
      // The desk takes cards and cash, and every "due at the shop" says so
      //; a new shop says nothing until it chooses.
      deskPayment: "card_and_cash",
      // A front-desk address, not a person's — this is printed on the public
      // course pages, where it backs the "Get in touch" composer.
      contactEmail: demoEmail("front.desk"),
      // The demo shop's front desk is confirmed: it is the state a real shop
      // reaches after opening the link, and the one the settings
      // capture should show.
      contactEmailConfirmedAt: new Date("2026-07-01T12:00:00.000Z"),
      contactPhone: "+1 305 555 0142",
      // The numbers a divemaster needs with a diver on the deck and no signal.
      // Seeded because the offline manifest renders them, so an unseeded shop
      // would photograph its own empty state on every capture of that page.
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
      // **The canonical demo collects sales tax.** Every other shop starts with
      // this off (the column's default, and what a minted demo keeps) — but the
      // demo is a shop that has been running for a quarter, and its own report
      // has a "Tax collected" tile that would otherwise be a permanent $0.00.
      // Its seeded invoices carry the matching `tax_cents` (history.ts).
      //
      // Turning it on is what makes the staff invoice form ask for a customer
      // billing address, so `orders?add=1` prefills the demo's own address for
      // it — see that page. `e2e/tax.spec.ts` drives freshly minted shops,
      // so the "a shop starts with tax off" case still has a fixture.
      taxEnabled: true,
      morningReportEnabled: true,
      // A real street exercises the address end to end (structured data,
      // settings form) without publishing anything a search engine could act
      // on for a demo fixture.
      addressStreet: "100 Ocean Drive",
      addressLocality: "Key Largo",
      addressRegion: "FL",
      addressPostalCode: "33037",
      addressCountry: "US",
      latitude: 25.0865,
      longitude: -80.4473,
      // Rents the core kit plus the GoPro and fills nitrox, and prices them:
      // a full set is cheaper than the pieces, each piece has its own price, and
      // nitrox is a per-dive surcharge. Divers see these when they set their
      // rental fit. Most real shops leave nitrox unticked (default off) — the
      // demo shop opts in so the flow has something to demonstrate.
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
      // The big boat carries its papers, so the finished dawn departure's
      // safety snapshot copies real boat data. Every date sits past its paper's horizon
      // (`BOAT_PAPER_HORIZON_DAYS`: 90 days for the certificate and inspection, 60 for
      // registration and insurance), so none raises an errand on Today or a manifest line.
      // Mantis I carries none, as before. Fictional.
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
        // Their own answer about being named to divers.
        // Two of the six, so the demo shows a shop where some people said yes
        // and some did not. Languages are deliberately not seeded beside it --
        // see `staffDefs`.
        crewPublicConsentAt: s.namedToDivers ? nowDate() : null,
        // Paired with the stamp by a check constraint, and by the same rule a
        // person's own consent form follows: the name divers see is stored, not
        // derived at render time. The demo cast is all
        // given-name-first, so the default is what they would have kept.
        crewPublicName: s.namedToDivers ? crewPublicNameToStore(null, s.fullName) : null,
      })),
    )
    .returning();

  await db.insert(personRoles).values(
    staff.flatMap((person, i) =>
      staffDefs[i].roles.map((role) => ({
        personId: person.id,
        role,
      })),
    ),
  );

  // Staff sign-in accounts use the demo bypass token rather than storing that
  // public password as a real credential. This keeps the bypass scoped to the
  // demo shop: if a test or operator turns isDemo off, "password" no longer
  // authenticates these accounts. Cost 4 keeps seeding fast in tests; real
  // account creation flows must use a production-grade cost.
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
  // Hoisted so the acknowledgement below fits on the line the check reads. The
  // fan-out is over bcrypt, not over queries: it awaits `hash()` for a handful
  // of logins and hands one array to one `.values()`.
  const accounts = await Promise.all(accountRows); // diveday:allow-db-concurrency: bcrypt, not queries
  await db.insert(userAccounts).values(accounts);

  await seedStaffPortraits(
    db,
    shop.id,
    staff.map((person, index) => ({ id: person.id, local: staffDefs[index].local })),
  );
  await seedStaffProfiles(
    db,
    shop.id,
    staff.map((person, index) => ({ id: person.id, local: staffDefs[index].local })),
  );
  // The shop's own checklist items are settings, not schedule (ADR
  // 20260824-pre-departure-safety-check): seeded once here, never re-seeded by
  // a reset, which is why it is not inside seedDemoSchedule. Before it, so the
  // finished dawn boat can record its check against them.
  await seedPreDepartureChecklist(db, shop.id);
  // Stable half: packages are shop configuration a reset leaves standing.
  // Before the schedule, whose regular holds a card from one of them
  // (src/db/seed/booth.ts).
  await seedPackages(db, shop.id);
  await seedDemoSchedule(db, shop.id, shape, { initialStaffRota: true });
  // Pay-at-booking in Stripe test mode, when configured (ADR
  // 20261009-demo-test-mode-payments); nothing otherwise.
  await syncDemoStripeAccount(db, shop.id);

  // Stable half, like staff and their shifts: a backup destination is a
  // settings row a demo visitor cannot break, so it lives outside the
  // resettable schedule (ADR 20260804-shop-owned-backup-export).
  await seedBackup(db, shop.id);
  // Two listed shops beside a demo no listing may show. Stable half: real
  // rows a reset never touches.
  await seedListedShops(db);
}

/**
 * Mint a brand-new, self-contained demo shop with a generated identity and the
 * full demo dataset, and return how to sign into it. This is what "Try the live
 * demo" creates now: each visitor gets their own disposable `isDemo` shop instead
 * of sharing the canonical blue-mantis fixture (ADR 20260724-per-visitor-demo-shops).
 *
 * The staff are the same friendly cast as the canonical demo (Dana/Marcus/Keiko/
 * Sal) so the demo banner and role switcher read identically, but their emails
 * are namespaced under the unique slug so they never collide on the global
 * `user_accounts.email` index. Sign-in for every role goes through the `isDemo`
 * bypass token (src/db/certifications/credentials.ts), so no real password is minted or stored.
 *
 * Demo names carry no random suffix any more (src/lib/demo/demo-identity.ts): the
 * visitor sees a slug and a sign-in address a real shop could have. That trades
 * an astronomically-unlikely collision for a merely-rare one, so
 * `insertDemoShop` below retries on the unique violation instead of assuming it
 * away.
 */

/**
 * How many names to try before giving up. Each attempt draws from
 * {@link DEMO_NAME_COMBINATIONS} against a live population bounded by
 * `enforceMintedDemoCap`, so the chance of even one collision is small and of
 * five in a row is negligible — five is "something is actually wrong", not
 * "unlucky", and failing there beats spinning.
 */
const DEMO_IDENTITY_ATTEMPTS = 5;

/**
 * Insert the shop row under a freshly-minted identity, regenerating the *whole*
 * identity on a name collision — never patching the slug alone, since every
 * staff email is derived from it and would otherwise disagree with the shop.
 */
async function insertDemoShop(db: DbExecutor, pinnedSlug?: string, brand = false, isDemo = true) {
  let lastError: unknown;
  for (let attempt = 0; attempt < DEMO_IDENTITY_ATTEMPTS; attempt += 1) {
    // A pinned identity has nothing to retry *to* — it is the caller's own
    // name, and colliding with it means the previous test's shop is still
    // there, which is a fixture bug to surface rather than rename around.
    const identity = pinnedSlug ? pinnedDemoShopIdentity(pinnedSlug) : generateDemoShopIdentity();
    try {
      const [shop] = await db
        .insert(shops)
        .values({
          name: identity.name,
          slug: identity.slug,
          timezone: DEMO_SHOP_TIMEZONE,
          ...DEMO_SHOP_UNITS,
          // **Deliberately left unconfirmed**, unlike the canonical demo above.
          // A minted shop genuinely has not answered the units question, and
          // pre-answering it on the shop's behalf would make the one fixture
          // that can honestly show that state unable to. The
          // visual capture of the queue's units row takes a minted shop for
          // exactly this reason.
          // Left unconfirmed, like the units above and for the same reason: a
          // shop that has just typed its front-desk address genuinely has not
          // proved it reads it, and this is the fixture that can honestly show
          // that state.
          contactEmail: identity.emailFor("hello"),
          contactEmailConfirmedAt: new Date("2026-07-01T12:00:00.000Z"),
          contactPhone: "+1 305 555 0142",
          // The canonical demo's own address, and for the canonical demo's own
          // reason: a real street exercises the address end to end (structured
          // data, the settings form, the site catalog's distance sort) without
          // publishing anything a search engine could act on for a fixture.
          //
          // A minted shop used to have none, which is not the same kind of gap
          // as the unconfirmed units above. Units are a *question the shop has
          // not answered yet*, and the setup queue exists to ask it. An absent
          // address is a **wall**: `dive-sites?view=catalog` cannot sort
          // DiveDay's published sites by distance from nowhere, so it renders
          // "Shop location required" instead of the catalog — and every visitor
          // who minted a demo to look around hit that instead of the feature.
          // It is also the shop's own detail rather than the demo data's, so
          // `/api/test/reset` leaves it alone (`RESET_KEEPS`).
          //
          // Key Largo, not the shop's timezone guessed into a city: minting
          // writes a shop the seed already knows everything about, which is the
          // opposite of the case `shops.address_street`'s comment protects —
          // a *real* shop still fills its own address in and never has one
          // guessed on its behalf.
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
        .returning();
      if (!shop) throw new Error("createDemoShop: failed to insert shop");
      return { shop, identity };
    } catch (error) {
      if (!isUniqueConstraintViolation(error)) throw error;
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
   * `brand` dresses the shop in `MINTED_DEMO_BRAND` (a logo, a cover photo,
   * badges, a colour and a display face), for the profile row's capture and
   * the storefront brand spec.
   * Left off, a minted shop is blank shop-wide config, as every behavioural
   * spec expects.
   *
   * `demo: false` mints a real-shaped shop for the e2e harness, so the first-run
   * checklist, trial row and payments row render. Only `fixtureSignIn` lets its staff in.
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
  // Aggregate storage cap: the per-IP rate limit
  // bounds one visitor's burst but not the fleet-wide total, so an IP-rotating
  // attacker could pile up minted shops between reaper passes. Before
  // minting, evict the longest-idle minted demos so the live count never exceeds the
  // ceiling — the canonical demo and real shops are never eligible (see below).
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
      // The big boat carries its papers, so the finished dawn departure's
      // safety snapshot copies real boat data. Every date sits past its paper's horizon
      // (`BOAT_PAPER_HORIZON_DAYS`: 90 days for the certificate and inspection, 60 for
      // registration and insurance), so none raises an errand on Today or a manifest line.
      // Mantis I carries none, as before. Fictional.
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
        // **Deliberately not `languages` or `namedToDivers` here.** A minted
        // shop is a fresh tenant for tests that need blank shop-wide config
        // (ADR 20260815-per-test-private-shops) — `crew-languages.spec.ts`'s
        // second case is literally "a shop with no recorded languages shows no
        // line at all". The demo shop above carries the cast's languages and
        // consents; this path carries the people and nothing they configured.
      })),
    )
    .returning();

  await db
    .insert(personRoles)
    .values(
      staff.flatMap((person, i) =>
        staffDefs[i].roles.map((role) => ({ personId: person.id, role })),
      ),
    );

  // Placeholder hashes: every demo sign-in uses the isDemo bypass token, so these
  // accounts never need a password that matches.
  const accountRows = staff.map(async (person, i) => ({
    personId: person.id,
    email: identity.emailFor(staffDefs[i].local),
    hashedPassword: await hash(crypto.randomUUID(), 4),
  }));
  // Same shape as `seedDemo`'s above, and the same acknowledgement.
  const accounts = await Promise.all(accountRows); // diveday:allow-db-concurrency: bcrypt, not queries
  await db.insert(userAccounts).values(accounts);

  // The same day on the roster the canonical demo gets. Without it a minted
  // demo's rostering surface was empty — the cast was there, nobody was ever
  // working — and an e2e spec could not take a shop of its own to write a
  // shift into (ADR 20260815-per-test-private-shops).
  await seedStaffPortraits(
    db,
    shop.id,
    staff.map((person, index) => ({ id: person.id, local: staffDefs[index].local })),
  );
  await seedStaffProfiles(
    db,
    shop.id,
    staff.map((person, index) => ({ id: person.id, local: staffDefs[index].local })),
  );
  // A visitor's demo should carry the same owner-facing story as the
  // canonical demo, including sailed trips, tips, and reviews. Test-only
  // private shops can opt into the lean schedule when they need isolation
  // from history-only rows.
  // The same checklist the canonical demo keeps, for the same reason and in
  // the same place: before the schedule, whose dawn boat records against it.
  await seedPreDepartureChecklist(db, shop.id);
  mark("mint.core");
  // The canonical demo's two packages, for a visitor's demo too, before the
  // schedule whose regular holds a card. A private test shop mints `lean`
  // and starts with nothing on sale, which is the state
  // `e2e/package-purchase.spec.ts` begins from.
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
/**
 * The demo-shop lifecycle, re-exported so `@/db/seed` stays the one import for
 * everything about demo data. See `./demo-lifecycle.ts`.
 */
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
