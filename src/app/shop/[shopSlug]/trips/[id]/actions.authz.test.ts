import { and, eq, isNotNull, isNull, not } from "drizzle-orm";
import { describe, expect, it, vi } from "vitest";
import { seatCheckedIn } from "@/db/boarding/arrival-provenance";
import { createBooking } from "@/db/bookings/bookings";
import type { AppDb } from "@/db/client";
import { setBookingPayment } from "@/db/money/payments";
import {
  activityEvents,
  bookings,
  cards,
  courses,
  tripRequirements,
  tripsWithDeleted,
} from "@/db/schema";
import { shopClock } from "@/features/day/shop-clock";
import { declarationOf } from "@/features/platform/server-action";
import { noticeUrl, shopPath } from "@/lib/platform/staff-notices";
import { calledOffColumns } from "@/test/called-off";
import { fileScopedShopContext } from "@/test/db";
import {
  redirectedTo,
  SEEDED_CAPTAIN_EMAIL,
  SEEDED_OWNER_EMAIL,
  seededStaffPersonId,
  staffSession,
} from "@/test/staff-session";
import type { SeededContext } from "./actions.authz.test-support";

// One seeded database for the file and a rolled-back transaction per test
// (src/test/db.ts, `fileScopedShopContext`).
const ctx = fileScopedShopContext();

/**
 * Two different gates live in this file, and the line between them is the point:
 *
 * - `tripConfigGate` — what the dive *is* and who it admits. A captain runs
 *   the boat but does not get to lower the certification a trip demands, which
 *   is a safety gate, not a preference.
 * - `canPersonRefund` inside `removeBookingAction` — a captain *may* free a seat
 *   (roster work) but the auto-refund must not fire under a role that cannot
 *   move money; the paid booking is handed up to an owner/manager instead.
 *
 * Neither `upsertTripRequirements` nor `setTripStatus` re-checks anything below
 * this layer, so the assertions look at the rows afterwards, not just the notice.
 */

vi.mock("next/navigation", () => ({
  redirect: vi.fn((to: string) => {
    throw new Error(`REDIRECT:${to}`);
  }),
}));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@/db/client", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/db/client")>();
  return { ...actual, getDb: vi.fn() };
});
vi.mock("@/features/accounts/session", () => ({
  requireShopSurface: vi.fn(),
  requireStaffSession: vi.fn(),
}));
vi.mock("@/lib/platform/analytics", () => ({ trackEvent: vi.fn() }));
// The money seam. Mocked so a refusal can be checked where the refund would
// actually have been issued, rather than inferred from a notice string.
vi.mock("@/db/money/refunds", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/db/money/refunds")>();
  return { ...actual, refundBookingOnCancellation: vi.fn() };
});

const { getDb } = await import("@/db/client");
const { requireShopSurface, requireStaffSession } = await import("@/features/accounts/session");
const { refundBookingOnCancellation } = await import("@/db/money/refunds");
const { removeBookingAction, setParticipantTypeAction } = await import("./roster-seating-actions");
const { reinstateTripAction } = await import("./details-actions");
const { saveRequirementsAction } = await import("./terms-actions");
const { certifyDiverFromRosterAction } = await import("./course-actions");
const { certBlockGate, medicalRefusalGate, refundGate, tripConfigGate } = await import(
  "./trip-config"
);

async function requirementsOf(db: AppDb, tripId: string) {
  const [row] = await db.select().from(tripRequirements).where(eq(tripRequirements.tripId, tripId));
  if (!row) throw new Error("trip requirements vanished");
  return row;
}

async function bookingRow(db: AppDb, bookingId: string) {
  const [row] = await db.select().from(bookings).where(eq(bookings.id, bookingId));
  if (!row) throw new Error("booking vanished");
  return row;
}

/** A booked seat on `tripId`, marked paid so a refund is genuinely at stake. */
async function paidBookingId(db: AppDb, shopId: string, tripId: string): Promise<string> {
  const [booking] = await db
    .select({ id: bookings.id })
    .from(bookings)
    .where(and(eq(bookings.tripId, tripId), eq(bookings.status, "booked")))
    .limit(1);
  if (!booking) throw new Error("seeded trip has no active booking");
  await setBookingPayment(db, {
    shopId,
    bookingId: booking.id,
    status: "paid",
    amountCents: 12_000,
    currency: "usd",
  });
  return booking.id;
}

