import { describe, expect, it } from "vitest";
import type { Booking, WaiverRecord } from "@/db/schema";
import { calculateReadiness, type ReadinessResult } from "@/lib/boarding/readiness";
import { shopWaiverStanding } from "@/lib/waivers/waivers";
import { aLevelCard, aSpecialtyCard } from "@/test/cards";
import { aProfileBookingPayment, aProfileOrder } from "@/test/diver-money";
import { aDiverProfile, aSignedWaiver } from "@/test/diver-profile";
import { aMedicalWaiverMark } from "@/test/manifest";
import { aProfileBooking } from "@/test/profile-booking";
import { aTripRequirement } from "@/test/trip-requirement";
import { aWaiverRecord } from "@/test/waiver-record";
import type { DiverProfile } from "./diver-profile";
import {
  bookingIsAhead,
  buildDiverStatus,
  foldsIntoFile,
  nextBookingAhead,
  splitDiverStatus,
} from "./diver-status";

const NOW = new Date("2026-08-26T18:00:00.000Z");
const TOMORROW = new Date("2026-08-27T11:00:00.000Z");
const LAST_MONTH = new Date("2026-07-12T11:00:00.000Z");

type Overrides = {
  person?: Partial<DiverProfile["person"]>;
  waiver?: DiverProfile["waiver"];
  bookings?: BookingEntry[];
  certifications?: DiverProfile["certifications"];
  specialtyCertifications?: DiverProfile["specialtyCertifications"];
  nitroxCertifications?: DiverProfile["nitroxCertifications"];
  orders?: DiverProfile["orders"];
  bookingPayments?: DiverProfile["bookingPayments"];
};

/** A record with nothing outstanding — every row below is one thing added to this. */
function diver(overrides: Overrides = {}): DiverProfile {
  return aDiverProfile({
    ...overrides,
    person: {
      id: "person-1",
      fullName: "Grace Mensah",
      emergencyContactName: "Kojo Mensah",
      emergencyContactPhone: "+13055550177",
      ...overrides.person,
    },
    waiver: overrides.waiver ?? aSignedWaiver(),
  });
}

type BookingEntry = DiverProfile["bookings"][number];

function booking(id: string, startsAt: Date, overrides: Partial<Booking> = {}): BookingEntry {
  return aProfileBooking({
    booking: { id, status: "booked", tripId: `trip-${id}`, ...overrides },
    trip: { id: `trip-${id}`, title: "Two-Tank Reef", startsAt, status: "scheduled" },
  });
}

const blocked = (code: string): ReadinessResult =>
  ({ status: "blocked", blockers: [{ code }] }) as ReadinessResult;

describe("the status ledger's silence", () => {
  // ADR 20260827-people-not-lists
  it("returns nothing at all for a diver with nothing outstanding", () => {
    expect(buildDiverStatus(diver(), null, { now: NOW })).toEqual([]);
  });

  it("stays empty when the diver's next departure clears them", () => {
    const ahead = diver({ bookings: [booking("b1", TOMORROW)] });
    const ready: ReadinessResult = { status: "ready", blockers: [] };
    expect(buildDiverStatus(ahead, ready, { now: NOW })).toEqual([]);
  });
});

