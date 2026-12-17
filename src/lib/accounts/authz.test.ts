import { describe, expect, it } from "vitest";
import { messagesFor } from "@/i18n/messages";
import { DIVER_LOCALES, type DiverLocale } from "@/i18n/settings";
import {
  ALL_ROLES,
  type Permission,
  can,
  canEmergencyReadMedicalAlert,
  canReadMedicalAlert,
  isStaff,
  type Role,
  STAFF_ROLES,
  staffDestinationGates,
} from "./authz";

describe("isStaff", () => {
  it("accepts any staff role", () => {
    expect(isStaff(["owner"])).toBe(true);
    expect(isStaff(["diver", "divemaster"])).toBe(true);
    expect(isStaff([])).toBe(false);
    expect(isStaff(undefined)).toBe(false);
    expect(isStaff(["crew"])).toBe(true);
    expect(isStaff(["diver"])).toBe(false);
  });
});

const NON_ACCOUNTABLE_STAFF_ROLES: readonly Role[] = ALL_ROLES.filter(
  (role) => role !== "owner" && role !== "manager",
);

describe("accountable-role gates (export/import/reports)", () => {
  const gates = [
    "exportShopData",
    "importShopData",
    "viewShopReports",
    // H-20260724-staff-role-reach: money, legal templates, and roster deletion share the same gate.
    "managePaymentSettings",
    "refund",
    // H-20260724-staff-role-reach extended: raising an invoice is the same money work as refunding one.
    "manageOrders",
    // A whole-boat price in the shop's name.
    "quoteCharter",
    "manageWaiverTemplates",
    "deleteDiver",
    // 20260726-staff-invite-accounts: invite/edit-roles/disable/remove share the same gate.
    "manageStaffAccounts",
    // 20260802-whatsapp-cloud-api-per-shop: a credential that sends as the business.
    "manageMessagingSettings",
    // The physician's evaluation. Same boundary as the shop-wide export,
    // which already hands a manager every diver's signed medical answers in
    // bulk — gating one letter tighter than the questionnaires beneath it would
    // move the door without moving the wall.
    "readMedicalClearanceDocument",
    // Every answer and the physician's name on a signed record. Same wall as the
    // bulk export; every other staff role sees only the flagged prompts.
    "readMedicalAnswers",
    // What a diver privately asked the shop to fix. Same boundary as the
    // physician's letter above, and promised to the diver in as many words —
    // the roster below holds the promise to the role set.
    "readPrivateRecapPulse",
    // K2: the shop's public reply under a review speaks in the shop's name.
    "replyToReviews",
    // D5: the activity log names each staffer's own work across the team.
    "viewShopActivity",
    // Why a crew member is away is personal; owners and managers read it.
    "readCrewAwayNote",
    // Each register carries its own gate; owner and manager today, the
    // same people the Settings gate admitted before they moved out of Settings.
    "manageBoats",
    "manageTripTags",
    "manageSafetyChecklist",
    // A dive site's level, specialties, nitrox and max depth.
    "editDiveSites",
  ] as const satisfies readonly Permission[];

  for (const permission of gates) {
    const gate = (roles: readonly Role[] | undefined) => can(roles, permission);
    describe(permission, () => {
      it("admits owner and manager", () => {
        expect(gate(["owner"])).toBe(true);
        expect(gate(["manager"])).toBe(true);
      });

      it("rejects every other staff role individually", () => {
        for (const role of NON_ACCOUNTABLE_STAFF_ROLES) {
          expect(gate([role])).toBe(false);
        }
      });

      it("admits when an accountable role is mixed in with others", () => {
        expect(gate(["instructor", "manager"])).toBe(true);
      });

      it("rejects empty and undefined roles", () => {
        expect(gate([])).toBe(false);
        expect(gate(undefined)).toBe(false);
      });
    });
  }
});

describe("readShopAnswers (every staff role)", () => {
  it("admits every staff role that can open a signed record, and nobody else", () => {
    for (const role of STAFF_ROLES) expect(can([role], "readShopAnswers")).toBe(true);
    expect(can(["diver"], "readShopAnswers")).toBe(false);
    expect(can([], "readShopAnswers")).toBe(false);
    expect(can(undefined, "readShopAnswers")).toBe(false);
  });
});

