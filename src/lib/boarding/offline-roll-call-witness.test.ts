import { randomUUID } from "node:crypto";
import { describe, expect, it, vi } from "vitest";
import { authSecret } from "@/lib/accounts/auth-secret";
import { deriveLabelKey, signPayload } from "@/lib/platform/signed-token";
import {
  offlineRollCallWitnessEnabled,
  signRollCallWitness,
  verifyRollCallWitness,
} from "./offline-roll-call-witness";

function signer() {
  if (!authSecret) throw new Error("the test environment signs with a secret");
  const scope = {
    shopId: randomUUID(),
    tripId: randomUUID(),
    snapshotId: randomUUID(),
    subjectKind: "seat" as const,
    subjectId: randomUUID(),
    checkpoint: "departure",
    meetingDay: 0,
  };
  const key = deriveLabelKey(authSecret, "diveday-offline-roll-call-witness-v1");
  const signed = (witness: unknown) => {
    const body = Buffer.from(JSON.stringify(witness)).toString("base64url");
    return `${body}.${signPayload(key, JSON.stringify([...Object.values(scope), body]))}`;
  };
  return { scope, signed };
}

describe("offline roll-call witness", () => {
  it("enables witness validation for a production database without a flag", () => {
    vi.stubEnv("DIVEDAY_OFFLINE_ROLL_CALL_WITNESS", "");
    vi.stubEnv("NODE_ENV", "production");
    vi.stubEnv("DATABASE_URL", "postgres://real-configured");
    try {
      expect(offlineRollCallWitnessEnabled()).toBe(true);
    } finally {
      vi.unstubAllEnvs();
    }
  });
  it("lets the database-free E2E harness opt in without disabling production", () => {
    vi.stubEnv("DIVEDAY_OFFLINE_ROLL_CALL_WITNESS", "1");
    vi.stubEnv("NODE_ENV", "production");
    vi.stubEnv("DIVEDAY_E2E", "1");
    vi.stubEnv("DATABASE_URL", "");
    try {
      expect(offlineRollCallWitnessEnabled()).toBe(true);
      vi.stubEnv("DATABASE_URL", "postgres://real-configured");
      expect(offlineRollCallWitnessEnabled()).toBe(true);
    } finally {
      vi.unstubAllEnvs();
    }
  });
  it("enables witnesses in ordinary development without a flag", () => {
    vi.stubEnv("NODE_ENV", "development");
    vi.stubEnv("DATABASE_URL", "");
    vi.stubEnv("DIVEDAY_E2E", "");
    vi.stubEnv("DIVEDAY_OFFLINE_ROLL_CALL_WITNESS", "");
    try {
      expect(offlineRollCallWitnessEnabled()).toBe(true);
    } finally {
      vi.unstubAllEnvs();
    }
  });
  it("authenticates the snapshot, subject, meeting, assignment and causal frontier", () => {
    const claim = {
      shopId: randomUUID(),
      tripId: randomUUID(),
      snapshotId: randomUUID(),
      subjectKind: "seat" as const,
      subjectId: randomUUID(),
      checkpoint: "after_dive_1",
      meetingDay: 0,
      meetingGeneration: 3,
      assignmentGeneration: 2,
      frontier: [`server:${randomUUID()}`, `client:${randomUUID()}`],
    };
    const token = signRollCallWitness(claim);
    expect(verifyRollCallWitness(token, claim)).toStrictEqual({
      snapshotId: claim.snapshotId,
      meetingDay: 0,
      meetingGeneration: 3,
      assignmentGeneration: 2,
      frontier: [...claim.frontier].sort(),
    });
    expect(verifyRollCallWitness(token, { ...claim, subjectId: randomUUID() })).toBeNull();
    expect(verifyRollCallWitness(token, { ...claim, tripId: randomUUID() })).toBeNull();
    expect(verifyRollCallWitness(token, { ...claim, snapshotId: randomUUID() })).toBeNull();
    expect(verifyRollCallWitness(token, { ...claim, checkpoint: "departure" })).toBeNull();
    expect(verifyRollCallWitness(token, { ...claim, meetingDay: 1 })).toBeNull();
    expect(verifyRollCallWitness(token, { ...claim, snapshotId: undefined })).toBeNull();
    expect(verifyRollCallWitness(token, { ...claim, meetingDay: undefined })).toBeNull();
    expect(verifyRollCallWitness(`${token}x`, claim)).toBeNull();
    expect(verifyRollCallWitness(`${token}.x`, claim)).toBeNull();
  });

  it("authenticates the represented person for later online review", () => {
    const claim = {
      shopId: randomUUID(),
      tripId: randomUUID(),
      snapshotId: randomUUID(),
      subjectKind: "seat" as const,
      subjectId: randomUUID(),
      checkpoint: "departure",
      meetingDay: 0,
      meetingGeneration: 0,
      assignmentGeneration: 0,
      frontier: [],
      originalPersonId: randomUUID(),
    };
    const token = signRollCallWitness(claim);
    expect(verifyRollCallWitness(token, claim)).toMatchObject({
      originalPersonId: claim.originalPersonId,
    });
    expect(verifyRollCallWitness(token, { ...claim, subjectId: randomUUID() })).toBeNull();
  });

  it.each([
    ["text that is no id", "Dana"],
    ["a number", 5],
  ])("refuses a signed witness whose represented person is %s", (_what, person) => {
    const { scope, signed } = signer();
    expect(verifyRollCallWitness(signed([0, 0, [], randomUUID()]), scope)).not.toBeNull();
    expect(verifyRollCallWitness(signed([0, 0, [], person]), scope)).toBeNull();
  });

  it("refuses unknown meeting days, malformed tokens and invalid generations", () => {
    const scope = {
      shopId: randomUUID(),
      tripId: randomUUID(),
      snapshotId: randomUUID(),
      subjectKind: "seat" as const,
      subjectId: randomUUID(),
      checkpoint: "departure",
      meetingDay: 0,
    };
    expect(verifyRollCallWitness("junk", scope)).toBeNull();
    expect(() =>
      signRollCallWitness({
        ...scope,
        meetingDay: -1,
        meetingGeneration: 1,
        assignmentGeneration: 1,
        frontier: [],
      }),
    ).toThrow();
    expect(() =>
      signRollCallWitness({
        ...scope,
        meetingGeneration: -1,
        assignmentGeneration: 1,
        frontier: [],
      }),
    ).toThrow();
  });

  it.each(["shopId", "tripId", "snapshotId", "subjectId"] as const)(
    "signs nothing about a %s that is no id",
    (field) => {
      const said = {
        ...signer().scope,
        meetingGeneration: 0,
        assignmentGeneration: 0,
        frontier: [],
      };
      expect(verifyRollCallWitness(signRollCallWitness(said), said)).not.toBeNull();
      expect(() => signRollCallWitness({ ...said, [field]: "Dana" })).toThrow(
        "Invalid roll-call witness",
      );
    },
  );

  const evidence = (digit: string) => `client:${digit.repeat(8)}-0000-4000-8000-000000000000`;

  it.each([
    ["words rather than a list", "hello"],
    ["too few parts", [0, 0]],
    ["too many parts", [0, 0, [], randomUUID(), 1]],
    ["a meeting generation that is no number", ["0", 0, []]],
    ["a negative assignment generation", [0, -1, []]],
    ["a frontier that is no list", [0, 0, "client"]],
    ["a frontier naming something that is no evidence", [0, 0, ["Dana"]]],
    ["a frontier holding a number", [0, 0, [5]]],
    ["a frontier out of order", [0, 0, [evidence("2"), evidence("1")]]],
    ["a frontier naming one statement twice", [0, 0, [evidence("1"), evidence("1")]]],
  ])("refuses a correctly signed witness holding %s", (_what, witness) => {
    const { scope, signed } = signer();
    expect(verifyRollCallWitness(signed([0, 0, [evidence("1"), evidence("2")]]), scope)).toEqual({
      snapshotId: scope.snapshotId,
      meetingDay: 0,
      meetingGeneration: 0,
      assignmentGeneration: 0,
      frontier: [evidence("1"), evidence("2")],
    });
    expect(verifyRollCallWitness(signed(witness), scope)).toBeNull();
  });

  it("signs nothing about a dive past the fifth, a person who is no id, or a broken generation", () => {
    const said = {
      ...signer().scope,
      meetingGeneration: 0,
      assignmentGeneration: 0,
      frontier: [],
      originalPersonId: randomUUID(),
    };
    expect(() => signRollCallWitness({ ...said, checkpoint: "after_dive_5" })).not.toThrow();
    for (const wrong of [
      { checkpoint: "after_dive_6" },
      { checkpoint: "after_dive_0" },
      { checkpoint: "xdeparture" },
      { checkpoint: "departurex" },
      { originalPersonId: "Dana" },
      { originalPersonId: "" },
      { assignmentGeneration: -1 },
      { assignmentGeneration: 0.5 },
      { meetingDay: Number.NaN },
      { frontier: ["Dana"] },
      { subjectId: `x${randomUUID()}` },
      { subjectId: `${randomUUID()}x` },
    ])
      expect(() => signRollCallWitness({ ...said, ...wrong })).toThrow("Invalid roll-call witness");
  });

  it("holds a witness to its shop and to the kind of person it names", () => {
    const { scope } = signer();
    const observed = { meetingGeneration: 0, assignmentGeneration: 0, frontier: [] };
    const token = signRollCallWitness({ ...scope, ...observed });
    expect(verifyRollCallWitness(token, scope)).not.toBeNull();
    expect(verifyRollCallWitness(token, { ...scope, shopId: randomUUID() })).toBeNull();
    expect(verifyRollCallWitness(token, { ...scope, subjectKind: "crew" })).toBeNull();
    const crew = { ...scope, subjectKind: "crew" as const };
    expect(
      verifyRollCallWitness(signRollCallWitness({ ...crew, ...observed }), crew),
    ).not.toBeNull();
  });

  it("reads the same ids in capitals as the same people", () => {
    const { scope } = signer();
    const person = randomUUID();
    const capitals = {
      ...scope,
      shopId: scope.shopId.toUpperCase(),
      tripId: scope.tripId.toUpperCase(),
      snapshotId: scope.snapshotId.toUpperCase(),
      subjectId: scope.subjectId.toUpperCase(),
    };
    const token = signRollCallWitness({
      ...capitals,
      meetingGeneration: 0,
      assignmentGeneration: 0,
      frontier: [evidence("2").toUpperCase().replace("CLIENT", "client"), evidence("1")],
      originalPersonId: person.toUpperCase(),
    });
    expect(verifyRollCallWitness(token, scope)).toMatchObject({
      originalPersonId: person,
      frontier: [evidence("1"), evidence("2")],
    });
  });

  it("carries at most 200 observed statements", () => {
    const { scope, signed } = signer();
    const many = (count: number) =>
      Array.from(
        { length: count },
        (_, index) => `client:${String(index).padStart(8, "0")}-0000-4000-8000-000000000000`,
      );
    expect(verifyRollCallWitness(signed([0, 0, many(200)]), scope)?.frontier).toHaveLength(200);
    expect(verifyRollCallWitness(signed([0, 0, many(201)]), scope)).toBeNull();
    expect(() =>
      signRollCallWitness({
        ...scope,
        meetingGeneration: 0,
        assignmentGeneration: 0,
        frontier: many(201),
      }),
    ).toThrow("Invalid roll-call witness");
  });

  it("refuses to sign without the server's secret", async () => {
    const { scope } = signer();
    vi.resetModules();
    vi.doMock("@/lib/accounts/auth-secret", () => ({ authSecret: undefined }));
    try {
      const unsigned = await import("./offline-roll-call-witness");
      expect(() =>
        unsigned.signRollCallWitness({
          ...scope,
          meetingGeneration: 0,
          assignmentGeneration: 0,
          frontier: [],
        }),
      ).toThrow("AUTH_SECRET is required to sign offline roll-call witnesses");
    } finally {
      vi.doUnmock("@/lib/accounts/auth-secret");
      vi.resetModules();
    }
  });
});