async function context() {
  const { db, shop } = ctx;
  vi.mocked(getDb).mockResolvedValue(db);
  activeSurface = { db, shop };
  return {
    db,
    shop,
    tripId: await seededTripId(db, shop.id),
    owner: await seededStaffPersonId(db, shop.id, SEEDED_OWNER_EMAIL),
    captain: await seededStaffPersonId(db, shop.id, SEEDED_CAPTAIN_EMAIL),
  };
}
let activeSurface: Pick<SeededContext, "db" | "shop"> | null = null;

function signIn(shop: { id: string; slug: string }, personId: string) {
  if (!activeSurface) throw new Error("test surface is not initialized");
  const surface = activeSurface;
  const session = staffSession({ shopId: shop.id, shopSlug: shop.slug, personId });
  vi.mocked(requireStaffSession).mockResolvedValue(session);
  vi.mocked(requireShopSurface).mockImplementation(async (_shopSlug, options) => {
    if (options?.allow && !(await options.allow(surface.db, shop.id, personId))) {
      throw new Error(
        `REDIRECT:${noticeUrl(
          shopPath(shop.slug, ...(options.refusal.landing ?? [])),
          options.refusal.notice,
        )}`,
      );
    }
    const { db, shop: row } = surface;
    return { session, db, shop: row, clock: shopClock(row) };
  });
}

function requirementsForm(
  minimumCertificationLevel: string,
  toggles: { requiresWaiver?: boolean; requiresPayment?: boolean } = { requiresWaiver: true },
): FormData {
  const formData = new FormData();
  formData.set("minimumCertificationLevel", minimumCertificationLevel);
  if (toggles.requiresWaiver) formData.set("requiresWaiver", "on");
  if (toggles.requiresPayment) formData.set("requiresPayment", "on");
  return formData;
}

/** Strip a departure's price, to reach the unpriced-and-payment-gated state. */
async function clearPrice(db: AppDb, tripId: string) {
  await db
    .update(tripsWithDeleted)
    .set({ priceCents: null })
    .where(eq(tripsWithDeleted.id, tripId));
}

/** The count a `requirements-blocking` redirect reports, or 0 for the plain notice. */
function blockedCountFrom(to: string): number {
  return Number(new URL(to, "https://dive.day").searchParams.get("count") ?? 0);
}

