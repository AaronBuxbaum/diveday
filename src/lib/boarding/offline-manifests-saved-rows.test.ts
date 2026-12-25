import { describe, expect, it } from "vitest";
import { mapNonEmpty, type NonEmptyList } from "@/lib/platform/non-empty-list";
import { EMPTY_EMERGENCY_REFERENCE } from "@/lib/safety/emergency-reference";
import { aManifestCrewMember, aManifestDiver, aTripManifest } from "@/test/manifest";
import { serializeManifests } from "./offline-manifest-serialize";
import type { RollCallCausalContext } from "./roll-call-causality";

const shop = {
  slug: "blue-mantis",
  name: "Blue Mantis",
  timezone: "America/New_York",
  emergencyReference: EMPTY_EMERGENCY_REFERENCE,
};
const at = new Date("2026-07-20T13:30:00.000Z");

type Options = Partial<Parameters<typeof serializeManifests>[0]>;
type Diver = Parameters<typeof aManifestDiver>[0];
type Crew = Parameters<typeof aManifestCrewMember>[0];

const save = (options: Options = {}) =>
  serializeManifests({
    manifests: [aTripManifest()],
    shop,
    resolveBlockerText: (blocker) => blocker.code,
    ...options,
  });

function savedDiver(diver: Diver) {
  const [manifest] = save({
    manifests: [aTripManifest({ divers: [aManifestDiver(diver)] })],
  }).manifests;
  return manifest?.divers[0];
}
function savedCrew(member: Crew) {
  const [manifest] = save({
    manifests: [aTripManifest({ crew: [aManifestCrewMember(member)] })],
  }).manifests;
  return manifest?.crew[0];
}

const contextOn = (meetingDay: number): RollCallCausalContext => ({
  meetingDay,
  observedEvidenceIds: [],
  conflict: false,
  orderingUnknown: false,
  unknownMeetingDay: false,
  evidence: [],
});

describe("what a saved copy carries about a diver", () => {
  it("is only the plain facts for a diver with nothing to flag", () => {
    const saved = savedDiver({ readiness: { status: "ready", blockers: [] } });
    expect(Object.keys(saved ?? {}).sort()).toEqual([
      "bookedAs",
      "bookingId",
      "buddyTeamNames",
      "checkedIn",
      "email",
      "emergencyContactName",
      "emergencyContactPhone",
      "fullName",
      "nitroxRequested",
      "notHere",
      "participantType",
      "readiness",
      "rentalFit",
      "rollCall",
      "rollCallContext",
    ]);
    expect(saved?.rollCall).toBeUndefined();
  });

  it("is every flag that is true", () => {
    expect(
      savedDiver({
        personId: "person-1",
        recountRequired: true,
        historicalReviewRequired: true,
        dietaryNote: "No shellfish",
        runningLateAt: at,
        notHere: true,
        turnedAway: true,
      }),
    ).toMatchObject({
      personId: "person-1",
      recountRequired: true,
      historicalReviewRequired: true,
      dietaryNote: "No shellfish",
      runningLateAt: at.toISOString(),
      notHere: true,
      turnedAway: true,
    });
  });

  it("names a held seat's own contact, and never whose record it matched", () => {
    const contact = { name: "Luis Santos", phone: "+1-305-555-0199" };
    const held = savedDiver({ identityWithheld: true, heldEmergencyContact: contact });
    expect(held).toMatchObject({ identityWithheld: true, heldEmergencyContact: contact });
    expect(savedDiver({ identityWithheld: true, personId: "person-1" })).not.toHaveProperty(
      "personId",
    );
    expect(savedDiver({ identityWithheld: true })).not.toHaveProperty("heldEmergencyContact");
    expect(savedDiver({ heldEmergencyContact: contact })).not.toHaveProperty(
      "heldEmergencyContact",
    );
  });

  it("is a mark somebody made, with its note only when there is one", () => {
    const rollCall = { state: "boarded" as const, occurredAt: at, recordedByName: "Dana" };
    const plain = {
      state: "boarded",
      occurredAt: at.toISOString(),
      recordedByName: "Dana",
      implied: false,
    };
    expect(savedDiver({ rollCall })?.rollCall).toStrictEqual(plain);
    expect(savedDiver({ rollCall: { ...rollCall, note: "" } })?.rollCall).toStrictEqual(plain);
    expect(savedDiver({ rollCall: { ...rollCall, note: "Cramp" } })?.rollCall).toStrictEqual({
      ...plain,
      note: "Cramp",
    });
  });
});