describe("canReadMedicalAlert (owner, manager, and the diver's own crew)", () => {
  const crewing = { crewsDiversDeparture: true };
  const notCrewing = { crewsDiversDeparture: false };

  it("admits the owner and a manager whether or not they crew the departure", () => {
    for (const role of ["owner", "manager"] as const) {
      expect(canReadMedicalAlert([role], crewing)).toBe(true);
      expect(canReadMedicalAlert([role], notCrewing)).toBe(true);
    }
  });

  it("admits every other staff role only while crewing the diver's departure", () => {
    for (const role of STAFF_ROLES.filter((role) => role !== "owner" && role !== "manager")) {
      expect(canReadMedicalAlert([role], crewing)).toBe(true);
      expect(canReadMedicalAlert([role], notCrewing)).toBe(false);
    }
  });

  it("never admits a diver or nobody, even on a crew list", () => {
    expect(canReadMedicalAlert(["diver"], crewing)).toBe(false);
    expect(canReadMedicalAlert([], crewing)).toBe(false);
    expect(canReadMedicalAlert(undefined, crewing)).toBe(false);
  });
});

describe("printMedicalAlerts", () => {
  it("admits every staff role but no diver or anonymous user", () => {
    for (const role of STAFF_ROLES) expect(can([role], "printMedicalAlerts")).toBe(true);
    expect(can(["diver"], "printMedicalAlerts")).toBe(false);
    expect(can([], "printMedicalAlerts")).toBe(false);
    expect(can(undefined, "printMedicalAlerts")).toBe(false);
  });
});

describe("canEmergencyReadMedicalAlert (any staffer, on the days of the trip, issue #2990)", () => {
  const today = { window: "open" } as const;

  it("admits every staff role while the trip's days are open", () => {
    for (const role of STAFF_ROLES) {
      expect(canEmergencyReadMedicalAlert([role], today)).toBe(true);
    }
  });

  it("refuses every staff role before the trip's first day and after it is over", () => {
    for (const role of STAFF_ROLES) {
      expect(canEmergencyReadMedicalAlert([role], { window: "not_yet" })).toBe(false);
      expect(canEmergencyReadMedicalAlert([role], { window: "closed" })).toBe(false);
    }
  });

  it("never admits a diver or nobody, even on the day", () => {
    expect(canEmergencyReadMedicalAlert(["diver"], today)).toBe(false);
    expect(canEmergencyReadMedicalAlert([], today)).toBe(false);
    expect(canEmergencyReadMedicalAlert(undefined, today)).toBe(false);
  });
});

describe("editCourseTemplates (owner/manager)", () => {
  it("admits owner and manager, and nobody who merely schedules a course", () => {
    expect(can(["owner"], "editCourseTemplates")).toBe(true);
    expect(can(["manager"], "editCourseTemplates")).toBe(true);
    for (const role of ["instructor", "divemaster", "captain", "crew", "diver"] as const) {
      expect(can([role], "editCourseTemplates")).toBe(false);
    }
    expect(can(undefined, "editCourseTemplates")).toBe(false);
  });
});

describe("callDayBlowout (owner/manager/captain)", () => {
  it("admits owner, manager, and captain — the people who call the weather for a whole day", () => {
    for (const role of ["owner", "manager", "captain"] as const) {
      expect(can([role], "callDayBlowout")).toBe(true);
    }
  });

  it("refuses everybody else, though they may still call one departure", () => {
    for (const role of [
      "instructor",
      "assistant_instructor",
      "divemaster",
      "crew",
      "diver",
    ] as const) {
      expect(can([role], "callDayBlowout")).toBe(false);
    }
    expect(can(undefined, "callDayBlowout")).toBe(false);
  });
});

describe("configureTrips (H-20260724-staff-role-reach — owner/manager/instructor)", () => {
  it("admits owner, manager, and instructor", () => {
    expect(can(["owner"], "configureTrips")).toBe(true);
    expect(can(["manager"], "configureTrips")).toBe(true);
    expect(can(["instructor"], "configureTrips")).toBe(true);
  });

  it("rejects the operating crew — captain, crew, divemaster — and divers", () => {
    for (const role of [
      "captain",
      "crew",
      "divemaster",
      "assistant_instructor",
      "diver",
    ] as const) {
      expect(can([role], "configureTrips")).toBe(false);
    }
  });

  it("admits when an allowed role is mixed with disallowed ones", () => {
    expect(can(["captain", "instructor"], "configureTrips")).toBe(true);
  });

  it("rejects empty and undefined roles", () => {
    expect(can([], "configureTrips")).toBe(false);
    expect(can(undefined, "configureTrips")).toBe(false);
  });
});

describe("readEveryIncidentReport (owner or manager)", () => {
  it("admits owners and managers, and nobody who only works the water", () => {
    expect(can(["owner"], "readEveryIncidentReport")).toBe(true);
    expect(can(["manager"], "readEveryIncidentReport")).toBe(true);
    expect(can(["captain", "manager"], "readEveryIncidentReport")).toBe(true);
    for (const role of ["instructor", "divemaster", "captain", "crew", "diver"] as const) {
      expect(can([role], "readEveryIncidentReport")).toBe(false);
    }
    expect(can([], "readEveryIncidentReport")).toBe(false);
    expect(can(undefined, "readEveryIncidentReport")).toBe(false);
  });
});

