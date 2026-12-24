import type {
  OfflineManifestEnvelope,
  OfflineManifestPayload,
} from "@/lib/boarding/offline-manifests";
import { TEST_FROZEN_CLOCK } from "@/test/frozen-clock";
import { withSavedEvidence } from "@/test/saved-roll-call-evidence";
import {
  MANIFEST_TRIP_FACTS,
  SOLD_AS_DIVER,
} from "@/test/substrate-fixtures/lib/manifest-test-fixtures";

// `nowDate()` is `TEST_FROZEN_CLOCK` under vitest, so fixture times are relative to it.
export const FROZEN_MS = Date.parse(TEST_FROZEN_CLOCK);

/** The border utilities in a class list, per token: `buttonClass`'s base transitions `border-color`. */
export function borderUtilities(classes: string): string[] {
  return classes.split(/\s+/).filter((token) => /^(?:[\w.-]+:)*border(?:-|$)/.test(token));
}

export function payload(tripId: string, title: string, totalDivers = 2): OfflineManifestPayload {
  return {
    shop: {
      slug: "blue-mantis",
      name: "Blue Mantis Divers",
      timezone: "America/New_York",
      emergencyReference: { lines: [], vessel: "", shoreContact: "", plan: "" },
    },
    manifests: [
      {
        trip: {
          ...MANIFEST_TRIP_FACTS,
          id: tripId,
          title,
          startsAt: "2026-08-01T13:00:00.000Z",
          endsAt: "2026-08-01T16:30:00.000Z",
          plannedDives: 1,
        },
        checkpoint: "departure",
        crew: [],
        divers: [],
        summary: {
          totalDivers,
          ready: totalDivers,
          blocked: 0,
          boarded: 0,
          notBoarded: 0,
          notBackAboard: 0,
          awaiting: totalDivers,
          unaccountedFor: totalDivers,
          overCapacity: 0,
          overBoatCapacity: 0,
          notHere: 0,
        },
      },
    ],
  };
}

export function envelope(
  tripId: string,
  title: string,
  opts: {
    savedAt?: string;
    expiresAt?: string;
    events?: OfflineManifestEnvelope["events"];
    shopSlug?: string;
    shopName?: string;
  } = {},
): OfflineManifestEnvelope {
  const base = payload(tripId, title);
  return {
    snapshot: {
      ...base,
      shop:
        opts.shopSlug || opts.shopName
          ? {
              ...base.shop,
              slug: opts.shopSlug ?? base.shop.slug,
              name: opts.shopName ?? base.shop.name,
            }
          : base.shop,
      version: 5,
      snapshotId: `snap-${tripId}`,
      savedAt: opts.savedAt ?? new Date(FROZEN_MS).toISOString(),
      expiresAt: opts.expiresAt ?? new Date(FROZEN_MS + 1_000_000).toISOString(),
    },
    events: opts.events ?? [],
    checklistEvents: [],
    arrivalEvents: [],
  };
}

type DiverFixture = OfflineManifestPayload["manifests"][number]["divers"][number];