describe("setting what a trip admits", () => {
  it("refuses a captain clearing the certification the trip demands", async () => {
    const { db, shop, tripId, captain } = await context();
    const before = await requirementsOf(db, tripId);
    signIn(shop, captain);
    // An empty select posts as `""`, which the action reads as "no C-card
    // required" — the cheapest possible forged post, and a safety gate.
    const to = await redirectedTo(() => saveRequirementsAction(tripId, requirementsForm("")));

    expect(to).toBe(`/shop/${shop.slug}/trips/${tripId}?notice=not-authorized`);
    expect(before.minimumCertificationLevel).not.toBeNull();
    expect((await requirementsOf(db, tripId)).minimumCertificationLevel).toBe(
      before.minimumCertificationLevel,
    );
  });

  it("refuses a captain dropping the waiver requirement", async () => {
    // An unticked checkbox is simply an absent field, so leaving `requiresWaiver`
    // out is all it takes to ask for a trip that needs no signed release.
    const { db, shop, tripId, captain } = await context();
    const before = await requirementsOf(db, tripId);
    signIn(shop, captain);
    const formData = new FormData();
    formData.set("minimumCertificationLevel", before.minimumCertificationLevel ?? "");

    const to = await redirectedTo(() => saveRequirementsAction(tripId, formData));

    expect(to).toBe(`/shop/${shop.slug}/trips/${tripId}?notice=not-authorized`);
    expect((await requirementsOf(db, tripId)).requiresWaiver).toBe(true);
  });

  it("lets an owner set the certification the trip demands", async () => {
    const { db, shop, tripId, owner } = await context();
    signIn(shop, owner);

    const to = await redirectedTo(() => saveRequirementsAction(tripId, requirementsForm("")));

    // Nothing about the card ladder is demanded any more, so no booked diver
    // carries a certification blocker and the save settles on the plain notice.
    expect(to).toBe(`/shop/${shop.slug}/trips/${tripId}?notice=requirements`);
    expect((await requirementsOf(db, tripId))?.minimumCertificationLevel).toBeNull();
  });

  /**
   * **Tightening a gate under a roster that is already booked.** Readiness is
   * computed live, so those divers turn up blocked on Today, the board, the
   * roster, and the manifest the moment this saves — nothing here has to
   * re-check them. What was missing is that the staffer who tightened it walked
   * away not knowing, and found out when a diver did. It stays a notice, never
   * a refusal: a shop may legitimately tighten a gate and then work the roster.
   */
  it("tells an owner how many booked divers a tightened requirement just blocked", async () => {
    const { db, shop, tripId, owner } = await context();
    signIn(shop, owner);

    const to = await redirectedTo(() => saveRequirementsAction(tripId, requirementsForm("rescue")));

    expect(to).toMatch(
      new RegExp(
        `^/shop/${shop.slug}/trips/${tripId}\\?notice=requirements-blocking&count=[1-9]\\d*$`,
      ),
    );
    // Saved regardless — the notice never stands in the way of the write.
    expect((await requirementsOf(db, tripId))?.minimumCertificationLevel).toBe("rescue");
  });

  /**
   * **The notice was quietest exactly where it had the most to say.**
   *
   * The count filtered blockers to `BLOCKER_CATEGORY === "certification"`, and
   * this form has four toggles. Ticking "Requires waiver" on a roster nobody
   * had signed, or "Requires payment" on a roster nobody had paid, blocked
   * every diver aboard and reported zero — then rendered the plain success
   * notice, which actively tells the staffer nobody was affected. Those two
   * are the toggles most likely to block a whole roster at once, because
   * certification varies diver by diver while "has anyone paid yet" does not.
   *
   * Nothing could have caught it: a test asserting the notice fires when the
   * certification gate tightens passes whether or not the other categories
   * count.
   */
  it("counts the divers a payment gate just blocked, not only certification ones", async () => {
    const { db, shop, tripId, owner } = await context();
    signIn(shop, owner);

    // Demand nothing about certification, so any count here is payment's.
    const to = await redirectedTo(() =>
      saveRequirementsAction(tripId, requirementsForm("", { requiresPayment: true })),
    );

    expect(blockedCountFrom(to)).toBeGreaterThan(0);
    expect(to).toContain("notice=requirements-blocking");
    expect((await requirementsOf(db, tripId))?.requiresPayment).toBe(true);
  });

  it("counts the divers a waiver gate just blocked", async () => {
    const { db, shop, tripId, owner } = await context();
    signIn(shop, owner);
    // Clear the seeded gate first, so the roster starts unblocked and the
    // count below is what *this* save did rather than what was already true.
    await saveRequirementsAction(tripId, requirementsForm("", { requiresWaiver: false })).catch(
      () => {},
    );

    const to = await redirectedTo(() =>
      saveRequirementsAction(tripId, requirementsForm("", { requiresWaiver: true })),
    );

    expect(blockedCountFrom(to)).toBeGreaterThan(0);
    expect((await requirementsOf(db, tripId))?.requiresWaiver).toBe(true);
  });

  /**
   * **The other half of issue #692.** A payment gate on a departure with no
   * price asks nobody for money and blocks every diver who books it, forever —
   * `checkoutCharge` returns null, the booking action never reaches Stripe, and
   * `payment_due` stands with no route out from the diver's side. Refused
   * rather than saved and explained afterwards: there is no case where the
   * combination means anything.
   */
  it("refuses a payment gate on a departure with no price, and stores nothing", async () => {
    const { db, shop, tripId, owner } = await context();
    signIn(shop, owner);
    await clearPrice(db, tripId);
    const before = await requirementsOf(db, tripId);

    const to = await redirectedTo(() =>
      saveRequirementsAction(tripId, requirementsForm("", { requiresPayment: true })),
    );

    expect(to).toBe(
      `/shop/${shop.slug}/trips/${tripId}?notice=requirements-need-price&form=requirements`,
    );
    // Refused means refused: the rest of the form is not quietly saved either.
    expect(await requirementsOf(db, tripId)).toEqual(before);
  });

  it("still saves the other gates on an unpriced departure", async () => {
    const { db, shop, tripId, owner } = await context();
    signIn(shop, owner);
    await clearPrice(db, tripId);

    // The rule is about the *combination*. An unpriced charter that demands a
    // waiver and a card is ordinary, and must stay saveable.
    await redirectedTo(() => saveRequirementsAction(tripId, requirementsForm("rescue")));

    const saved = await requirementsOf(db, tripId);
    expect(saved?.minimumCertificationLevel).toBe("rescue");
    expect(saved?.requiresPayment).toBe(false);
  });

  /**
   * The difference, not the total. A departure where nobody had signed yet was
   * already showing those divers as blocked, so re-saving the same gate has
   * changed nothing for anybody and must say so — reporting them again would
   * be a different lie.
   */
  it("reports nobody when a save leaves every diver exactly as blocked as they were", async () => {
    const { shop, tripId, owner } = await context();
    signIn(shop, owner);
    await saveRequirementsAction(
      tripId,
      requirementsForm("rescue", { requiresWaiver: true }),
    ).catch(() => {});

    const to = await redirectedTo(() =>
      saveRequirementsAction(tripId, requirementsForm("rescue", { requiresWaiver: true })),
    );

    expect(to).toBe(`/shop/${shop.slug}/trips/${tripId}?notice=requirements`);
  });
});