describe("what a saved copy carries about a crew member", () => {
  it("is only the plain facts when there is nothing to flag", () => {
    expect(savedCrew({ clashes: [] })).toStrictEqual({
      id: "crew-1",
      fullName: "Keiko Tanaka",
      roles: ["divemaster"],
      buddyTeamNames: [],
      rollCallContext: undefined,
      rollCall: undefined,
    });
  });

  it("is each count still owed, each clash, and a mark somebody made", () => {
    const rollCall = { state: "not_boarded" as const, occurredAt: at, recordedByName: "Dana" };
    const member = {
      recountRequired: true,
      historicalReviewRequired: true,
      clashes: [{ tripId: "trip-2", title: "Night Dive" }],
      rollCall,
    };
    const mark = {
      state: "not_boarded",
      occurredAt: at.toISOString(),
      recordedByName: "Dana",
      implied: false,
    };
    const saved = savedCrew(member);
    expect(saved).toMatchObject({
      recountRequired: true,
      historicalReviewRequired: true,
      clashDepartures: ["Night Dive"],
    });
    expect(saved?.rollCall).toStrictEqual(mark);
    expect(savedCrew({ rollCall: { ...rollCall, note: "Last seen aft" } })?.rollCall).toStrictEqual(
      { ...mark, note: "Last seen aft" },
    );
    expect(savedCrew({ rollCall: { ...rollCall, implied: true } })?.rollCall?.implied).toBe(true);
  });
});

describe("what a saved copy carries about the boat", () => {
  it("is the day its first person was counted on, crew when there are no divers", () => {
    const diver = (day: number) => aManifestDiver({ rollCallContext: contextOn(day) });
    const crew = (day: number) => aManifestCrewMember({ rollCallContext: contextOn(day) });
    const dayOf = (...manifests: NonEmptyList<Parameters<typeof aTripManifest>[0]>) =>
      save({ manifests: mapNonEmpty(manifests, (manifest) => aTripManifest(manifest)) })
        .rollCallMeetingDay;
    expect(dayOf({ divers: [diver(2), diver(3)], crew: [crew(4)] }, { divers: [diver(5)] })).toBe(
      2,
    );
    expect(dayOf({ crew: [crew(4), crew(5)] }, { crew: [crew(6)] })).toBe(4);
    expect(dayOf({})).toBe(0);
  });

  it("is each checklist tick with who made it, and an item nobody ticked as unticked", () => {
    const { checklist } = save({
      checklist: [
        {
          id: "oxygen",
          label: "Oxygen aboard",
          check: { occurredAt: at, recordedByName: "Dana", note: "Full" },
        },
        { id: "radio", label: "Radio check" },
      ],
    });
    expect(checklist?.items).toStrictEqual([
      {
        id: "oxygen",
        label: "Oxygen aboard",
        check: {
          state: "checked",
          occurredAt: at.toISOString(),
          recordedByName: "Dana",
          note: "Full",
        },
      },
      { id: "radio", label: "Radio check", check: undefined },
    ]);
  });

  it("is what the last crew noted, and no empty heading", () => {
    const snags = { heading: "Noted last time", items: [{ line: "VHF crackles", notedBy: "Ana" }] };
    expect(save({ snags }).snags).toEqual(snags);
    expect(save({ snags: { ...snags, items: [] } })).not.toHaveProperty("snags");
    expect(save()).not.toHaveProperty("snags");
  });
});