/** A payload with a real roster across "departure" and "after_dive_1". */
// length-ok: over the limit when the rule was set
export function richPayload(
  tripId: string,
  opts: {
    readiness?: "ready" | "blocked";
    /** Second diver, present at departure and carried not-boarded after dive 1. */
    withCarriedNotBoarded?: boolean;
    /**
     * Crew counted at both checkpoints, attested and per person: divers alone no longer close a checkpoint
     * (ADR 20260803-per-person-crew-roll-call).
     */
    crewCalled?: boolean;
    /** One named crew member has no result of their own at this checkpoint. */
    crewMemberUncounted?: boolean;
    /** A named crew member the crew recorded as *not back aboard* after the dive. */
    crewNotBackAboard?: boolean;
    /** The list-key collision. */
    crewNamesake?: boolean;
    /** The counter released this diver's seat before the copy was saved. */
    notHere?: boolean;
    /** Turned away, which also releases the seat (H-20261015-who-may-turn-someone). */
    turnedAway?: boolean;
    /** The diver said they were running late, at this instant. */
    runningLateAt?: string;
  } = {},
): OfflineManifestPayload {
  const crewRollCall = opts.crewCalled
    ? {
        state: "boarded" as const,
        occurredAt: "2026-08-01T12:55:00.000Z",
        recordedByName: "Dana Divemaster",
      }
    : undefined;
  const crew = opts.crewNamesake
    ? [
        {
          id: "crew-sal-1",
          fullName: "Sal Ortiz",
          roles: ["captain"],
          rollCall: crewRollCall,
        },
        {
          id: "crew-sal-2",
          fullName: "Sal Ortiz",
          roles: ["captain"],
          rollCall: undefined,
        },
      ]
    : [
        {
          id: "crew-dana",
          fullName: "Dana Divemaster",
          roles: ["divemaster"],
          rollCall: crewRollCall,
        },
        {
          id: "crew-sal",
          fullName: "Sal Ortiz",
          roles: ["captain"],
          rollCall: opts.crewNotBackAboard
            ? {
                state: "not_boarded" as const,
                occurredAt: "2026-08-01T14:55:00.000Z",
                recordedByName: "Dana Divemaster",
              }
            : opts.crewMemberUncounted
              ? undefined
              : crewRollCall,
        },
      ];
  const trip = {
    ...MANIFEST_TRIP_FACTS,
    id: tripId,
    title: "Two-Tank Reef",
    startsAt: "2026-08-01T13:00:00.000Z",
    endsAt: "2026-08-01T16:30:00.000Z",
    plannedDives: 1,
  };
  const priya: DiverFixture = {
    ...SOLD_AS_DIVER,
    bookingId: "diver-priya",
    fullName: "Priya Shah",
    email: null,
    emergencyContactName: "Anil Shah",
    emergencyContactPhone: "+1-305-555-0177",
    readiness: { status: opts.readiness ?? "ready", blockers: [] },
    rentalFit: { state: "not_recorded" },
    nitroxRequested: false,
    notHere: opts.notHere ?? false,
    ...(opts.turnedAway ? { turnedAway: true as const } : {}),
    ...(opts.runningLateAt ? { runningLateAt: opts.runningLateAt } : {}),
    rollCall: undefined,
  };
  const carried: DiverFixture = {
    ...SOLD_AS_DIVER,
    bookingId: "diver-marcus",
    fullName: "Marcus Reed",
    email: null,
    emergencyContactName: null,
    emergencyContactPhone: null,
    readiness: { status: "ready", blockers: [] },
    rentalFit: { state: "not_recorded" },
    nitroxRequested: false,
    rollCall: undefined,
  };
  const carriedAfterDive: DiverFixture = {
    ...carried,
    rollCall: {
      state: "not_boarded",
      occurredAt: "2026-08-01T13:05:00.000Z",
      recordedByName: "Dana Divemaster",
      implied: true,
    },
  };
  const divers = opts.withCarriedNotBoarded ? [priya, carried] : [priya];
  const diversAfterDive = opts.withCarriedNotBoarded ? [priya, carriedAfterDive] : [priya];
  return withSavedEvidence({
    shop: {
      slug: "blue-mantis",
      name: "Blue Mantis Divers",
      timezone: "America/New_York",
      emergencyReference: { lines: [], vessel: "", shoreContact: "", plan: "" },
    },
    manifests: [
      {
        trip,
        checkpoint: "departure",
        crew,
        divers,
        summary: {
          totalDivers: divers.length,
          ready: divers.filter((d) => d.readiness.status === "ready").length,
          blocked: divers.filter((d) => d.readiness.status === "blocked").length,
          boarded: 0,
          notBoarded: 0,
          notBackAboard: 0,
          awaiting: divers.length,
          unaccountedFor: divers.length,
          overCapacity: 0,
          overBoatCapacity: 0,
          notHere: 0,
        },
      },
      {
        trip,
        checkpoint: "after_dive_1",
        crew,
        divers: diversAfterDive,
        summary: {
          totalDivers: diversAfterDive.length,
          ready: diversAfterDive.filter((d) => d.readiness.status === "ready").length,
          blocked: diversAfterDive.filter((d) => d.readiness.status === "blocked").length,
          boarded: 0,
          notBoarded: opts.withCarriedNotBoarded ? 1 : 0,
          notBackAboard: 0,
          awaiting: opts.withCarriedNotBoarded
            ? diversAfterDive.length - 1
            : diversAfterDive.length,
          unaccountedFor: opts.withCarriedNotBoarded
            ? diversAfterDive.length - 1
            : diversAfterDive.length,
          overCapacity: 0,
          overBoatCapacity: 0,
          notHere: 0,
        },
      },
    ],
  });
}

export function richEnvelope(
  tripId: string,
  opts: Parameters<typeof richPayload>[1] = {},
  envOpts: {
    events?: OfflineManifestEnvelope["events"];
    arrivalEvents?: OfflineManifestEnvelope["arrivalEvents"];
    expiresAt?: string;
  } = {},
): OfflineManifestEnvelope {
  const base = richPayload(tripId, opts);
  return {
    snapshot: {
      ...base,
      version: 5,
      snapshotId: `snap-${tripId}`,
      savedAt: new Date(FROZEN_MS).toISOString(),
      expiresAt: envOpts.expiresAt ?? new Date(FROZEN_MS + 1_000_000).toISOString(),
    },
    events: envOpts.events ?? [],
    checklistEvents: [],
    arrivalEvents: envOpts.arrivalEvents ?? [],
  };
}

export function setOnline(online: boolean) {
  Object.defineProperty(navigator, "onLine", { configurable: true, value: online });
}

/** What `GET /api/offline-manifests/identity` answers: the tenant slug only. */
export function identityResponse(shopSlug: string) {
  return new Response(JSON.stringify({ shop: { slug: shopSlug } }), { status: 200 });
}
