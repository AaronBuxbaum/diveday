import { and, eq, isNotNull } from "drizzle-orm";
import { describe, expect, it, vi } from "vitest";
import * as readinessModule from "@/db/boarding/readiness";
import type { AppDb } from "@/db/client";
import { bookings, cards, courses, diveSites, tripDives, tripRequirements } from "@/db/schema";
import { createTrip, getTripRoster, listStaff, setTripCrew } from "@/db/trips/trips";
import { upcomingTripsWithCounts } from "@/db/trips/trips-queries.test-support";
import { createDiver } from "@/features/people/divers/store";
import type { CertificationLevel } from "@/lib/boarding/readiness";
import { nowDate, nowMs } from "@/lib/time/clock";
import { levelShort, NO_NITROX, noSpecialty } from "@/test/admission-refusals";
import { fileScopedShopContext } from "@/test/db";
import { insertCard } from "@/test/rows";
import { setDiveOneSite } from "@/test/substrate-fixtures/db/trip-dives-test-fixtures";
import { wholeCard } from "@/test/whole-card";
import { createBooking, createBookingParty } from "./bookings";
import { bookVisitor, seededContextFor, visitor } from "./bookings.test-support";

const ctx = fileScopedShopContext();
const seededContext = seededContextFor(ctx);

/**
 * The trip's own certification/specialty/nitrox gate at booking time (DOM-M6,
 * docs ADR 20260803-trip-admission-at-booking). Every door reaches it through
 * `createBookingRecord`, so these exercise it through the public form, the
 * party form, and a self-service reschedule; `seat-diver.test.ts` covers the
 * staff doors.
 */