describe("exportIncidentRecord (owner only)", () => {
  it("admits only the owner — tighter than every other staff gate", () => {
    expect(can(["owner"], "exportIncidentRecord")).toBe(true);
    // Deliberately narrower than the owner/manager gate on the full-shop
    // export, and narrower than trip configuration: the incident export is the
    // shop's own account of a departure, stamped with its generator's name.
    for (const role of [
      "manager",
      "instructor",
      "divemaster",
      "captain",
      "crew",
      "diver",
    ] as const) {
      expect(can([role], "exportIncidentRecord")).toBe(false);
    }
    expect(can(["manager"], "exportShopData")).toBe(true);
  });

  it("admits an owner who also holds an operating role", () => {
    expect(can(["captain", "owner"], "exportIncidentRecord")).toBe(true);
  });

  it("rejects empty and undefined roles", () => {
    expect(can([], "exportIncidentRecord")).toBe(false);
    expect(can(undefined, "exportIncidentRecord")).toBe(false);
  });
});

describe("exportDisputeSheet (owner or manager)", () => {
  it("admits the accountable roles and nobody who runs the water", () => {
    expect(can(["owner"], "exportDisputeSheet")).toBe(true);
    expect(can(["manager"], "exportDisputeSheet")).toBe(true);
    for (const role of ["instructor", "divemaster", "captain", "crew", "diver"] as const) {
      expect(can([role], "exportDisputeSheet")).toBe(false);
    }
  });

  it("admits a manager who also holds an operating role, and refuses empty roles", () => {
    expect(can(["captain", "manager"], "exportDisputeSheet")).toBe(true);
    expect(can([], "exportDisputeSheet")).toBe(false);
    expect(can(undefined, "exportDisputeSheet")).toBe(false);
  });
});

describe("erasePersonalData (owner only)", () => {
  it("admits only the owner: erasure is one-way, removal is the manager's tool", () => {
    expect(can(["owner"], "erasePersonalData")).toBe(true);
    for (const role of ALL_ROLES.filter((r) => r !== "owner")) {
      expect(can([role], "erasePersonalData")).toBe(false);
    }
    // Narrower than removal, which a manager may do.
    expect(can(["manager"], "deleteDiver")).toBe(true);
  });

  it("admits an owner who also holds an operating role", () => {
    expect(can(["captain", "owner"], "erasePersonalData")).toBe(true);
  });

  it("rejects empty and undefined roles", () => {
    expect(can([], "erasePersonalData")).toBe(false);
    expect(can(undefined, "erasePersonalData")).toBe(false);
  });
});

describe("overrideCertBlock (owner/manager/instructor)", () => {
  it("admits the roles that set a trip's card gate, and nobody else", () => {
    for (const role of ["owner", "manager", "instructor"] as const) {
      expect(can([role], "overrideCertBlock")).toBe(true);
    }
    // Narrower than the gear override: sizing a diver is not a card call.
    for (const role of ["divemaster", "captain", "crew", "diver"] as const) {
      expect(can([role], "overrideCertBlock")).toBe(false);
    }
    expect(can([], "overrideCertBlock")).toBe(false);
    expect(can(undefined, "overrideCertBlock")).toBe(false);
  });
});

describe("overrideGearRequest (H-20260724-initial-gear-policy-sizing — owner/manager/instructor/divemaster)", () => {
  it("admits the in-water judgment roles, divemaster included", () => {
    expect(can(["owner"], "overrideGearRequest")).toBe(true);
    expect(can(["manager"], "overrideGearRequest")).toBe(true);
    expect(can(["instructor"], "overrideGearRequest")).toBe(true);
    // Wider than can(…, "configureTrips") on purpose: a divemaster sizes divers.
    expect(can(["divemaster"], "overrideGearRequest")).toBe(true);
    expect(can(["divemaster"], "configureTrips")).toBe(false);
  });

  it("rejects deck crew and divers", () => {
    for (const role of ["captain", "crew", "diver"] as const) {
      expect(can([role], "overrideGearRequest")).toBe(false);
    }
  });

  it("rejects empty and undefined roles", () => {
    expect(can([], "overrideGearRequest")).toBe(false);
    expect(can(undefined, "overrideGearRequest")).toBe(false);
  });
});

/**
 * **The recap form names the pulse's readers, so the gate and the sentence are
 * one fact held in two places**.
 *
 * `recap.pulseAudience` is shown to a diver deciding whether to type the thing
 * they did not want to say in public: "Just for the owner and managers at
 * {shop}."
 * That is a promise, and the only thing that makes it true is which roles
 * `can(…, "readPrivateRecapPulse")` admits. Nothing else connects them — widen the
 * gate and the sentence goes quietly false, which is the exact failure the
 * predicate was split off the reports gate to prevent (security review, the
 * RFH-05 layer). This is the check that turns red instead.
 */