describe("what earns a row", () => {
  it("names a card nobody has looked at, as work rather than a blocker", () => {
    const rows = buildDiverStatus(diver({ certifications: [aLevelCard({ id: "c1" })] }), null, {
      now: NOW,
    });
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      kind: "certification",
      tone: "warning",
      action: { target: "verify" },
    });
  });

  it("says an unsigned release is outstanding, and offers to send it", () => {
    const rows = buildDiverStatus(diver({ waiver: { state: "none" } }), null, {
      now: NOW,
    });
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      kind: "waiver",
      tone: "warning",
      sentence: { key: "divers.status.waiverMissing" },
      action: { target: "send_waiver" },
    });
  });

  it("tells a lapsed signature from one that was never given", () => {
    const rows = buildDiverStatus(
      diver({ waiver: { state: "lapsed", signedAt: LAST_MONTH } }),
      null,
      {
        now: NOW,
      },
    );
    expect(rows[0]?.sentence).toEqual({ key: "divers.status.waiverExpired" });
  });

  it("says a minor's solo signature needs a guardian, not that no release is on file (issue #3775)", () => {
    const rows = buildDiverStatus(
      diver({ waiver: { state: "guardian_missing", signedAt: LAST_MONTH } }),
      null,
      {
        now: NOW,
      },
    );
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      kind: "waiver",
      tone: "warning",
      sentence: { key: "divers.status.waiverGuardianMissing" },
      action: { target: "send_waiver" },
    });
  });

  /** The release waits on a doctor, and `issueWaiverRequest` refuses the send. */
  it("offers no fix for a medical hold, because the shop has none to offer", () => {
    const rows = buildDiverStatus(
      diver({ waiver: { state: "medical_review", at: LAST_MONTH } }),
      null,
      {
        now: NOW,
      },
    );
    expect(rows[0]).toMatchObject({ kind: "waiver", tone: "danger" });
    expect(rows[0]?.action).toBeUndefined();
  });

  /** Nothing is blocked, and the fix is a conversation and a recorded clearance, not another link. */
  it("raises a referral a clean re-signature ended without answering", () => {
    const rows = buildDiverStatus(
      diver({
        waiver: aSignedWaiver({
          medical: aMedicalWaiverMark({
            overriddenReferral: {
              recordId: "w-referred",
              personId: "person-1",
              at: new Date("2026-06-02T15:00:00.000Z"),
            },
          }),
        }),
      }),
      null,
      { now: NOW },
    );
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      kind: "waiver",
      tone: "warning",
      sentence: { key: "divers.status.waiverReferralOpen" },
    });
    expect(rows[0]?.action).toBeUndefined();
  });

  it("raises an earlier physician refusal a clean new release cleared past", () => {
    const rows = buildDiverStatus(
      diver({
        waiver: aSignedWaiver({
          medical: aMedicalWaiverMark({
            overriddenRefusal: {
              recordId: "w-refused",
              personId: "person-1",
              at: new Date("2026-06-02T15:00:00.000Z"),
            },
          }),
        }),
      }),
      null,
      { now: NOW },
    );
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      kind: "waiver",
      tone: "warning",
      sentence: { key: "divers.status.waiverEarlierRefusal" },
    });
  });

  it("says nothing about a current release with no referral behind it", () => {
    const rows = buildDiverStatus(
      diver({ waiver: aSignedWaiver({ medical: aMedicalWaiverMark() }) }),
      null,
      { now: NOW },
    );
    expect(rows.filter((row) => row.kind === "waiver")).toHaveLength(0);
  });

  it("counts money owed and points at the invoice that owes it", () => {
    const rows = buildDiverStatus(
      diver({
        bookings: [booking("b1", LAST_MONTH)],
        orders: [aProfileOrder({ order: { id: "order-9", bookingId: "b1", status: "open" } })],
      }),
      null,
      { now: NOW },
    );
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      kind: "payment",
      tone: "warning",
      action: { target: "collect" },
      orderId: "order-9",
    });
  });

  it("asks for an emergency contact when either half of it is missing", () => {
    const rows = buildDiverStatus(diver({ person: { emergencyContactPhone: "" } }), null, {
      now: NOW,
    });
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ kind: "contact", tone: "warning" });
  });
});

describe("a departure the diver is actually on", () => {
  it("escalates to danger and carries the blocker, not a sentence of its own", () => {
    const rows = buildDiverStatus(
      diver({
        bookings: [booking("b1", TOMORROW)],
        certifications: [aLevelCard({ id: "c1" })],
      }),
      blocked("certification_pending"),
      { now: NOW },
    );
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      kind: "certification",
      tone: "danger",
      sentence: { blocker: { code: "certification_pending" } },
      tripContext: { tripId: "trip-b1" },
    });
  });

  it("puts the boat's blocker above the record's own housekeeping", () => {
    const rows = buildDiverStatus(
      diver({
        person: { emergencyContactName: "" },
        bookings: [booking("b1", TOMORROW)],
        waiver: { state: "none" },
      }),
      blocked("waiver_not_sent"),
      { now: NOW },
    );
    expect(rows.map((row) => row.tone)).toEqual(["danger", "warning"]);
    expect(rows.map((row) => row.kind)).toEqual(["waiver", "contact"]);
  });

  it("keeps one row per kind — three pending cards are one job", () => {
    const rows = buildDiverStatus(
      diver({
        certifications: [aLevelCard({ id: "c1" }), aLevelCard({ id: "c2" })],
        specialtyCertifications: [aSpecialtyCard({ id: "s1" })],
      }),
      null,
      { now: NOW },
    );
    expect(rows).toHaveLength(1);
    expect(rows[0]?.sentence).toEqual({
      key: "divers.status.cardsWaiting",
      values: { count: 3 },
    });
  });
});