/**
 * **An intro session certifies nobody, whatever is posted** (dive-domain
 * review). The roster draws no Certify control on a DSD, but a forged post's
 * `award=open_water` must never mint the verified card the booking gate trusts.
 */
describe("certifying from an intro session's roster", () => {
  it("refuses a forged open-water award on a DSD session and writes no card", async () => {
    const { db, shop, owner } = await context();
    const [seat] = await db
      .select({
        tripId: tripsWithDeleted.id,
        courseId: tripsWithDeleted.courseId,
        bookingId: bookings.id,
        personId: bookings.personId,
      })
      .from(tripsWithDeleted)
      .innerJoin(
        bookings,
        and(eq(bookings.tripId, tripsWithDeleted.id), eq(bookings.status, "booked")),
      )
      .where(and(eq(tripsWithDeleted.shopId, shop.id), isNotNull(tripsWithDeleted.courseId)))
      .limit(1);
    if (!seat?.courseId) throw new Error("seeded shop has no booked course session");
    await db.update(courses).set({ isIntroCourse: true }).where(eq(courses.id, seat.courseId));
    const cardsBefore = await db
      .select({ id: cards.id })
      .from(cards)
      .where(and(eq(cards.kind, "level"), eq(cards.personId, seat.personId)));
    signIn(shop, owner);
    const formData = new FormData();
    formData.set("bookingId", seat.bookingId);
    formData.set("personId", seat.personId);
    formData.set("award", "open_water");

    const to = await redirectedTo(() => certifyDiverFromRosterAction(seat.tripId, formData));

    expect(to).toContain("notice=certify-failed");
    const cardsAfter = await db
      .select({ id: cards.id })
      .from(cards)
      .where(and(eq(cards.kind, "level"), eq(cards.personId, seat.personId)));
    expect(cardsAfter).toHaveLength(cardsBefore.length);
  });
});

describe("putting a canceled trip back on the board", () => {
  it("refuses a captain — canceling today's charter is the crew's call, un-canceling is not", async () => {
    const { db, shop, tripId, captain } = await context();
    await db
      .update(tripsWithDeleted)
      .set(calledOffColumns())
      .where(eq(tripsWithDeleted.id, tripId));
    signIn(shop, captain);

    const to = await redirectedTo(() => reinstateTripAction(tripId));

    expect(to).toBe(`/shop/${shop.slug}/trips/${tripId}?notice=not-authorized`);
    const [after] = await db
      .select({ status: tripsWithDeleted.status })
      .from(tripsWithDeleted)
      .where(eq(tripsWithDeleted.id, tripId));
    expect(after?.status).toBe("cancelled");
  });

  it("lands a captain back on the departure with the gate's notice", async () => {
    const { shop, tripId, captain } = await context();
    signIn(shop, captain);

    const to = await redirectedTo(() => reinstateTripAction(tripId));

    expect(to).toBe(noticeUrl(shopPath(shop.slug, "trips", tripId), "not-authorized"));
  });

  it("lets an owner reinstate it", async () => {
    const { db, shop, tripId, owner } = await context();
    await db
      .update(tripsWithDeleted)
      .set(calledOffColumns())
      .where(eq(tripsWithDeleted.id, tripId));
    signIn(shop, owner);

    const to = await redirectedTo(() => reinstateTripAction(tripId));

    expect(to).toBe(`/shop/${shop.slug}/trips/${tripId}?notice=reinstated`);
    const [after] = await db
      .select({ status: tripsWithDeleted.status })
      .from(tripsWithDeleted)
      .where(eq(tripsWithDeleted.id, tripId));
    expect(after?.status).toBe("scheduled");
  });
});

