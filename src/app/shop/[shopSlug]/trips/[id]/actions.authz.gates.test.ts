import { and, eq, isNotNull, isNull, ne, not, notInArray } from "drizzle-orm";
import { describe, expect, it, vi } from "vitest";
import { seatCheckedIn } from "@/db/boarding/arrival-provenance";
import { addInternalNote, deleteInternalNote } from "@/db/platform/operations";
import { bookings, tripRequirements, tripsWithDeleted } from "@/db/schema";
import { staffDefs } from "@/db/seed/cast";
import { recordLostItem } from "@/features/day/lost-items/store";
import { can, isStaff, type Role } from "@/lib/accounts/authz";
import { noticeUrl, shopPath } from "@/lib/platform/staff-notices";
import { fileScopedShopContext } from "@/test/db";
import { seededStaffPersonId, staffSession } from "@/test/staff-session";

const ctx = fileScopedShopContext();

vi.mock("next/navigation", () => ({
  redirect: vi.fn((to: string) => {
    throw new Error(`REDIRECT:${to}`);
  }),
  notFound: vi.fn(() => {
    throw new Error("NOT_FOUND");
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
vi.mock("@/db/money/refunds", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/db/money/refunds")>();
  return { ...actual, refundBookingOnCancellation: vi.fn() };
});

const { getDb } = await import("@/db/client");
const { refundBookingOnCancellation } = await import("@/db/money/refunds");
const { requireStaffSession } = await import("@/features/accounts/session");
const { loadActiveStaffRoles, loadActiveStaffRolesByPerson } = await import("@/db/accounts/authz");

const MODULES = {
  seating: await import("./roster-seating-actions"),
  payment: await import("./roster-payment-actions"),
  waiver: await import("./roster-waiver-actions"),
  identity: await import("./roster-identity-actions"),
  details: await import("./details-actions"),
  conditions: await import("./conditions-actions"),
  terms: await import("./terms-actions"),
  series: await import("./series-actions"),
  crew: await import("./crew-actions"),
  print: await import("./print-actions"),
  notes: await import("./notes-actions"),
  course: await import("./course-actions"),
  departureNote: await import("./departure-note-actions"),
  dockRider: await import("./manifest/dock-rider-actions"),
  lostItems: await import("../../../../actions/lost-items"),
};
const { seating, payment, waiver, identity, details, conditions, terms, series, crew } = MODULES;
const { print, notes, course, departureNote, dockRider, lostItems } = MODULES;

type Fixture = {
  charter: string;
  otherCharter: string;
  seat: string;

  knownDiver: string;
  courseSession: string;
  courseSeat: string;
  coursePerson: string;
  crewPerson: string;
  noteId: string;
  deletedNoteId: string;
  lostItemId: string;
};

type Rule = {
  readonly lets: (roles: readonly Role[]) => boolean;
};

const RULES = {
  anyStaff: { lets: isStaff },
  configuresTrips: { lets: (roles: readonly Role[] | undefined) => can(roles, "configureTrips") },
  refunds: { lets: (roles: readonly Role[] | undefined) => can(roles, "refund") },
  retiresMedicalRefusal: {
    lets: (roles: readonly Role[] | undefined) => can(roles, "retireMedicalRefusal"),
  },
  overridesCertBlock: {
    lets: (roles: readonly Role[] | undefined) => can(roles, "overrideCertBlock"),
  },
} as const satisfies Record<string, Rule>;

type RuleName = keyof typeof RULES;

type Entry = {
  readonly rule: RuleName;
  readonly on: "charter" | "courseSession";
  readonly call: (f: Fixture) => Promise<unknown>;
  readonly answersAlikeWithin?: RuleName;
};

function form(fields: Record<string, string> = {}): FormData {
  const data = new FormData();
  for (const [key, value] of Object.entries(fields)) data.set(key, value);
  return data;
}

const ABSENT = "00000000-0000-4000-8000-000000000000";

const onCharter = (rule: RuleName, call: Entry["call"]): Entry => ({ rule, on: "charter", call });
const onCourse = (rule: RuleName, call: Entry["call"]): Entry => ({
  rule,
  on: "courseSession",
  call,
});

const ACTIONS: Record<string, Entry> = {
  saveDetails: onCharter("configuresTrips", (f) => details.saveDetails(f.charter, form())),
  correctDiveSafetyRecord: onCharter("configuresTrips", (f) =>
    details.correctDiveSafetyRecord(f.charter, form()),
  ),
  saveDetailsSection: onCharter("configuresTrips", (f) =>
    details.saveDetailsSection({ tripId: f.charter, section: "details" }, form()),
  ),
  saveRequirementsAction: onCharter("configuresTrips", (f) =>
    terms.saveRequirementsAction(f.charter, form({ minimumCertificationLevel: "" })),
  ),
  saveParticipantTermsAction: onCharter("configuresTrips", (f) =>
    terms.saveParticipantTermsAction(f.charter, form()),
  ),
  reinstateTripAction: onCharter("configuresTrips", (f) => details.reinstateTripAction(f.charter)),
  applySeriesDetailsAction: onCharter("configuresTrips", (f) =>
    series.applySeriesDetailsAction({ tripId: f.charter, seriesId: ABSENT }, form()),
  ),
  cancelSeriesAction: onCharter("configuresTrips", (f) =>
    series.cancelSeriesAction({ tripId: f.charter, seriesId: ABSENT }),
  ),
  setSeriesRepeatAction: onCharter("configuresTrips", (f) =>
    series.setSeriesRepeatAction({ tripId: f.charter, seriesId: ABSENT }, form()),
  ),
  updateSeriesCadenceAction: onCharter("configuresTrips", (f) =>
    series.updateSeriesCadenceAction({ tripId: f.charter, seriesId: ABSENT }),
  ),
  cancelOffCadenceSeriesAction: onCharter("configuresTrips", (f) =>
    series.cancelOffCadenceSeriesAction({ tripId: f.charter, seriesId: ABSENT }),
  ),
  markPaymentAction: onCharter("refunds", (f) =>
    payment.markPaymentAction(f.charter, form({ bookingId: f.seat, status: "waived" })),
  ),
  sendNewWaiverAction: onCharter("retiresMedicalRefusal", (f) =>
    waiver.sendNewWaiverAction(f.charter, form({ bookingId: f.seat })),
  ),
  setParticipantTypeAction: onCharter("overridesCertBlock", (f) =>
    seating.setParticipantTypeAction(
      f.charter,
      form({ bookingId: f.seat, participantType: "snorkeler", confirmCertBlock: "1" }),
    ),
  ),
  recordTripPrintPdfAction: onCharter("anyStaff", (f) => print.recordTripPrintPdfAction(f.charter)),
  saveConditionsAction: onCharter("anyStaff", (f) =>
    conditions.saveConditionsAction(
      f.charter,
      form({ conditionsSummary: "Flat calm", surfaceConditions: "Glassy", visibility: "20" }),
    ),
  ),
  clearConditionsAction: onCharter("anyStaff", (f) => conditions.clearConditionsAction(f.charter)),
  cancelTripAction: onCharter("anyStaff", (f) => details.cancelTripAction(f.charter)),
  addInternalNoteAction: onCharter("anyStaff", (f) =>
    notes.addInternalNoteAction(f.charter, form({ bookingId: f.seat, note: "Bring a hood" })),
  ),
  deleteInternalNoteAction: onCharter("anyStaff", (f) =>
    notes.deleteInternalNoteAction(f.charter, form({ noteId: f.noteId })),
  ),
  restoreInternalNoteAction: onCharter("anyStaff", (f) =>
    notes.restoreInternalNoteAction(f.charter, form({ noteId: f.deletedNoteId })),
  ),
  addToWaitlistAction: onCharter("anyStaff", (f) =>
    seating.addToWaitlistAction(
      f.charter,
      form({ fullName: "Mira Holt", email: "mira.holt@example.com" }),
    ),
  ),
  addKnownDiverToWaitlistAction: onCharter("anyStaff", (f) =>
    seating.addKnownDiverToWaitlistAction(f.charter, form({ personId: f.knownDiver })),
  ),
  carryWaitlistAction: onCharter("anyStaff", (f) =>
    seating.carryWaitlistAction(f.charter, form({ toTripId: f.otherCharter })),
  ),
  moveSeatAction: onCharter("anyStaff", (f) =>
    seating.moveSeatAction(f.charter, form({ bookingId: f.seat, toTripId: f.otherCharter })),
  ),
  createDirectTripInvitationAction: onCharter("anyStaff", (f) =>
    seating.createDirectTripInvitationAction(f.charter, form({ personId: f.knownDiver })),
  ),
  invitePastDiverAction: onCharter("anyStaff", (f) =>
    seating.invitePastDiverAction(f.charter, form({ personId: f.knownDiver })),
  ),
  removeBookingAction: {
    ...onCharter("anyStaff", (f) =>
      seating.removeBookingAction(f.charter, form({ bookingId: f.seat })),
    ),
    answersAlikeWithin: "refunds",
  },
  undoRemoveBookingAction: onCharter("anyStaff", (f) =>
    seating.undoRemoveBookingAction(f.charter, form({ bookingId: f.seat })),
  ),
  confirmDiverIdentityAction: onCharter("anyStaff", (f) =>
    identity.confirmDiverIdentityAction(f.charter, form({ bookingId: f.seat })),
  ),
  splitDiverIdentityAction: onCharter("anyStaff", (f) =>
    identity.splitDiverIdentityAction(
      f.charter,
      form({ bookingId: f.seat, fullName: "Mira Holt", email: "", phone: "" }),
    ),
  ),
  repointDiverIdentityAction: onCharter("anyStaff", (f) =>
    identity.repointDiverIdentityAction(
      f.charter,
      form({ bookingId: f.seat, toPersonId: f.knownDiver }),
    ),
  ),
  markRosterWaiverInPersonAction: onCharter("anyStaff", (f) =>
    waiver.markRosterWaiverInPersonAction(f.charter, null, form({ bookingId: f.seat })),
  ),
  recordPaperCourseFormAction: onCourse("anyStaff", (f) =>
    course.recordPaperCourseFormAction(
      f.courseSession,
      form({ bookingId: f.courseSeat, formId: ABSENT, paperCopy: "on" }),
    ),
  ),
  saveRosterEmergencyContactAction: onCharter("anyStaff", (f) =>
    identity.saveRosterEmergencyContactAction(
      f.charter,
      form({
        bookingId: f.seat,
        emergencyContactName: "Ana Holt",
        emergencyContactPhone: "+1-305-555-0199",
      }),
    ),
  ),
  updateTripCrewAction: onCharter("anyStaff", (f) =>
    crew.updateTripCrewAction({
      tripId: f.charter,
      change: { personId: f.crewPerson, operation: "assign", tripRole: null },
    }),
  ),
  moveTripCrewAction: onCharter("anyStaff", (f) =>
    crew.moveTripCrewAction(f.charter, form({ personId: f.crewPerson, toTripId: f.otherCharter })),
  ),
  withdrawCrewAwayAcknowledgementAction: onCharter("anyStaff", (f) =>
    crew.withdrawCrewAwayAcknowledgementAction({ tripId: f.charter, personId: f.crewPerson }),
  ),
  certifyDiverFromRosterAction: onCourse("anyStaff", (f) =>
    course.certifyDiverFromRosterAction(
      f.courseSession,
      form({ bookingId: f.courseSeat, personId: f.coursePerson, award: "open_water" }),
    ),
  ),
  setCourseStepDoneAction: onCourse("anyStaff", (f) =>
    course.setCourseStepDoneAction(
      f.courseSession,
      form({ bookingId: f.courseSeat, step: "Pool skills", done: "true" }),
    ),
  ),
  saveCourseNextStepAction: onCourse("anyStaff", (f) =>
    course.saveCourseNextStepAction(
      f.courseSession,
      form({ bookingId: f.courseSeat, note: "Mask clearing again" }),
    ),
  ),
  setCourseMaterialsDoneAction: onCourse("anyStaff", (f) =>
    course.setCourseMaterialsDoneAction(
      f.courseSession,
      form({ bookingId: f.courseSeat, done: "true" }),
    ),
  ),
  markCardProcessedAction: onCourse("anyStaff", (f) =>
    course.markCardProcessedAction(
      f.courseSession,
      form({ certificationId: ABSENT, cardKind: "level", done: "true" }),
    ),
  ),
  updateBookingPickupAction: onCharter("anyStaff", (f) =>
    seating.updateBookingPickupAction(
      f.charter,
      form({ bookingId: f.seat, pickupTime: "07:15", hotelPickupLocation: "Marina lobby" }),
    ),
  ),
  updateBookingDietaryNoteAction: onCharter("anyStaff", (f) =>
    seating.updateBookingDietaryNoteAction(
      f.charter,
      form({ bookingId: f.seat, dietaryNote: "No shellfish" }),
    ),
  ),
  addDockRiderAction: onCharter("anyStaff", (f) =>
    dockRider.addDockRiderAction(
      f.charter,
      null,
      form({
        fullName: "Jon Holt",
        emergencyContactName: "Ana Holt",
        emergencyContactPhone: "+1-305-555-0199",
      }),
    ),
  ),
  holdDepartureNoteAction: onCharter("anyStaff", (f) =>
    departureNote.holdDepartureNoteAction(
      f.charter,
      form({ body: "The marina lot is closed today." }),
    ),
  ),
  recordLostItemAction: onCharter("anyStaff", (f) =>
    lostItems.recordLostItemAction(
      f.charter,
      null,
      form({ bookingId: f.seat, description: "Blue fins" }),
    ),
  ),
  lostItemRowAction: onCharter("anyStaff", (f) =>
    lostItems.lostItemRowAction(
      f.charter,
      null,
      form({ itemId: f.lostItemId, intent: "returned" }),
    ),
  ),
};

async function firstTrip(where: ReturnType<typeof and>) {
  const [trip] = await ctx.db
    .select({ id: tripsWithDeleted.id, seat: bookings.id, person: bookings.personId })
    .from(tripsWithDeleted)
    .innerJoin(
      bookings,
      and(eq(bookings.tripId, tripsWithDeleted.id), eq(bookings.status, "booked")),
    )
    .leftJoin(tripRequirements, eq(tripRequirements.tripId, tripsWithDeleted.id))
    .where(where)
    .orderBy(tripsWithDeleted.startsAt, tripsWithDeleted.id, bookings.id)
    .limit(1);
  if (!trip) throw new Error("the seed has no such departure");
  return trip;
}

async function fixture(): Promise<Fixture> {
  const { db, shop } = ctx;
  const charter = await firstTrip(
    and(
      eq(tripsWithDeleted.shopId, shop.id),
      isNull(tripsWithDeleted.courseId),
      eq(tripsWithDeleted.status, "scheduled"),
      not(seatCheckedIn),
      isNotNull(tripRequirements.minimumCertificationLevel),
    ),
  );
  const other = await firstTrip(
    and(
      eq(tripsWithDeleted.shopId, shop.id),
      isNull(tripsWithDeleted.courseId),
      eq(tripsWithDeleted.status, "scheduled"),
      ne(tripsWithDeleted.id, charter.id),
    ),
  );
  const onCharter = await db
    .select({ person: bookings.personId })
    .from(bookings)
    .where(eq(bookings.tripId, charter.id));
  const known = await firstTrip(
    and(
      eq(tripsWithDeleted.shopId, shop.id),
      notInArray(
        bookings.personId,
        onCharter.map((row) => row.person),
      ),
    ),
  );
  const session = await firstTrip(
    and(eq(tripsWithDeleted.shopId, shop.id), isNotNull(tripsWithDeleted.courseId)),
  );
  const owner = await seededStaffPersonId(db, shop.id, "dana@demo.invalid");
  const crewPerson = await seededStaffPersonId(db, shop.id, "keiko@demo.invalid");
  const note = await addInternalNote(db, {
    shopId: shop.id,
    tripId: charter.id,
    bookingId: charter.seat,
    actorPersonId: owner,
    body: "Seasick last time",
  });
  const deleted = await addInternalNote(db, {
    shopId: shop.id,
    tripId: charter.id,
    bookingId: charter.seat,
    actorPersonId: owner,
    body: "Prefers the bow",
  });
  if (!note || !deleted) throw new Error("the fixture notes were not written");
  await deleteInternalNote(db, {
    shopId: shop.id,
    tripId: charter.id,
    noteId: deleted.id,
    actorPersonId: owner,
  });
  const lost = await recordLostItem(db, {
    shopId: shop.id,
    tripId: charter.id,
    bookingId: charter.seat,
    description: "Black hood",
    actorPersonId: owner,
  });
  if (!lost.ok) throw new Error("the fixture lost item was not written");
  return {
    charter: charter.id,
    otherCharter: other.id,
    seat: charter.seat,

    knownDiver: known.person,
    courseSession: session.id,
    courseSeat: session.seat,
    coursePerson: session.person,
    crewPerson,
    noteId: note.id,
    deletedNoteId: deleted.id,
    lostItemId: lost.item.id,
  };
}

type Staffer = { email: string; personId: string; roles: Role[] | null };

async function seededStaff(): Promise<Staffer[]> {
  const { db, shop } = ctx;
  const staff: Staffer[] = [];
  for (const { local } of staffDefs) {
    const email = `${local}@demo.invalid`;
    const personId = await seededStaffPersonId(db, shop.id, email);
    staff.push({ email, personId, roles: await loadActiveStaffRoles(db, shop.id, personId) });
  }
  return staff;
}

const SIGNED_OUT = "/sign-in?session=ended";

function signIn(staffer: Staffer) {
  const { shop } = ctx;
  vi.mocked(requireStaffSession).mockImplementation(async () => {
    const live = await loadActiveStaffRolesByPerson(await getDb(), staffer.personId);
    if (!live || !isStaff(live)) throw new Error(`REDIRECT:${SIGNED_OUT}`);
    return staffSession({ shopId: shop.id, shopSlug: shop.slug, personId: staffer.personId });
  });
}

class RolledBack extends Error {}

async function outcomeAs(staffer: Staffer, run: () => Promise<unknown>): Promise<string> {
  let outcome = "";
  await ctx.db
    .transaction(async (tx) => {
      vi.mocked(getDb).mockResolvedValue(tx as unknown as Awaited<ReturnType<typeof getDb>>);
      signIn(staffer);
      try {
        outcome = `answered ${JSON.stringify((await run()) ?? null)}`;
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        outcome = message.startsWith("REDIRECT:")
          ? `landed ${message.slice("REDIRECT:".length)}`
          : `threw ${message}`;
      }
      throw new RolledBack();
    })
    .catch((error: unknown) => {
      if (!(error instanceof RolledBack)) throw error;
    });
  return outcome;
}

function withoutFreshIds(outcome: string, known: ReadonlySet<string>): string {
  return outcome
    .replace(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/g, (id) =>
      known.has(id) ? id : "<fresh id>",
    )
    .replace(/"(runAt|holdMs)":\d+/g, '"$1":<time>');
}

function exportedNames(): string[] {
  return Object.values(MODULES)
    .flatMap((module) => Object.keys(module))
    .sort();
}

describe("who may run each action on the trip page", () => {
  it("has a rule for every exported action, and for no other", () => {
    expect(Object.keys(ACTIONS).sort()).toEqual(exportedNames());
  });

  it("tells every rule apart over the seeded staff's live roles", async () => {
    const staff = await seededStaff();
    const signedIn = staff.filter((s): s is Staffer & { roles: Role[] } => s.roles !== null);
    for (const [name, rule] of Object.entries(RULES)) {
      const admitted = signedIn.filter((s) => rule.lets(s.roles)).map((s) => s.email);
      expect([name, admitted.length > 0]).toEqual([name, true]);
      if (name !== "anyStaff") {
        expect([name, admitted.length < signedIn.length]).toEqual([name, true]);
      }
    }
    const admittedBy = (rule: Rule) =>
      signedIn.filter((s) => rule.lets(s.roles)).map((s) => s.email);
    expect(admittedBy(RULES.anyStaff)).not.toEqual(admittedBy(RULES.configuresTrips));
    expect(admittedBy(RULES.configuresTrips)).not.toEqual(admittedBy(RULES.refunds));
    expect(admittedBy(RULES.anyStaff)).not.toEqual(admittedBy(RULES.refunds));
  });

  it.each(Object.entries(ACTIONS))(
    "%s lets in exactly the live staff its rule names",
    async (name, entry) => {
      const { shop } = ctx;
      vi.mocked(refundBookingOnCancellation).mockResolvedValue({ status: "refunded" } as never);
      const f = await fixture();
      const tripId = f[entry.on];
      const refused = `landed ${noticeUrl(shopPath(shop.slug, "trips", tripId), "not-authorized")}`;
      const signedOut = `landed ${SIGNED_OUT}`;
      const known = new Set<string>(Object.values(f));
      const rule = RULES[entry.rule];
      const staff = await seededStaff();
      const outcomes: Array<{
        email: string;
        expected: boolean;
        outcome: string;
        group: boolean;
      }> = [];
      for (const staffer of staff) {
        const outcome = withoutFreshIds(await outcomeAs(staffer, () => entry.call(f)), known);
        const expected = staffer.roles !== null && rule.lets(staffer.roles);
        const alikeWith = entry.answersAlikeWithin;
        const group =
          alikeWith && staffer.roles !== null ? RULES[alikeWith].lets(staffer.roles) : true;
        outcomes.push({ email: staffer.email, expected, outcome, group });
      }
      const admitted = outcomes.filter((o) => o.expected);
      const kept = outcomes.filter((o) => !o.expected);
      expect([name, admitted.length > 0]).toEqual([name, true]);
      expect([name, kept.length > 0]).toEqual([name, true]);
      expect(kept.map((o) => [name, o.email, o.outcome])).toEqual(
        kept.map((o) => {
          const roles = staff.find((s) => s.email === o.email)?.roles ?? null;
          return [name, o.email, roles === null ? signedOut : refused];
        }),
      );
      for (const group of [true, false]) {
        const alike = admitted.filter((o) => o.group === group);
        if (entry.answersAlikeWithin)
          expect([name, group, alike.length > 0]).toEqual([name, group, true]);
        const first = alike[0]?.outcome ?? "";
        expect([name, alike.some((o) => o.outcome === refused || o.outcome === signedOut)]).toEqual(
          [name, false],
        );
        expect(alike.map((o) => [name, o.email, o.outcome])).toEqual(
          alike.map((o) => [name, o.email, first]),
        );
      }
    },
  );
});