describe("the late-arrival buffer", () => {
  /** A boat that left at 7:00 is not "in the past" at 7:05. */
  it("keeps a departure ahead of the diver for an hour past its start", () => {
    const entry = booking("b1", new Date("2026-08-26T17:30:00.000Z"));
    expect(bookingIsAhead(entry, NOW)).toBe(true);
    expect(bookingIsAhead(entry, new Date("2026-08-26T18:31:00.000Z"))).toBe(false);
  });

  it("measures status against the soonest departure still ahead", () => {
    const record = diver({
      bookings: [booking("later", new Date("2026-09-04T11:00:00.000Z")), booking("b1", TOMORROW)],
    });
    expect(nextBookingAhead(record, NOW)?.booking.id).toBe("b1");
  });

  it("ignores a canceled seat and a canceled departure", () => {
    const record = diver({
      bookings: [
        booking("cancelled-seat", TOMORROW, { status: "cancelled" }),
        {
          ...booking("blown-out", TOMORROW),
          trip: { ...booking("x", TOMORROW).trip, status: "cancelled" },
        },
      ],
    });
    expect(nextBookingAhead(record, NOW)).toBeNull();
  });
});

/**
 * With no order, the act is `#the-story`, whose only act `canRaiseInvoiceFor` can remove. The row
 * stays either way: the ledger reads the diver's standing, not the viewer's permissions.
 */
describe("the Collect act, and whether it has anywhere to go", () => {
  function owesUninvoiced() {
    return diver({
      bookings: [booking("b1", LAST_MONTH)],
      bookingPayments: [
        aProfileBookingPayment({ booking: { id: "b1" }, payment: { status: "unpaid" } }),
      ],
    });
  }

  it("keeps the sentence and drops the fix when there is nowhere to go", () => {
    const rows = buildDiverStatus(owesUninvoiced(), null, {
      now: NOW,
      collectHasSomewhereToGo: false,
    });

    const money = rows.filter((row) => row.kind === "payment");
    expect(money, "the row itself is not the reader's to lose").toHaveLength(1);
    expect(money[0]?.sentence).toEqual({ key: "divers.status.openBalance", values: { count: 1 } });
    expect(money[0]?.action).toBeUndefined();
    expect(money[0]?.orderId).toBeUndefined();
  });

  it("keeps the fix for a reader who can raise the invoice it points at", () => {
    const rows = buildDiverStatus(owesUninvoiced(), null, {
      now: NOW,
      collectHasSomewhereToGo: true,
    });

    expect(rows.filter((row) => row.kind === "payment")[0]?.action).toMatchObject({
      target: "collect",
    });
  });

  /** An order is a page open to any staffer. */
  it("keeps the fix when an order exists, whatever the reader may raise", () => {
    const rows = buildDiverStatus(
      diver({
        bookings: [booking("b1", LAST_MONTH)],
        orders: [aProfileOrder({ order: { id: "order-9", bookingId: "b1", status: "open" } })],
      }),
      null,
      { now: NOW, collectHasSomewhereToGo: false },
    );

    expect(rows[0]).toMatchObject({ action: { target: "collect" }, orderId: "order-9" });
  });

  /** Off the record, `fixHref` navigates to the record, which is somewhere to go whatever the reader may do. */
  it("assumes somewhere to go when nobody says otherwise", () => {
    const rows = buildDiverStatus(owesUninvoiced(), null, { now: NOW });

    expect(rows.filter((row) => row.kind === "payment")[0]?.action).toMatchObject({
      target: "collect",
    });
  });
});