describe("removing a paid diver from the manifest", () => {
  it("lets a captain free the seat but never issues the refund — that goes to an owner", async () => {
    const { db, shop, tripId, captain } = await context();
    const bookingId = await paidBookingId(db, shop.id, tripId);
    signIn(shop, captain);
    const formData = new FormData();
    formData.set("bookingId", bookingId);

    const to = await redirectedTo(() => removeBookingAction(tripId, formData));

    expect(to).toBe(
      `/shop/${shop.slug}/trips/${tripId}?notice=booking-removed-refund-owner&bid=${bookingId}`,
    );
    // The seat really is free — this is not a blanket refusal of the action.
    expect((await bookingRow(db, bookingId)).status).toBe("cancelled");
    // And no money moved under a role that may not move it.
    expect(refundBookingOnCancellation).not.toHaveBeenCalled();
  });

  it("runs the refund when an owner removes the same booking", async () => {
    const { db, shop, tripId, owner } = await context();
    const bookingId = await paidBookingId(db, shop.id, tripId);
    vi.mocked(refundBookingOnCancellation).mockResolvedValue({ status: "refunded" } as never);
    signIn(shop, owner);
    const formData = new FormData();
    formData.set("bookingId", bookingId);

    const to = await redirectedTo(() => removeBookingAction(tripId, formData));

    expect(to).toBe(
      `/shop/${shop.slug}/trips/${tripId}?notice=booking-removed-refunded&bid=${bookingId}`,
    );
    const [, input, provider] = vi.mocked(refundBookingOnCancellation).mock.calls[0] ?? [];
    expect([input, provider]).toEqual([{ shopId: shop.id, bookingId }, undefined]);
    // And the activity log names who sent the money back (D5).
    expect(await activityLines(db, bookingId, "seat_refunded")).toEqual([
      expect.objectContaining({ actorPersonId: owner, bookingId }),
    ]);
  });
});

/**
 * **Every action in this file has a written-down answer, open or closed.**
 *
 * `tripConfigGate` was introduced for the configuration actions and named
 * for them, so it reads as "the trips gate" — and the nineteen actions that are
 * not about *configuring* a trip naturally did not take it. Two of those moved
 * money and nobody had noticed, because a test asserting "a captain may not
 * lower the certification gate" passes whether or not anything else is gated.
 *
 * So this is a roster of intent rather than a behaviour test. A new action that
 * is not listed here fails, which is the point: defaulting open by omission is
 * exactly how the last-minute blast and the payment write-off got in. Adding a
 * name to `OPEN_TO_ALL_STAFF` is a claim someone has to make deliberately, in a
 * diff a reviewer reads.
 */
