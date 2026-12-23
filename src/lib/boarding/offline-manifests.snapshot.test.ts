import { describe, expect, it } from "vitest";
import { EMPTY_EMERGENCY_REFERENCE } from "@/lib/safety/emergency-reference";
import {
  MANIFEST_TRIP_FACTS,
  SOLD_AS_DIVER,
} from "@/test/substrate-fixtures/lib/manifest-test-fixtures";
import type { TripManifest } from "./manifest-types";
import { serializeManifests } from "./offline-manifests";

describe("offline manifest policy", () => {
  it("carries the implied flag through serialization", () => {
    const manifest: TripManifest = {
      trip: {
        ...MANIFEST_TRIP_FACTS,
        id: "trip-1",
        title: "Two-Tank Reef",
        startsAt: new Date("2026-07-20T12:00:00.000Z"),
        endsAt: new Date("2026-07-20T16:00:00.000Z"),
        plannedDives: 2,
      },
      checkpoint: "after_dive_1",
      crew: [],
      completeness: {
        complete: false,
        diversAccountedFor: true,
        crewAccountedFor: false,
        reason: "crew_none_assigned",
        crewReason: "crew_none_assigned",
        crewCounts: {
          crewAwaiting: 0,
          crewNotBackAboard: 0,
          crewAshore: 0,
          crewAssigned: 0,
        },
      },
      divers: [
        {
          ...SOLD_AS_DIVER,
          bookingId: "carried",
          fullName: "Carried Diver",
          email: "carried@example.com",
          emergencyContactName: null,
          emergencyContactPhone: null,
          readiness: { status: "ready", blockers: [] },
          rentalFit: { state: "own_kit" },
          nitroxRequested: false,
          checkedIn: false,
          rollCall: {
            state: "not_boarded",
            occurredAt: new Date("2026-07-20T13:30:00.000Z"),
            recordedByName: "Dana Divemaster",
            implied: true,
          },
          buddyAlert: null,
        },
      ],
      summary: {
        totalDivers: 1,
        ready: 1,
        blocked: 0,
        boarded: 0,
        notBoarded: 1,
        notBackAboard: 0,
        awaiting: 0,
        unaccountedFor: 0,
        overCapacity: 0,
        overBoatCapacity: 0,
        notHere: 0,
      },
    };

    const payload = serializeManifests({
      manifests: [manifest],
      shop: {
        slug: "blue-mantis",
        name: "Blue Mantis",
        timezone: "America/New_York",
        emergencyReference: EMPTY_EMERGENCY_REFERENCE,
      },
      resolveBlockerText: (blocker) => blocker.code,
    });
    expect(payload.manifests[0]?.divers[0]?.rollCall).toEqual({
      state: "not_boarded",
      occurredAt: "2026-07-20T13:30:00.000Z",
      recordedByName: "Dana Divemaster",
      implied: true,
    });
    // Private data the dock does not need is still dropped.
    expect(payload.manifests[0]?.divers[0]?.email).toBeNull();
  });

  it("carries the boat's papers and safety kit as worded lines, and nothing for a boat with none", () => {
    const shop = {
      slug: "blue-mantis",
      name: "Blue Mantis",
      timezone: "America/New_York",
      emergencyReference: EMPTY_EMERGENCY_REFERENCE,
    };
    const section = {
      heading: "Mantis I: papers and safety kit",
      lines: [
        { text: "No emergency oxygen aboard", tone: "danger" as const },
        { text: "Flares: expired 3 days ago", tone: "warning" as const },
      ],
    };
    const saved = serializeManifests({
      manifests: [baseManifest()],
      shop,
      resolveBlockerText: (blocker) => blocker.code,
      checklist: [],
      boatSafety: section,
    });
    // Words, not codes: the dock reads it with no server to word it.
    expect(saved.boatSafety).toEqual(section);
    expect(
      serializeManifests({
        manifests: [baseManifest()],
        shop,
        resolveBlockerText: (blocker) => blocker.code,
        checklist: [],
        boatSafety: null,
      }),
    ).not.toHaveProperty("boatSafety");
  });

  /** One ready diver on a two-dive departure — the shape these serialization cases vary. */
  function baseManifest(): TripManifest {
    return {
      trip: {
        ...MANIFEST_TRIP_FACTS,
        id: "trip-1",
        title: "Two-Tank Reef",
        startsAt: new Date("2026-07-20T12:00:00.000Z"),
        endsAt: new Date("2026-07-20T16:00:00.000Z"),
        plannedDives: 2,
      },
      checkpoint: "after_dive_1",
      crew: [],
      completeness: {
        complete: false,
        diversAccountedFor: false,
        crewAccountedFor: false,
        reason: "divers_awaiting",
        crewReason: "crew_none_assigned",
        crewCounts: { crewAwaiting: 0, crewNotBackAboard: 0, crewAshore: 0, crewAssigned: 0 },
      },
      divers: [
        {
          ...SOLD_AS_DIVER,
          bookingId: "booking-1",
          fullName: "Nobody Asked",
          email: "nobody@example.com",
          emergencyContactName: null,
          emergencyContactPhone: null,
          readiness: { status: "ready", blockers: [] },
          rentalFit: { state: "own_kit" },
          nitroxRequested: false,
          checkedIn: false,
          rollCall: undefined,
          buddyAlert: null,
        },
      ],
      summary: {
        totalDivers: 1,
        ready: 1,
        blocked: 0,
        boarded: 0,
        notBoarded: 0,
        notBackAboard: 0,
        awaiting: 1,
        unaccountedFor: 1,
        overCapacity: 0,
        overBoatCapacity: 0,
        notHere: 0,
      },
    } as TripManifest;
  }

  it("saves a held seat without the matched person's particulars (issue #1690)", () => {
    // The copy that lives longest on a crew phone is the last one that should
    // carry a stranger's next of kin, sizes or medical hold. The seat stays,
    // blocked, with its identity code, which is how the saved copy says why.
    const base = baseManifest();
    const shop = {
      slug: "blue-mantis",
      name: "Blue Mantis",
      timezone: "America/New_York",
      emergencyReference: EMPTY_EMERGENCY_REFERENCE,
    };
    const heldDiver = {
      ...base.divers[0],
      emergencyContactName: "Luis Santos",
      emergencyContactPhone: "+1-305-555-0199",
      rentalFit: { state: "own_kit" },
      nitroxRequested: true,
      checkedIn: true,
      identityClaim: { bookedAs: "Maria" },
      readiness: {
        status: "blocked",
        blockers: [{ code: "identity_unconfirmed" }, { code: "medical_review" }],
      },
    } as TripManifest["divers"][number];
    const payload = serializeManifests({
      manifests: [{ ...base, divers: [heldDiver] }],
      shop,
      // The resolver sees the withheld row, so it can say other holds apply.
      resolveBlockerText: (blocker, diver) =>
        `${blocker.code}${diver.moreHoldsBehindConfirmation ? "+more" : ""}`,
    });
    expect(payload.manifests[0]?.divers[0]).toMatchObject({
      ...SOLD_AS_DIVER,
      bookingId: "booking-1",
      // Named as booked: the phone never names the matched person.
      fullName: "Maria",
      identityWithheld: true,
      emergencyContactName: null,
      emergencyContactPhone: null,
      rentalFit: { state: "not_recorded" },
      nitroxRequested: false,
      checkedIn: true,
      readiness: {
        status: "blocked",
        blockers: [{ code: "identity_unconfirmed", text: "identity_unconfirmed+more" }],
      },
    });
    expect(JSON.stringify(payload)).not.toContain("Nobody Asked");

    // Confirmed, the same diver's contact rides as it always has.
    const confirmed = serializeManifests({
      manifests: [
        {
          ...base,
          divers: [
            {
              ...heldDiver,
              identityClaim: undefined,
              readiness: { status: "blocked", blockers: [{ code: "medical_review" }] },
            },
          ],
        },
      ],
      shop,
      resolveBlockerText: (blocker) => blocker.code,
    });
    expect(confirmed.manifests[0]?.divers[0]?.identityWithheld).toBeUndefined();
    expect(confirmed.manifests[0]?.divers[0]).toMatchObject({
      emergencyContactName: "Luis Santos",
      emergencyContactPhone: "+1-305-555-0199",
      nitroxRequested: true,
      readiness: { blockers: [{ code: "medical_review", text: "medical_review" }] },
    });
  });

  /**
   * **The two medical warnings the live roll call shows, and nothing else of
   * the medical mark**. A crew at the rail with no signal saw
   * neither "re-signed after a referral with no physician clearance" nor "a
   * physician did not clear this person (earlier waiver)". The copy carries the
   * two dates, never the refused record's id, the release's source or date,
   * the guardian, or any answer.
   */
  describe("medical warnings", () => {
    const shop = {
      slug: "blue-mantis",
      name: "Blue Mantis",
      timezone: "America/New_York",
      emergencyReference: EMPTY_EMERGENCY_REFERENCE,
    };
    const mark = (
      overrides: Partial<NonNullable<TripManifest["divers"][number]["medicalWaiver"]>>,
    ): NonNullable<TripManifest["divers"][number]["medicalWaiver"]> => ({
      at: new Date("2026-07-01T15:00:00.000Z"),
      source: "digital",
      overriddenReferralAt: null,
      overriddenReferral: null,
      overriddenRefusal: null,
      clearance: { recordId: "clearance-record-secret", documentOnFile: true, fromDiver: false },
      guardian: null,
      ...overrides,
    });
    const save = (medicalWaiver: TripManifest["divers"][number]["medicalWaiver"], held = false) => {
      const base = baseManifest();
      const diver = {
        ...base.divers[0],
        medicalWaiver,
        ...(held ? { identityClaim: { bookedAs: "Maria" } } : {}),
      } as TripManifest["divers"][number];
      return serializeManifests({
        manifests: [{ ...base, divers: [diver] }],
        shop,
        resolveBlockerText: (blocker) => blocker.code,
      });
    };

    it("carries both warnings as dates, and nothing else of the mark", () => {
      const payload = save(
        mark({
          overriddenReferralAt: new Date("2026-06-10T14:00:00.000Z"),
          overriddenRefusal: {
            recordId: "refused-record-secret",
            personId: "refused-person-secret",
            at: new Date("2026-05-02T13:00:00.000Z"),
          },
        }),
      );
      // Calendar days in the shop's zone — the same derivation the live roll
      // call prints (`medicalWarningDays`), never an instant.
      expect(payload.manifests[0]?.divers[0]?.medicalWarnings).toEqual({
        refusedOn: "2026-05-02",
        referredOn: "2026-06-10",
      });
      const json = JSON.stringify(payload);
      expect(json).not.toContain("refused-record-secret");
      expect(json).not.toContain("refused-person-secret");
      expect(json).not.toContain("clearance-record-secret");
      expect(json).not.toContain("medicalWaiver");
      // The release's own date is not a warning, so it does not ride.
      expect(json).not.toContain("2026-07-01T15:00:00.000Z");
    });

    it("carries each warning on its own", () => {
      expect(
        save(mark({ overriddenReferralAt: new Date("2026-06-10T14:00:00.000Z") })).manifests[0]
          ?.divers[0]?.medicalWarnings,
      ).toEqual({ referredOn: "2026-06-10" });
      expect(
        save(
          mark({
            overriddenRefusal: {
              recordId: "r",
              personId: "p",
              at: new Date("2026-05-02T13:00:00.000Z"),
            },
          }),
        ).manifests[0]?.divers[0]?.medicalWarnings,
      ).toEqual({ refusedOn: "2026-05-02" });
    });

    it("dates a refusal by the physician's evaluation day", () => {
      expect(
        save(
          mark({
            overriddenRefusal: {
              recordId: "r",
              personId: "p",
              at: new Date("2026-05-20T13:00:00.000Z"),
              evaluatedOn: "2026-05-02",
            },
          }),
        ).manifests[0]?.divers[0]?.medicalWarnings,
      ).toEqual({ refusedOn: "2026-05-02" });
    });

    it("writes no medical field at all for a diver with no warning", () => {
      for (const medicalWaiver of [mark({}), null, undefined]) {
        const diver = save(medicalWaiver).manifests[0]?.divers[0] as Record<string, unknown>;
        expect(diver).not.toHaveProperty("medicalWarnings");
      }
    });

    it("never writes a held seat's warnings, which belong to a person nobody confirmed", () => {
      const payload = save(
        mark({
          overriddenRefusal: {
            recordId: "r",
            personId: "p",
            at: new Date("2026-05-02T13:00:00.000Z"),
          },
        }),
        true,
      );
      expect(payload.manifests[0]?.divers[0]).not.toHaveProperty("medicalWarnings");
    });
  });

  it("carries the counter's write-off to the dock, so a released seat is not a late diver", () => {
    // The dock copy is the only copy at the rail, and without this
    // field a name the counter settled at 07:20 reads on it exactly like a
    // diver still walking down the pier. It is the desk's statement, not the
    // boat's: the page wears it with the same "when saved" qualifier every
    // readiness word there does, and it refuses no boarding.
    const base = baseManifest();
    const manifest: TripManifest = {
      ...base,
      divers: [{ ...base.divers[0], notHere: true } as TripManifest["divers"][number]],
    };
    const payload = serializeManifests({
      manifests: [manifest],
      shop: {
        slug: "blue-mantis",
        name: "Blue Mantis",
        timezone: "America/New_York",
        emergencyReference: EMPTY_EMERGENCY_REFERENCE,
      },
      resolveBlockerText: (blocker) => blocker.code,
    });
    expect(payload.manifests[0]?.divers[0]?.notHere).toBe(true);
    // Absent means nobody was written off — which is every copy saved before
    // the counter could say it, and the safe direction: the crew go looking.
    const quiet = serializeManifests({
      manifests: [baseManifest()],
      shop: {
        slug: "blue-mantis",
        name: "Blue Mantis",
        timezone: "America/New_York",
        emergencyReference: EMPTY_EMERGENCY_REFERENCE,
      },
      resolveBlockerText: (blocker) => blocker.code,
    });
    expect(quiet.manifests[0]?.divers[0]?.notHere).toBeUndefined();
  });

  it("carries a diver's own running-late word to the dock as an instant, and nothing when silent", () => {
    // The captain at the rail with no signal is exactly who needs to
    // know a missing name said they are on the way. One instant, no channel,
    // no message text: the viewer words it and hides it once they board.
    const shop = {
      slug: "blue-mantis",
      name: "Blue Mantis",
      timezone: "America/New_York",
      emergencyReference: EMPTY_EMERGENCY_REFERENCE,
    };
    const base = baseManifest();
    const late: TripManifest = {
      ...base,
      divers: [
        {
          ...base.divers[0],
          runningLateAt: new Date("2026-07-20T11:42:00.000Z"),
        } as TripManifest["divers"][number],
      ],
    };
    const payload = serializeManifests({
      manifests: [late],
      shop,
      resolveBlockerText: (blocker) => blocker.code,
    });
    expect(payload.manifests[0]?.divers[0]?.runningLateAt).toBe("2026-07-20T11:42:00.000Z");
    // Absent rather than null, so a copy with nobody late serializes to
    // exactly what it did before the field.
    const quiet = serializeManifests({
      manifests: [baseManifest()],
      shop,
      resolveBlockerText: (blocker) => blocker.code,
    });
    expect(quiet.manifests[0]?.divers[0]).not.toHaveProperty("runningLateAt");
  });

  it("carries a buddy as a name only — never an id, never a computed divergence", () => {
    // The dock copy *displays* buddy teams; whether a pair is split is a
    // live-roll-call read, and a snapshot cannot know who came back (ADR
    // 20260804-buddy-teams). Shipping only the name is what keeps that
    // derivation impossible offline rather than merely unimplemented.
    const manifest: TripManifest = {
      trip: {
        ...MANIFEST_TRIP_FACTS,
        id: "trip-1",
        title: "Two-Tank Reef",
        startsAt: new Date("2026-07-20T12:00:00.000Z"),
        endsAt: new Date("2026-07-20T16:00:00.000Z"),
        plannedDives: 2,
      },
      checkpoint: "after_dive_1",
      crew: [],
      completeness: {
        complete: false,
        diversAccountedFor: false,
        crewAccountedFor: false,
        reason: "divers_awaiting",
        crewReason: "crew_none_assigned",
        crewCounts: {
          crewAwaiting: 0,
          crewNotBackAboard: 0,
          crewAshore: 0,
          crewAssigned: 0,
        },
      },
      divers: [
        {
          ...SOLD_AS_DIVER,
          bookingId: "booking-tom",
          fullName: "Tom Okafor",
          email: "tom@example.com",
          emergencyContactName: null,
          emergencyContactPhone: null,
          readiness: { status: "ready", blockers: [] },
          rentalFit: { state: "own_kit" },
          nitroxRequested: false,
          checkedIn: false,
          buddyTeam: {
            teamId: "team-1",
            others: [
              { kind: "diver", bookingId: "booking-lena", fullName: "Lena Fischer" },
              { kind: "crew", personId: "person-keiko", fullName: "Keiko Tanaka" },
            ],
          },
          rollCall: {
            state: "boarded",
            occurredAt: new Date("2026-07-20T13:30:00.000Z"),
            recordedByName: "Dana Divemaster",
          },
          buddyAlert: "separated_after_dive",
        },
        {
          ...SOLD_AS_DIVER,
          bookingId: "booking-omar",
          fullName: "Omar Haddad",
          email: null,
          emergencyContactName: null,
          emergencyContactPhone: null,
          readiness: { status: "ready", blockers: [] },
          rentalFit: { state: "own_kit" },
          nitroxRequested: false,
          checkedIn: false,
          rollCall: undefined,
          buddyAlert: null,
        },
      ],
      summary: {
        totalDivers: 2,
        ready: 2,
        blocked: 0,
        boarded: 1,
        notBoarded: 0,
        notBackAboard: 0,
        awaiting: 1,
        unaccountedFor: 1,
        overCapacity: 0,
        overBoatCapacity: 0,
        notHere: 0,
      },
    };

    const payload = serializeManifests({
      manifests: [manifest],
      shop: {
        slug: "blue-mantis",
        name: "Blue Mantis",
        timezone: "America/New_York",
        emergencyReference: EMPTY_EMERGENCY_REFERENCE,
      },
      resolveBlockerText: (blocker) => blocker.code,
    });
    const [tom, omar] = payload.manifests[0]?.divers ?? [];
    // Every teammate, crew included, by name — and only by name.
    expect(tom?.buddyTeamNames).toEqual(["Lena Fischer", "Keiko Tanaka"]);
    // An unteamed diver stays honestly empty rather than absent-by-accident.
    expect(omar?.buddyTeamNames).toEqual([]);
    // Neither a teammate's id nor the live alert crosses to the device — an id
    // would invite computing a divergence a snapshot cannot know.
    expect(tom).not.toHaveProperty("buddyTeam");
    expect(tom).not.toHaveProperty("buddyAlert");
    expect(JSON.stringify(tom)).not.toContain("booking-lena");
    expect(JSON.stringify(tom)).not.toContain("person-keiko");
  });

  it("never writes age, minor status, or birthdays to a crew device", () => {
    // H-20260730-minimum-age-gate-data put these on the roster and the live manifest — staff screens. The
    // offline copy is different: it persists to a personal phone for up to two
    // weeks with no delete button, nothing renders these fields there, and they
    // describe children. The payload type is an allow-list so a future field
    // can't repeat the mistake; this asserts the behaviour that type protects.
    const manifest: TripManifest = {
      trip: {
        ...MANIFEST_TRIP_FACTS,
        id: "trip-1",
        title: "Two-Tank Reef",
        startsAt: new Date("2026-07-20T12:00:00.000Z"),
        endsAt: new Date("2026-07-20T16:00:00.000Z"),
        plannedDives: 2,
      },
      checkpoint: "departure",
      crew: [],
      completeness: {
        complete: false,
        diversAccountedFor: false,
        crewAccountedFor: false,
        reason: "divers_awaiting",
        crewReason: "crew_none_assigned",
        crewCounts: {
          crewAwaiting: 0,
          crewNotBackAboard: 0,
          crewAshore: 0,
          crewAssigned: 0,
        },
      },
      divers: [
        {
          ...SOLD_AS_DIVER,
          bookingId: "booking-1",
          fullName: "Lena Fischer",
          email: "lena@example.com",
          emergencyContactName: null,
          emergencyContactPhone: null,
          readiness: { status: "ready", blockers: [] },
          rentalFit: { state: "own_kit" },
          nitroxRequested: false,
          checkedIn: false,
          age: 12,
          minor: true,
          birthday: { status: "today" },
          rollCall: undefined,
          buddyAlert: null,
        },
      ],
      summary: {
        totalDivers: 1,
        ready: 1,
        blocked: 0,
        boarded: 0,
        notBoarded: 0,
        notBackAboard: 0,
        awaiting: 1,
        unaccountedFor: 1,
        overCapacity: 0,
        overBoatCapacity: 0,
        notHere: 0,
      },
    };

    const payload = serializeManifests({
      manifests: [manifest],
      shop: {
        slug: "blue-mantis",
        name: "Blue Mantis",
        timezone: "America/New_York",
        emergencyReference: EMPTY_EMERGENCY_REFERENCE,
      },
      resolveBlockerText: (blocker) => blocker.code,
    });
    const diver = payload.manifests[0]?.divers[0] as Record<string, unknown> | undefined;
    expect(diver).toBeDefined();
    expect(diver).not.toHaveProperty("age");
    expect(diver).not.toHaveProperty("minor");
    expect(diver).not.toHaveProperty("birthday");
    // The serialized JSON is what actually lands in IndexedDB — check there too,
    // so an inherited property could never sneak past the assertions above.
    expect(JSON.stringify(payload)).not.toContain("minor");
    expect(JSON.stringify(payload)).not.toContain("birthday");
  });
});