describe("the fix beside a card the boat will not take", () => {
  const NEXT_WEEK = new Date("2026-09-02T11:00:00.000Z");

  /** No card on the record fixes a level they do not hold; the booking is where it gets fixed. */
  it("sends a level the diver does not reach to the booking, as danger", () => {
    const rows = buildDiverStatus(
      diver({
        bookings: [booking("b1", TOMORROW)],
        specialtyCertifications: [aSpecialtyCard({ id: "s1" })],
      }),
      {
        status: "blocked",
        blockers: [
          {
            code: "certification_insufficient",
            params: { requiredLevel: "advanced_open_water", heldLevel: "open_water" },
          },
        ],
      },
      { now: NOW },
    );
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      kind: "certification",
      tone: "danger",
      action: { labelKey: "divers.status.acts.openBooking", target: "open_booking" },
      tripContext: { tripId: "trip-b1", bookingId: "b1" },
    });
  });

  it("offers the capture form when nothing is on file", () => {
    const rows = buildDiverStatus(
      diver({ bookings: [booking("b1", TOMORROW)] }),
      blocked("certification_missing"),
      { now: NOW },
    );
    expect(rows[0]).toMatchObject({ tone: "danger", action: { target: "add_card" } });
  });

  it("points a card the ended course should have produced at that session's roster (issue #2058)", () => {
    const rows = buildDiverStatus(
      diver({ bookings: [booking("b1", TOMORROW)] }),
      {
        status: "blocked",
        blockers: [{ code: "certification_missing", params: { endedCourseTripId: "aow-session" } }],
      },
      { now: NOW },
    );
    expect(rows[0]).toMatchObject({
      kind: "certification",
      tone: "danger",
      action: { labelKey: "divers.status.acts.openCourseRoster", target: "open_course_roster" },
      courseTripId: "aow-session",
      tripContext: { tripId: "trip-b1", bookingId: "b1" },
    });
    // It leaves the page, so it stays in the ledger rather than folding into the file.
    const row = rows[0];
    if (!row) throw new Error("row missing");
    expect(foldsIntoFile(row)).toBe(false);
  });

  it("reads a diver booked on the course that gets them there as a plan, with no fix", () => {
    const rows = buildDiverStatus(
      diver({ bookings: [booking("b1", TOMORROW)] }),
      {
        status: "blocked",
        blockers: [{ code: "certification_in_training", params: { requiredLevel: "open_water" } }],
      },
      { now: NOW },
    );
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ kind: "certification", tone: "warning" });
    expect(rows[0]?.action).toBeUndefined();
  });

  it("measures the card row against the departure the loader picked, not only the next one", () => {
    const later = booking("b2", NEXT_WEEK);
    const rows = buildDiverStatus(
      diver({ bookings: [booking("b1", TOMORROW), later] }),
      { status: "ready", blockers: [] },
      {
        now: NOW,
        certification: {
          entry: later,
          readiness: {
            status: "blocked",
            blockers: [
              {
                code: "certification_insufficient",
                params: { requiredLevel: "advanced_open_water", heldLevel: "open_water" },
              },
            ],
          },
        },
      },
    );
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      tone: "danger",
      tripContext: { tripId: "trip-b2", bookingId: "b2", startsAt: NEXT_WEEK },
    });
  });
});

describe('which card "Verify it" is about', () => {
  it("sends a level blocker to the level card, a specialty blocker to that specialty", () => {
    const level = buildDiverStatus(
      diver({ bookings: [booking("b1", TOMORROW)] }),
      blocked("certification_pending"),
      { now: NOW },
    );
    expect(level[0]).toMatchObject({ action: { target: "verify" }, verifies: "level" });

    const deep = buildDiverStatus(
      diver({ bookings: [booking("b1", TOMORROW)] }),
      {
        status: "blocked",
        blockers: [{ code: "specialty_pending", params: { specialty: "deep" } }],
      },
      { now: NOW },
    );
    expect(deep[0]).toMatchObject({ action: { target: "verify" }, verifies: "deep" });
  });
});