describe("who may run each action on the trip page", () => {
  /** The dive itself and who it admits — never the crew's to change. */
  const TRIP_CONFIG = [
    "saveDetails",
    "correctDiveSafetyRecord",
    "saveDetailsSection",
    "saveRequirementsAction",
    "reinstateTripAction",
    "applySeriesDetailsAction",
    "cancelSeriesAction",
    "setSeriesRepeatAction",
    "updateSeriesCadenceAction",
    "cancelOffCadenceSeriesAction",
    // A snorkeler's and a rider's price and the divers-only limit are trip
    // definition, beside the diver's own price in `saveDetails`.
    "saveParticipantTermsAction",
  ];

  /** Money: what a dive costs, and writing off what it earned. */
  const MONEY = ["markPaymentAction"];

  /**
   * Moving a physician's "no" off a seat so it can take a fresh release — the
   * business's call, owner or manager (`canRetireMedicalRefusal`).
   */
  const MEDICAL = ["sendNewWaiverAction"];

  /**
   * Open roster work with one certification call inside it. "Coming as" is
   * any staffer's (said at the dock to whoever holds the roster), but "Change
   * anyway" past a missing card is refused on `canPersonOverrideCertBlock`,
   * owner, manager or instructor (ADR 20261007-participant-types).
   */
  const CERT_CALL = ["setParticipantTypeAction"];

  /**
   * The day's work, and deliberately open. Running the boat, the roster, the
   * notes, the wait list and the head count is what the crew are for, and
   * `src/lib/accounts/authz.ts` is explicit that these stay open. `removeBookingAction`
   * is the subtle one and has its own case above: a captain may free a seat,
   * and the refund that would otherwise fire is handed up to an owner.
   */
  const OPEN_TO_ALL_STAFF = [
    "recordTripPrintPdfAction",
    "saveConditionsAction",
    "clearConditionsAction",
    "cancelTripAction",
    // Cancelling one departure for weather is the crew's, and putting it back
    // is not — an asymmetry that reads like an oversight and is H-20260724-staff-role-reach's own
    // decision: its 2026-07-24 `dive-domain-expert` review lists reinstate
    // among trip *definition* and one departure's weather cancellation among
    // the day-of operating actions. So `cancelTripAction` takes the ordinary
    // preamble and `reinstateTripAction` calls `tripConfigGate`, and this
    // roster listed reinstate here anyway until issue #788 — precisely the
    // failure a name-only check cannot see.
    "addInternalNoteAction",
    "deleteInternalNoteAction",
    "restoreInternalNoteAction",
    // Adding to the wait list, typed or picked, and carrying it to another departure: each
    // copies leads, seats nobody and invites nobody (ADR 20260813-wait-list-is-a-lead-list).
    "addToWaitlistAction",
    "addKnownDiverToWaitlistAction",
    "carryWaitlistAction",
    // **A seat move** (ADR 20261013-staff-move-a-seat) is the counter's reseat,
    // open on the same terms as seating a walk-in: every gate the target admits
    // by runs again inside `moveBooking`, nothing is charged or refunded (a
    // higher price is reported as owed), and both trips carry a trail naming the staffer.
    "moveSeatAction",
    "createDirectTripInvitationAction",
    "invitePastDiverAction",
    "removeBookingAction",
    "undoRemoveBookingAction",
    // Attesting that a flagged booking really is the diver it was attached to
    // is a lighter-weight diver merge, and merge is owner-or-manager — so this
    // was re-examined in the RFH-07 security pass and deliberately left open.
    // The flag is raised at the counter, by the trigram name prompt and by a
    // shared inbox, and a staffer who cannot clear the flag they just raised
    // strands a walk-in until a manager walks past. What carries it instead is
    // the trail `confirmBookingIdentity` now writes under the staffer's name,
    // on the departure and on the matched diver's record — `src/lib/accounts/authz.ts`'s
    // own standard for the most sensitive read in the product.
    "confirmDiverIdentityAction",
    // The other answer to the same flag, open for the same reason: the staffer
    // who raised it answers it. It hands over less than confirming does (the
    // seat moves off the matched record and starts empty), a wrong split is
    // undone by an owner or manager's merge, and `splitBookingIdentity` writes
    // its trail on the departure and on the matched diver's record.
    "splitDiverIdentityAction",
    "repointDiverIdentityAction",
    "markRosterWaiverInPersonAction",
    // A course form signed on paper: the release's paper path, on the same
    // terms (ADR 20261008-course-forms). The record names the staffer who
    // took it, and `recordPaperCourseForm` refuses anyone not active staff.
    "recordPaperCourseFormAction",
    "saveRosterEmergencyContactAction",
    // Day-of crew assignment (H-20260724-staff-role-reach, #2678 away ack, #4474 move) stays open.
    "updateTripCrewAction",
    "moveTripCrewAction",
    "withdrawCrewAwayAcknowledgementAction",
    // Same H-20260814-may-sight-card trust boundary as reviewCertification (any active staff
    // role, not instructor-only) — scoped to the surface rather than the role: the tap only
    // ever lands beside a name on that session's own roster.
    "certifyDiverFromRosterAction",
    "setCourseStepDoneAction",
    // The other half of teaching a session, open on the
    // same terms as the tap above it: it appears only beside a name on that
    // session's own roster, and records a sentence rather than a credential.
    "saveCourseNextStepAction",
    // Roster ticks (ADR 20261008-course-learning-materials, item 46), open like the next step above.
    "setCourseMaterialsDoneAction",
    "setCourseStepDoneAction",
    "markCardProcessedAction",
    "updateBookingPickupAction",
    "updateBookingDietaryNoteAction",
    // **A rider added at the dock** (batch 4, D6) is the counter's walk-in at the rail: whoever
    // holds the roster when somebody turns up, on the same terms as seating a walk-in. All that
    // limits the seat is in the one seating path it goes through (capacity, the certificate, a
    // sailed or canceled departure), it never seats a diver, and the trail names who did it.
    "addDockRiderAction",
    // **A note to everyone on a departure** (batch 4, J4): "the marina lot is
    // closed" is known first by whoever is at the dock, and the precedent is
    // `cancelTripAction` above, a day-of operating call any staffer makes. What
    // bounds it is in the note, not the role: 200 characters, no links but the
    // diver's own, three per departure, never to a canceled or sailed one, and
    // held with Undo (H-20261025-departure-note-limits puts the role question to the owner).
    "holdDepartureNoteAction",
    // **Lost and found** (batch 4, J2), from the Boat tab and the shop's list:
    // crew bookkeeping that gates nothing. The one message it can send goes
    // once, to the diver whose seat it was found at, in DiveDay's own words.
    "recordLostItemAction",
    "lostItemRowAction",
  ];

  const WEIGHS_REFUNDS = [
    "removeBookingAction",
    "cancelSeriesAction",
    "cancelOffCadenceSeriesAction",
  ];

  async function declaredActions(): Promise<Map<string, object>> {
    const modules = [
      await import("./roster-seating-actions"),
      await import("./roster-payment-actions"),
      await import("./roster-waiver-actions"),
      await import("./roster-identity-actions"),
      await import("./details-actions"),
      await import("./conditions-actions"),
      await import("./terms-actions"),
      await import("./series-actions"),
      await import("./crew-actions"),
      await import("./print-actions"),
      await import("./notes-actions"),
      await import("./course-actions"),
      await import("./departure-note-actions"),
      await import("./manifest/dock-rider-actions"),
      await import("../../../../actions/lost-items"),
    ];
    return new Map(modules.flatMap((module) => Object.entries(module)));
  }

  function listOf(action: unknown): string {
    const declared = typeof action === "function" ? declarationOf(action) : undefined;
    if (!declared) return "NOT_A_DECLARATION";
    const { gate, asks } = declared;
    if (gate === tripConfigGate && asks === undefined) return "TRIP_CONFIG";
    if (gate !== "staff") return "REFUSES_SOMEBODY_UNACCOUNTED_FOR";
    if (asks === refundGate) return "MONEY";
    if (asks === medicalRefusalGate) return "MEDICAL";
    if (asks === certBlockGate) return "CERT_CALL";
    if (asks === undefined) return "OPEN_TO_ALL_STAFF";
    return "REFUSES_SOMEBODY_UNACCOUNTED_FOR";
  }

  it("files every exported action under the gate its declaration carries", async () => {
    const recorded = new Map<string, string>([
      ...TRIP_CONFIG.map((name) => [name, "TRIP_CONFIG"] as const),
      ...MONEY.map((name) => [name, "MONEY"] as const),
      ...MEDICAL.map((name) => [name, "MEDICAL"] as const),
      ...CERT_CALL.map((name) => [name, "CERT_CALL"] as const),
      ...OPEN_TO_ALL_STAFF.map((name) => [name, "OPEN_TO_ALL_STAFF"] as const),
    ]);
    const actions = await declaredActions();

    expect([...actions.keys()].filter((name) => !recorded.has(name))).toEqual([]);
    expect([...recorded.keys()].filter((name) => !actions.has(name))).toEqual([]);

    const actual = Object.fromEntries([...actions].map(([name, action]) => [name, listOf(action)]));
    expect(actual).toEqual(Object.fromEntries(recorded));
  });

  it("weighs the refund right only where a removal or a call-off hands the refund up", async () => {
    const actions = await declaredActions();
    const weighing = [...actions]
      .filter(([, action]) => declarationOf(action)?.weighs !== undefined)
      .map(([name, action]) => [name, declarationOf(action)?.weighs === refundGate]);
    expect(weighing.sort()).toEqual(WEIGHS_REFUNDS.map((name) => [name, true]).sort());
  });

  it("keeps the money actions apart from the trip-config ones", () => {
    // They are gated by different predicates for different reasons — a captain
    // may not lower a safety gate, and separately may not decide about money —
    // so an action must never be filed under both.
    expect(TRIP_CONFIG.filter((name) => MONEY.includes(name))).toEqual([]);
  });
});