describe("readPrivateRecapPulse and the promise on the recap form", () => {
  /**
   * The word each bundle uses for a role, so "does the sentence name this
   * role" is a question the test can ask. A locale that widened the gate would
   * have to add its word here to go green, which is the point: the rewrite of
   * the promise and the widening of the gate land in the same change.
   */
  const ROLE_WORDS: Record<DiverLocale, Record<Role, string>> = {
    "en-US": {
      owner: "owner",
      manager: "manager",
      instructor: "instructor",
      // Distinct from `instructor`, deliberately: this map is read with
      // `includes`, so a word that is a substring of another role's word would
      // make the rung look admitted wherever the longer one is named.
      assistant_instructor: "assistant instructor",
      divemaster: "divemaster",
      captain: "captain",
      crew: "crew",
      diver: "diver",
    },
    "es-ES": {
      owner: "propietario",
      manager: "gerente",
      instructor: "instructor",
      assistant_instructor: "asistente de instructor",
      divemaster: "divemaster",
      captain: "capitán",
      crew: "tripulación",
      diver: "buceador",
    },
  };

  for (const locale of DIVER_LOCALES) {
    it(`names every role the gate admits and no others (${locale})`, () => {
      const sentence = messagesFor(locale).recap.pulseAudience.toLowerCase();
      for (const role of ALL_ROLES) {
        // Paired with the role so a failure says which one drifted.
        expect([role, sentence.includes(ROLE_WORDS[locale][role])]).toEqual([
          role,
          can([role], "readPrivateRecapPulse"),
        ]);
      }
    });
  }
});

describe("backfillIntegrations", () => {
  it("is the owner's alone, because it posts history into the shop's books", () => {
    expect(can(["owner"], "backfillIntegrations")).toBe(true);
    expect(can(["manager"], "backfillIntegrations")).toBe(false);
    expect(can(["captain", "crew", "divemaster", "instructor"], "backfillIntegrations")).toBe(
      false,
    );
    expect(can(undefined, "backfillIntegrations")).toBe(false);
  });
});

describe("manageBilling", () => {
  it("is the owner's alone — not a manager's, not the crew's", () => {
    expect(can(["owner"], "manageBilling")).toBe(true);
    expect(can(["manager"], "manageBilling")).toBe(false);
    expect(can(["captain", "crew", "divemaster", "instructor"], "manageBilling")).toBe(false);
    expect(can(undefined, "manageBilling")).toBe(false);
  });
});

describe("addDiver (every staff role)", () => {
  it("admits each staff role on its own, a captain included", () => {
    for (const role of ALL_ROLES.filter((role) => isStaff([role]))) {
      expect(can([role], "addDiver")).toBe(true);
    }
  });

  it("refuses a diver, an empty role list and none at all", () => {
    expect(can(["diver"], "addDiver")).toBe(false);
    expect(can([], "addDiver")).toBe(false);
    expect(can(undefined, "addDiver")).toBe(false);
  });
});

/**
 * The away note has two readers past the person
 * themself — the staffing week (`can(…, "readCrewAwayNote")`) and the shop export,
 * which hands every note over under `can(…, "exportShopData")`. Whoever may export
 * must be someone who may read the note, for every role set.
 */
describe("the crew away note's two readers", () => {
  it("never lets the export hand a note to someone the staffing week would not show it", () => {
    const sets: Role[][] = [[]];
    for (const role of ALL_ROLES) {
      for (const set of [...sets]) sets.push([...set, role]);
    }
    for (const roles of sets) {
      if (can(roles, "exportShopData")) expect(can(roles, "readCrewAwayNote")).toBe(true);
    }
  });
});

describe("staffDestinationGates (the registers, #2659)", () => {
  it("opens boats, trip tags and the checklist to owner and manager only", () => {
    for (const role of ["owner", "manager"] as const) {
      expect(staffDestinationGates([role])).toMatchObject({
        boats: true,
        tripTags: true,
        safetyChecklist: true,
      });
    }
    for (const role of ["instructor", "divemaster", "captain", "crew"] as const) {
      expect(staffDestinationGates([role])).toMatchObject({
        boats: false,
        tripTags: false,
        safetyChecklist: false,
      });
    }
  });

  it("hides the fleet from a shop that does not dive from a boat, and nothing else", () => {
    expect(staffDestinationGates(["owner"], { hasBoatDiving: false })).toMatchObject({
      boats: false,
      tripTags: true,
      safetyChecklist: true,
    });
  });
});