/** A row whose fix is in a file row's door belongs to that row; the ledger keeps money and fixes that leave the page. */
describe("splitting the status between the ledger and the file", () => {
  it("hands contact, waiver and a card to add to their file rows", () => {
    const rows = buildDiverStatus(
      diver({
        person: { emergencyContactName: null },
        waiver: { state: "none" } as DiverProfile["waiver"],
        bookings: [booking("b1", TOMORROW)],
      }),
      {
        status: "blocked",
        blockers: [{ code: "waiver_not_sent" }, { code: "certification_missing" }],
      } as ReadinessResult,
      { now: NOW },
    );
    const { ledger, file } = splitDiverStatus(rows);
    expect(ledger).toEqual([]);
    expect(file.contact).toMatchObject({ kind: "contact", tone: "warning" });
    expect(file.waiver).toMatchObject({ kind: "waiver", tone: "danger" });
    expect(file.certification).toMatchObject({
      kind: "certification",
      action: { target: "add_card" },
    });
  });

  it("keeps a seat to change on its departure in the ledger", () => {
    const rows = buildDiverStatus(
      diver({ bookings: [booking("b1", TOMORROW)] }),
      blocked("certification_insufficient"),
      { now: NOW },
    );
    const { ledger, file } = splitDiverStatus(rows);
    expect(ledger).toHaveLength(1);
    expect(ledger[0]).toMatchObject({ action: { target: "open_booking" } });
    expect(file.certification).toBeUndefined();
  });
});

describe("the blockers the record used to miss", () => {
  const NEXT_WEEK = new Date("2026-09-02T11:00:00.000Z");

  it("names an age under the departure's minimum and sends the fix to the date of birth", () => {
    const rows = buildDiverStatus(
      diver({ bookings: [booking("b1", TOMORROW)] }),
      {
        status: "blocked",
        blockers: [{ code: "under_minimum_age", params: { age: 13, minimumAge: 15 } }],
      },
      { now: NOW },
    );
    expect(rows).toEqual([
      expect.objectContaining({
        kind: "contact",
        tone: "danger",
        sentence: { blocker: { code: "under_minimum_age", params: { age: 13, minimumAge: 15 } } },
        action: { labelKey: "divers.status.acts.editContact", target: "edit_contact" },
        tripContext: expect.objectContaining({ bookingId: "b1" }),
      }),
    ]);
  });

  it("lets the age, not a missing emergency contact, speak for the contact row", () => {
    const rows = buildDiverStatus(
      diver({
        person: { emergencyContactName: null },
        bookings: [booking("b1", TOMORROW)],
      }),
      {
        status: "blocked",
        blockers: [{ code: "under_minimum_age", params: { age: 13, minimumAge: 15 } }],
      },
      { now: NOW },
    );
    const { ledger, file } = splitDiverStatus(rows);
    expect(ledger).toEqual([]);
    expect(file.contact).toMatchObject({
      tone: "danger",
      sentence: { blocker: { code: "under_minimum_age" } },
    });
  });

  it("names a seat held over who the diver is, with both names, on the boat it is on", () => {
    const rows = buildDiverStatus(
      diver({
        bookings: [
          booking("b1", TOMORROW),
          booking("b2", NEXT_WEEK, {
            identityUnconfirmedAt: LAST_MONTH,
            identityBookedAs: "Ama Mensah",
          }),
        ],
      }),
      { status: "ready", blockers: [] },
      { now: NOW },
    );
    expect(rows).toEqual([
      expect.objectContaining({
        kind: "identity",
        tone: "danger",
        sentence: {
          key: "shared.identityCheck.reasonPickedName",
          values: { bookedAs: "Ama Mensah", name: "Grace Mensah" },
        },
        action: { labelKey: "divers.status.acts.openBooking", target: "open_booking" },
        tripContext: expect.objectContaining({ bookingId: "b2", startsAt: NEXT_WEEK }),
      }),
    ]);
    // A question about one seat: it stays in the ledger, never a file row.
    expect(splitDiverStatus(rows).ledger).toHaveLength(1);
  });

  it("falls back to the shared blocker sentence when the booked-as name was never kept", () => {
    const rows = buildDiverStatus(
      diver({ bookings: [booking("b1", TOMORROW, { identityUnconfirmedAt: LAST_MONTH })] }),
      { status: "ready", blockers: [] },
      { now: NOW },
    );
    expect(rows[0]).toMatchObject({
      kind: "identity",
      sentence: { blocker: { code: "identity_unconfirmed" } },
    });
  });

  it("ignores a held seat on a departure that has already gone", () => {
    const rows = buildDiverStatus(
      diver({ bookings: [booking("b1", LAST_MONTH, { identityUnconfirmedAt: LAST_MONTH })] }),
      null,
      { now: NOW },
    );
    expect(rows).toEqual([]);
  });

  it("says a missing specialty alongside the level the departure needs", () => {
    const rows = buildDiverStatus(
      diver({ bookings: [booking("b1", TOMORROW)] }),
      {
        status: "blocked",
        blockers: [
          {
            code: "certification_insufficient",
            params: { requiredLevel: "advanced_open_water", heldLevel: "open_water" },
          },
          { code: "specialty_missing", params: { specialty: "deep" } },
        ],
      } as ReadinessResult,
      { now: NOW },
    );
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      sentence: { blocker: { code: "certification_insufficient" } },
      alsoBlockers: [{ code: "specialty_missing" }],
    });
  });
});