/**
 * The money actions themselves, which had no gate at all: a captain could
 * mint a percentage coupon on the shop's connected Stripe account and mail it
 * to a list of divers, on a departure whose price they are explicitly not
 * allowed to change. The deal blast is a held send now, and its
 * gate is tested beside it (`src/app/actions/held-sends.test.ts`).
 */
describe("changing a seat into diving past a missing card", () => {
  async function snorkelerSeat(db: AppDb, shopId: string, tripId: string) {
    const seated = await createBooking(db, {
      actor: "staff",
      shopId,
      tripId,
      participantType: "snorkeler",
      fullName: "Lena Brandt",
      email: "lena.brandt@example.com",
    });
    if (!seated.ok) throw new Error("snorkeler not seated");
    return seated.bookingId;
  }

  function overrideForm(bookingId: string): FormData {
    const data = new FormData();
    data.set("bookingId", bookingId);
    data.set("participantType", "diver");
    data.set("confirmCertBlock", "1");
    return data;
  }

  it('refuses a captain\'s "Change anyway" before anything is written', async () => {
    const { db, shop, tripId, captain } = await context();
    const bookingId = await snorkelerSeat(db, shop.id, tripId);
    signIn(shop, captain);

    const to = await redirectedTo(() => setParticipantTypeAction(tripId, overrideForm(bookingId)));

    expect(to).toBe(`/shop/${shop.slug}/trips/${tripId}?notice=not-authorized`);
    expect((await bookingRow(db, bookingId)).participantType).toBe("snorkeler");
  });

  it("lets an owner make the call", async () => {
    const { db, shop, tripId, owner } = await context();
    const bookingId = await snorkelerSeat(db, shop.id, tripId);
    signIn(shop, owner);

    const to = await redirectedTo(() => setParticipantTypeAction(tripId, overrideForm(bookingId)));

    expect(to).not.toContain("notice=not-authorized");
  });

  it("refuses a trip id that is not a uuid", async () => {
    const { shop, captain } = await context();
    signIn(shop, captain);
    const form = new FormData();
    form.set("bookingId", "00000000-0000-4000-8000-000000000000");
    form.set("participantType", "rider");

    const to = await redirectedTo(() => setParticipantTypeAction("not-a-uuid", form));

    expect(to).not.toContain("notice=");
  });
});