describe("createBooking trip admission (the boat's own cert gate, DOM-M6)", () => {
  /** A verified card on file — evidence this shop has actually adjudicated. */
  async function card(
    db: AppDb,
    shopId: string,
    personId: string,
    overrides: Partial<typeof cards.$inferInsert> = {},
  ) {
    await insertCard(
      db,
      wholeCard({
        kind: "level",
        shopId,
        personId,
        agency: "padi",
        level: "open_water",
        identifier: `C-${Math.random().toString(36).slice(2, 10)}`,
        status: "verified",
        ...overrides,
      }),
    );
  }

  /** This trip now demands exactly this level and nothing else of its own. */
  async function demandOf(
    db: AppDb,
    shopId: string,
    tripId: string,
    level: CertificationLevel | null,
  ) {
    await db
      .update(tripRequirements)
      .set({
        minimumCertificationLevel: level,
        requiredSpecialties: [],
        requiresNitrox: false,
      })
      .where(and(eq(tripRequirements.tripId, tripId), eq(tripRequirements.shopId, shopId)));
  }

  async function diver(db: AppDb, shopId: string, email: string) {
    const person = await createDiver(db, { shopId, fullName: "Cass Marlin", email });
    if (!person) throw new Error("diver setup failed");
    return person;
  }

  it("sells the seat on the rung the booker typed, and keeps the claim", async () => {
    const { db, shop, open } = await seededContext();
    await demandOf(db, shop.id, open.id, "advanced_open_water");

    const outcome = await createBooking(db, {
      actor: "public",
      shopId: shop.id,
      tripId: open.id,
      fullName: "Wren Halloway",
      email: "wren-halloway@example.com",
      declared: { level: "advanced_open_water" },
    });
    expect(outcome.ok).toBe(true);
    if (!outcome.ok) return;

    // Written *after* the gate cleared: the claim is now the number the verify
    // queue works from before the dive date.
    const [card] = await db
      .select()
      .from(cards)
      .where(and(eq(cards.kind, "level"), eq(cards.personId, outcome.personId)));
    expect(card).toMatchObject({ level: "advanced_open_water", status: "pending" });
    expect(card?.selfDeclaredAt).toBeInstanceOf(Date);
  });

  it("refuses on the rung the booker typed, and writes nothing at all", async () => {
    const { db, shop, open } = await seededContext();
    await demandOf(db, shop.id, open.id, "advanced_open_water");
    const person = await diver(db, shop.id, "quiet-refusal@example.com");

    const outcome = await createBooking(db, {
      actor: "public",
      shopId: shop.id,
      tripId: open.id,
      fullName: "Cass Marlin",
      email: "quiet-refusal@example.com",
      declared: { level: "open_water" },
    });
    expect(outcome).toMatchObject({ ok: false, reason: "trip_prerequisite" });

    // The half that matters for an anonymous form: a submission that fails
    // leaves no mark on the record it was judged against, so nobody can edit a
    // stranger's certification history by guessing their email and failing.
    // No card of any kind.
    expect(await db.select().from(cards).where(eq(cards.personId, person.id))).toEqual([]);
  });

  it("refuses the carded diver whose level cannot reach the trip's, naming the gap", async () => {
    const { db, shop, open } = await seededContext();
    const person = await diver(db, shop.id, "cass@example.com");
    await card(db, shop.id, person.id, { level: "open_water" });
    await demandOf(db, shop.id, open.id, "advanced_open_water");

    const outcome = await createBooking(db, {
      actor: "staff",
      shopId: shop.id,
      tripId: open.id,
      personId: person.id,
    });
    expect(outcome).toEqual({
      ok: false,
      reason: "trip_prerequisite",
      refusal: [levelShort("advanced_open_water", "open_water")],
    });
    // Refused means refused: no seat, and nothing half-written.
    const rows = await db
      .select()
      .from(bookings)
      .where(and(eq(bookings.tripId, open.id), eq(bookings.personId, person.id)));
    expect(rows).toHaveLength(0);
  });

  it("admits the same diver once a card that reaches the bar is on file", async () => {
    const { db, shop, open } = await seededContext();
    const person = await diver(db, shop.id, "cass@example.com");
    await card(db, shop.id, person.id, { level: "advanced_open_water" });
    await demandOf(db, shop.id, open.id, "advanced_open_water");

    await expect(
      createBooking(db, { actor: "staff", shopId: shop.id, tripId: open.id, personId: person.id }),
    ).resolves.toMatchObject({ ok: true });
  });

  it("never refuses a diver this shop has no verified card for — the new customer still books", async () => {
    // The deliberate limit of this gate (H-20260724-certification-levels-agency-rules's settled trade-off, repeated in
    // the ADR): absence of evidence is not a refusal, or every first-time
    // diver would be locked out of a shop whose trips all state a level.
    const { db, shop, open } = await seededContext();
    await demandOf(db, shop.id, open.id, "advanced_open_water");

    await expect(bookVisitor(db, shop.id, open.id)).resolves.toMatchObject({ ok: true });
  });

  it("refuses on a specialty a dive site demands even though the trip itself demands none", async () => {
    // The itinerary's own gate: the Spiegel Grove site row carries AOW + Deep,
    // and reading only the trip's requirement row would miss it entirely.
    const { db, shop, open } = await seededContext();
    const [site] = await db
      .select()
      .from(diveSites)
      .where(and(eq(diveSites.shopId, shop.id), eq(diveSites.name, "Spiegel Grove")));
    if (!site) throw new Error("seeded Spiegel Grove site missing");
    await setDiveOneSite(db, open.id, site.id);
    await demandOf(db, shop.id, open.id, null);

    const person = await diver(db, shop.id, "cass@example.com");
    await card(db, shop.id, person.id, { level: "instructor" });

    expect(
      await createBooking(db, {
        actor: "staff",
        shopId: shop.id,
        tripId: open.id,
        personId: person.id,
      }),
    ).toMatchObject({
      ok: false,
      reason: "trip_prerequisite",
      refusal: [noSpecialty("deep")],
    });
  });

  it("reads every site the itinerary visits, not only the first — a diver fit for dive one but not dive two is refused", async () => {
    const { db, shop, open } = await seededContext();
    const [deepSite] = await db
      .select()
      .from(diveSites)
      .where(and(eq(diveSites.shopId, shop.id), eq(diveSites.name, "USCGC Duane")))
      .limit(1);
    if (!deepSite) throw new Error("seeded USCGC Duane site missing");
    // Dive two is the deep wreck; dive one (the trip's own shallow primary
    // site) is a reef any certified diver can dive.
    // `trip_dives` has no `shop_id` of its own — ownership is proven through
    // the trip it hangs off, and `getTripSiteRequirement`'s join asserts the
    // *site's* shop separately (the CR-007 house rule).
    await db.insert(tripDives).values({
      tripId: open.id,
      diveNumber: 9,
      diveSiteId: deepSite.id,
    });
    await demandOf(db, shop.id, open.id, null);

    const person = await diver(db, shop.id, "cass@example.com");
    await card(db, shop.id, person.id, { level: "open_water" });

    expect(
      await createBooking(db, {
        actor: "staff",
        shopId: shop.id,
        tripId: open.id,
        personId: person.id,
      }),
    ).toMatchObject({
      ok: false,
      reason: "trip_prerequisite",
      refusal: [levelShort("advanced_open_water", "open_water"), noSpecialty("deep")],
    });
  });

  it("believes each diver's own answer, not the booker's, across a party", async () => {
    // The gate used to read one declaration for a party of up to six, so it
    // screened one seat in four on the commonest shape at a Florida shop (ADR
    // 20260820-attested-at-booking-verified-at-boarding's amendment). Priya
    // books for herself and her two kids; those are three different cards.
    const { db, shop, open } = await seededContext();
    await demandOf(db, shop.id, open.id, "rescue");

    const outcome = await createBookingParty(db, [
      {
        actor: "public",
        shopId: shop.id,
        tripId: open.id,
        fullName: "Priya Booker",
        email: "priya-party@example.com",
        declared: { level: "rescue" },
        admissionGate: "advise",
      },
      {
        actor: "public",
        shopId: shop.id,
        tripId: open.id,
        fullName: "Kid One",
        email: "kid-one@example.com",
        declared: { level: "open_water" },
        admissionGate: "advise",
      },
    ]);
    if (!outcome.ok) throw new Error("expected both seats to be sold");
    // The booker clears the boat's requirement on her own answer; the second
    // diver does not, and is advised on theirs rather than on hers.
    expect(outcome.bookings[0]?.admissionAdvisory).toBeUndefined();
    expect(outcome.bookings[1]?.admissionAdvisory).toMatchObject([
      levelShort("rescue", "open_water"),
    ]);

    // And each claim landed on its own person, which is what the verify queue
    // works from before the dive date.
    const rows = await db
      .select({ level: cards.level, personId: cards.personId })
      .from(cards)
      .where(
        and(eq(cards.kind, "level"), eq(cards.shopId, shop.id), isNotNull(cards.selfDeclaredAt)),
      );
    const byPerson = new Map(rows.map((row) => [row.personId, row.level]));
    expect(byPerson.get(outcome.bookings[0]?.personId ?? "")).toBe("rescue");
    expect(byPerson.get(outcome.bookings[1]?.personId ?? "")).toBe("open_water");
  });

  it("advises instead of refusing when the caller asks it to, and still seats the party", async () => {
    // What the public booking form does: each diver is asked
    // what they hold and warned as they answer, so the *stop* earned nothing —
    // it only ever caught the diver who answered honestly and short, while
    // "Rather not say" and an inflated rung both walked through
    // (FU-20260820-the-sale-gate-bites-only-the-honest).
    const { db, shop, open } = await seededContext();
    const person = await diver(db, shop.id, "cass@example.com");
    await card(db, shop.id, person.id, { level: "open_water" });
    await demandOf(db, shop.id, open.id, "rescue");

    const outcome = await createBookingParty(db, [
      {
        actor: "public",
        shopId: shop.id,
        tripId: open.id,
        fullName: "Cass Marlin",
        email: "cass@example.com",
        // The shortfall has to rest on what this submitter typed — see the
        // H-20260803-booking-form-succeed-fail test below for what happens when it rests on the record.
        declared: { level: "open_water" },
        admissionGate: "advise",
      },
    ]);
    if (!outcome.ok) throw new Error("expected the seat to be sold");
    // Sold, and the unmet requirement handed back rather than thrown away, so
    // a caller can say what the trip asks.
    expect(outcome.bookings[0]?.admissionAdvisory).toMatchObject([
      levelShort("rescue", "open_water"),
    ]);
    const roster = await getTripRoster(db, shop.id, open.id);
    expect(roster.map((r) => r.person.fullName)).toContain("Cass Marlin");
  });

  it("keeps boarding untouched: an advised booking is still blocked at readiness", async () => {
    // The load-bearing half. The sale-time gate decides who may *buy*; nothing
    // about who may get on the boat moved, and `calculateReadiness` still
    // clears on a sighted card at or above the requirement.
    const { db, shop, open } = await seededContext();
    const person = await diver(db, shop.id, "shortcard@example.com");
    await card(db, shop.id, person.id, { level: "open_water" });
    await demandOf(db, shop.id, open.id, "rescue");

    const outcome = await createBookingParty(db, [
      {
        actor: "public",
        shopId: shop.id,
        tripId: open.id,
        fullName: "Cass Marlin",
        email: "shortcard@example.com",
        declared: { level: "open_water" },
        admissionGate: "advise",
      },
    ]);
    if (!outcome.ok) throw new Error("expected the seat to be sold");
    const readiness = await readinessModule.getBookingReadiness(
      db,
      shop.id,
      outcome.bookings[0]?.bookingId ?? "",
    );
    expect(readiness?.status).toBe("blocked");
    expect(readiness?.blockers).toContainEqual(
      expect.objectContaining({ code: "certification_insufficient" }),
    );
  });

  it("keeps H-20260803-booking-form-succeed-fail's refusal when the shortfall rests on the record, not on this submission", async () => {
    // H-20260803-booking-form-succeed-fail is Chosen and rejected "sell the seat, refuse at the dock" outright:
    // it "trades the oracle for a refund conversation and a diver who finds out
    // at the water". A returning regular does not re-answer a question the shop
    // already holds the answer to, so leaving the select alone is the modal
    // behaviour — and there is no warning that could have reached them, because
    // they typed nothing. They get the refusal, and their money stays in their
    // pocket. What advises is only the case H-20260803-booking-form-succeed-fail itself carves out: "a response
    // to what this submitter just typed".
    const { db, shop, open } = await seededContext();
    const person = await diver(db, shop.id, "regular@example.com");
    await card(db, shop.id, person.id, { level: "open_water" });
    await demandOf(db, shop.id, open.id, "rescue");

    const outcome = await createBookingParty(db, [
      {
        actor: "public",
        shopId: shop.id,
        tripId: open.id,
        fullName: "Cass Marlin",
        email: "regular@example.com",
        admissionGate: "advise",
      },
    ]);
    expect(outcome).toMatchObject({ ok: false, reason: "trip_prerequisite" });
  });

  it("keeps the refusal for a specialty or nitrox gate, which no diver can answer on this form", async () => {
    // The booking form has no specialty field and no nitrox field, so these are
    // the one arm of the sale-time gate nobody could ever talk past. Advising
    // them would remove the stop and put nothing in its place.
    const { db, shop, open } = await seededContext();
    await db
      .update(tripRequirements)
      .set({
        minimumCertificationLevel: null,
        requiredSpecialties: ["deep"],
        requiresNitrox: false,
      })
      .where(and(eq(tripRequirements.tripId, open.id), eq(tripRequirements.shopId, shop.id)));

    const outcome = await createBookingParty(db, [
      {
        actor: "public",
        shopId: shop.id,
        tripId: open.id,
        fullName: "Deep Hopeful",
        email: "deep-hopeful@example.com",
        declared: { level: "instructor" },
        admissionGate: "advise",
      },
    ]);
    expect(outcome).toMatchObject({ ok: false, reason: "trip_prerequisite" });
  });

  it("still refuses for every caller that has not asked to advise", async () => {
    const { db, shop, open } = await seededContext();
    const person = await diver(db, shop.id, "cass@example.com");
    await card(db, shop.id, person.id, { level: "open_water" });
    await demandOf(db, shop.id, open.id, "rescue");

    const outcome = await createBookingParty(db, [
      {
        actor: "public",
        shopId: shop.id,
        tripId: open.id,
        fullName: "Nora Quinn",
        email: visitor.email,
      },
      {
        actor: "public",
        shopId: shop.id,
        tripId: open.id,
        fullName: "Cass Marlin",
        email: "cass@example.com",
      },
    ]);
    expect(outcome).toMatchObject({
      ok: false,
      reason: "trip_prerequisite",
      failedIndex: 1,
      refusal: [levelShort("rescue", "open_water")],
    });
    // All-or-nothing: the first diver's seat rolls back with the second's refusal.
    const roster = await getTripRoster(db, shop.id, open.id);
    expect(roster.map((r) => r.person.fullName)).not.toContain("Nora Quinn");
  });

  // The diver has no move of their own
  // (ADR 20260821-the-diver-may-release-their-own-seat). The
  // property it proves is the destination trip's own gate, which `createBooking`
  // is now the only way to reach — and the seat the diver already holds
  // elsewhere is still none of that trip's business.
  it("refuses a trip this diver cannot qualify for, leaving a seat they hold elsewhere alone", async () => {
    const { db, shop, open } = await seededContext();
    const trips_ = await upcomingTripsWithCounts(db, shop.id);
    const night = trips_.find((t) => t.title.startsWith("Night Dive"));
    if (!night) throw new Error("night trip missing");
    const person = await diver(db, shop.id, "cass@example.com");
    await card(db, shop.id, person.id, { level: "open_water" });
    await demandOf(db, shop.id, night.id, null);
    const booked = await createBooking(db, {
      actor: "staff",
      shopId: shop.id,
      tripId: night.id,
      personId: person.id,
    });
    if (!booked.ok) throw new Error("setup booking failed");
    await demandOf(db, shop.id, open.id, "divemaster");

    expect(
      await createBooking(db, {
        actor: "staff",
        shopId: shop.id,
        tripId: open.id,
        personId: person.id,
      }),
    ).toMatchObject({ ok: false, reason: "trip_prerequisite" });
    const [original] = await db.select().from(bookings).where(eq(bookings.id, booked.bookingId));
    expect(original?.status).toBe("booked");
  });

  it("answers a full boat as full, never as a statement about the diver's cards", async () => {
    // Capacity is checked first on purpose: it is the cheaper answer and it
    // discloses nothing about the person behind a guessed email.
    const { db, shop, fullTrip } = await seededContext();
    const person = await diver(db, shop.id, "cass@example.com");
    await card(db, shop.id, person.id, { level: "open_water" });
    await demandOf(db, shop.id, fullTrip.id, "instructor");

    expect(
      await createBooking(db, {
        actor: "staff",
        shopId: shop.id,
        tripId: fullTrip.id,
        personId: person.id,
      }),
    ).toEqual({ ok: false, reason: "trip_full" });
  });

  it("does not judge a diver whose booking identity is unconfirmed by the matched record's cards", async () => {
    // H-20260724-one-person-per-email: the submitted name disagreed with the person already on that
    // email, so those cards may belong to somebody else entirely. Readiness
    // fails closed on the flag; admission simply declines to read the record.
    const { db, shop, open } = await seededContext();
    const person = await diver(db, shop.id, "shared@example.com");
    await card(db, shop.id, person.id, { level: "open_water" });
    await demandOf(db, shop.id, open.id, "divemaster");

    const outcome = await createBooking(db, {
      actor: "public",
      shopId: shop.id,
      tripId: open.id,
      fullName: "Someone Else Entirely",
      email: "shared@example.com",
    });
    expect(outcome).toMatchObject({ ok: true });
    const [row] = await db
      .select()
      .from(bookings)
      .where(and(eq(bookings.tripId, open.id), eq(bookings.personId, person.id)));
    expect(row?.identityUnconfirmedAt).not.toBeNull();
  });

  it("still admits when the card that would clear the bar is only awaiting verification", async () => {
    const { db, shop, open } = await seededContext();
    const person = await diver(db, shop.id, "cass@example.com");
    await card(db, shop.id, person.id, { level: "open_water" });
    await card(db, shop.id, person.id, { level: "advanced_open_water", status: "pending" });
    await demandOf(db, shop.id, open.id, "advanced_open_water");

    await expect(
      createBooking(db, { actor: "staff", shopId: shop.id, tripId: open.id, personId: person.id }),
    ).resolves.toMatchObject({ ok: true });
  });

  it("ignores a card staff have archived — a deleted row is not evidence of anything", async () => {
    const { db, shop, open } = await seededContext();
    const person = await diver(db, shop.id, "cass@example.com");
    await card(db, shop.id, person.id, { level: "instructor", deletedAt: nowDate() });
    await card(db, shop.id, person.id, { level: "open_water" });
    await demandOf(db, shop.id, open.id, "rescue");

    expect(
      await createBooking(db, {
        actor: "staff",
        shopId: shop.id,
        tripId: open.id,
        personId: person.id,
      }),
    ).toMatchObject({
      ok: false,
      reason: "trip_prerequisite",
      refusal: [levelShort("rescue", "open_water")],
    });
  });

  it("refuses a nitrox-gated trip for a carded diver holding no enriched-air card", async () => {
    const { db, shop, open } = await seededContext();
    const person = await diver(db, shop.id, "cass@example.com");
    await card(db, shop.id, person.id, { level: "instructor" });
    await db
      .update(tripRequirements)
      .set({ minimumCertificationLevel: null, requiresNitrox: true })
      .where(and(eq(tripRequirements.tripId, open.id), eq(tripRequirements.shopId, shop.id)));

    expect(
      await createBooking(db, {
        actor: "staff",
        shopId: shop.id,
        tripId: open.id,
        personId: person.id,
      }),
    ).toMatchObject({
      ok: false,
      reason: "trip_prerequisite",
      refusal: [NO_NITROX],
    });
  });

  /**
   * **Continuing education dives at the sites it certifies people for.**
   *
   * An AOW course's deep adventure dive happens at a site marked
   * `advanced_open_water`; a Deep specialty course at one that demands the Deep
   * card it is about to issue. Reading the itinerary's gate at enrolment
   * refused the students the course exists to create — and did it invisibly
   * (the trip page renders no site note on a course session) and unfixably
   * (`saveRequirementsAction` refuses to edit a course session's requirements
   * at all). On a course session the course's own `minimum_certification_level`
   * is the admission rule; readiness still shows the site's gate to the
   * instructor.
   */
  it("enrolls an Open Water diver in the AOW course whose dive site demands AOW", async () => {
    const { db, shop } = await seededContext();
    const [advancedSite] = await db
      .insert(diveSites)
      .values({
        shopId: shop.id,
        name: "Adventure Dive Wall",
        slug: "adventure-dive-wall",
        minimumCertificationLevel: "advanced_open_water",
        requiredSpecialties: ["deep"],
      })
      .returning();
    if (!advancedSite) throw new Error("gated site setup failed");
    const [course] = await db
      .insert(courses)
      .values({
        shopId: shop.id,
        title: "Advanced Open Water — admission test",
        slug: "aow-admission-test",
        agency: "padi",
        // The card this course *requires*, one rung below the card it issues —
        // and one rung below what its own dive site demands.
        minimumCertificationLevel: "open_water",
      })
      .returning();
    if (!course) throw new Error("course setup failed");
    const staff = await listStaff(db, shop.id);
    const instructor = staff.find((entry) => entry.roles.includes("instructor"));
    if (!instructor) throw new Error("seeded instructor missing");
    // 200 days out so the seeded instructor's calendar is clear whatever hour
    // the suite runs at — same reasoning as `introSession` above.
    const startsAt = new Date(nowMs() + 200 * 24 * 60 * 60 * 1000);
    const session = await createTrip(db, {
      shopId: shop.id,
      courseId: course.id,
      dives: [{ diveSiteId: advancedSite.id }],
      title: "AOW course — deep adventure dive",
      startsAt,
      endsAt: new Date(startsAt.getTime() + 5 * 60 * 60 * 1000),
      capacity: 6,
      plannedDives: 2,
    });
    if (!session) throw new Error("course session setup failed");
    if (!(await setTripCrew(db, shop.id, session.id, [instructor.person.id]))) {
      throw new Error("instructor assignment failed");
    }

    const person = await diver(db, shop.id, "student@example.com");
    await card(db, shop.id, person.id, { level: "open_water" });

    expect(
      await createBooking(db, {
        actor: "staff",
        shopId: shop.id,
        tripId: session.id,
        personId: person.id,
      }),
    ).toMatchObject({ ok: true });
  });

  it("fails closed when the requirement lookup itself throws — no seat is written", async () => {
    // Whatever goes wrong reading the gate, the booking transaction aborts
    // rather than committing a seat nobody checked.
    const { db, shop, open } = await seededContext();
    const person = await diver(db, shop.id, "cass@example.com");
    await card(db, shop.id, person.id, { level: "open_water" });
    const spy = vi
      .spyOn(readinessModule, "getTripSiteRequirement")
      .mockRejectedValueOnce(new Error("simulated requirement lookup failure"));
    try {
      await expect(
        createBooking(db, {
          actor: "staff",
          shopId: shop.id,
          tripId: open.id,
          personId: person.id,
        }),
      ).rejects.toThrow("simulated requirement lookup failure");
    } finally {
      spy.mockRestore();
    }
    const rows = await db
      .select()
      .from(bookings)
      .where(and(eq(bookings.tripId, open.id), eq(bookings.personId, person.id)));
    expect(rows).toHaveLength(0);
  });
});