describe("a diver a physician refused (H-20261007-after-physician-says-no)", () => {
  const DISCLOSED = new Date("2026-07-14T15:00:00.000Z");
  const DECLINED = new Date("2026-07-21T15:00:00.000Z");
  const refused = aWaiverRecord({
    id: "w-refused",
    status: "medical_review",
    signedAt: DISCLOSED,
    medicalClearanceDeclinedAt: DECLINED,
    medicalClearanceDeclinedByPersonId: "staff-1",
    medicalClearanceEvaluatedOn: "2026-07-20",
    medicalClearancePhysicianName: "Dr. Ana Ruiz",
    createdAt: new Date("2026-07-14T14:00:00.000Z"),
  });

  function onTomorrowsBoat(records: WaiverRecord[], seat: WaiverRecord | null) {
    const profile = diver({
      bookings: [booking("b1", TOMORROW)],
      waiver: shopWaiverStanding({
        personSignedWaivers: records,
        currentTemplateVersion: 1,
        now: NOW,
      }),
    });
    const readiness = calculateReadiness({
      timezone: "UTC",
      requirement: aTripRequirement({ tripId: "trip-b1" }),
      waiver: seat,
      certifications: [],
      participantType: "diver",
      now: NOW,
    });
    return buildDiverStatus(profile, readiness, { now: NOW }).filter(
      (row) => row.kind === "waiver",
    );
  }

  it("blocks the boat on the refusal and offers no fresh link to answer the questionnaire again", () => {
    const rows = onTomorrowsBoat([refused], refused);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      tone: "danger",
      sentence: { blocker: { code: "medical_not_cleared" } },
      tripContext: { tripId: "trip-b1" },
    });
    expect(rows[0]?.action).toBeUndefined();
  });

  it("says a physician did not clear them, with no fresh link, when no boat is ahead", () => {
    const rows = buildDiverStatus(
      diver({
        waiver: shopWaiverStanding({
          personSignedWaivers: [refused],
          currentTemplateVersion: 1,
          now: NOW,
        }),
      }),
      null,
      { now: NOW },
    );
    expect(rows).toEqual([
      { kind: "waiver", tone: "danger", sentence: { key: "divers.status.waiverNotCleared" } },
    ]);
  });

  it("offers the fresh link to a cleared diver whose release ran out, on the same boat", () => {
    const cleared = aWaiverRecord({
      id: "w-cleared",
      status: "medical_review",
      signedAt: new Date("2025-06-02T15:00:00.000Z"),
      medicalClearedAt: new Date("2025-06-09T15:00:00.000Z"),
      medicalClearedByPersonId: "staff-1",
      medicalClearanceEvaluatedOn: "2025-06-08",
      medicalClearancePhysicianName: "Dr. Ana Ruiz",
      createdAt: new Date("2025-06-02T14:00:00.000Z"),
    });
    const rows = onTomorrowsBoat([cleared], null);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      tone: "danger",
      action: { labelKey: "divers.status.acts.sendWaiver", target: "send_waiver" },
    });
  });

  it("boards a clean release signed after the refusal was retired, warning of the refusal", () => {
    const retired = { ...refused, supersededAt: new Date("2026-07-22T15:00:00.000Z") };
    const fresh = aWaiverRecord({
      id: "w-fresh",
      signedAt: new Date("2026-07-23T15:00:00.000Z"),
      medicalAnswers: { questionnaireId: "rstc", questionnaireVersion: 1, responses: {} },
      createdAt: new Date("2026-07-22T15:00:00.000Z"),
    });
    const rows = onTomorrowsBoat([retired, fresh], fresh);
    expect(rows).toEqual([
      { kind: "waiver", tone: "warning", sentence: { key: "divers.status.waiverEarlierRefusal" } },
    ]);
  });
});