/**
 * A seeded ordinary charter (not a course session, whose rules are frozen) that
 * already demands a certification and a waiver, so "the row did not change"
 * means something: with no requirements row every such assertion would pass.
 */
async function seededTripId(db: AppDb, shopId: string): Promise<string> {
  const [trip] = await db
    .select({ id: tripsWithDeleted.id })
    .from(tripsWithDeleted)
    .innerJoin(tripRequirements, eq(tripRequirements.tripId, tripsWithDeleted.id))
    .innerJoin(
      bookings,
      and(eq(bookings.tripId, tripsWithDeleted.id), eq(bookings.status, "booked")),
    )
    .where(
      and(
        eq(tripsWithDeleted.shopId, shopId),
        not(seatCheckedIn), // a seat still to come at the desk
        isNull(tripsWithDeleted.courseId),
        isNotNull(tripRequirements.minimumCertificationLevel),
        eq(tripRequirements.requiresWaiver, true),
      ),
    )
    .orderBy(tripsWithDeleted.startsAt)
    .limit(1);
  if (!trip) throw new Error("seeded shop has no gated non-course trip");
  return trip.id;
}

/** The activity lines one seat carries under one code. */
async function activityLines(db: AppDb, bookingId: string, code: string) {
  return db
    .select()
    .from(activityEvents)
    .where(and(eq(activityEvents.bookingId, bookingId), eq(activityEvents.code, code)));
}
