import { describe, expect, it } from "vitest";
import { commitParty } from "./commit-party";

const party = [
  { fullName: "Lead", email: "lead@example.com", minorDeclared: false, unnamedGuest: false },
  { fullName: "Kid", email: "", minorDeclared: true, declaredAge: 11, unnamedGuest: false },
];

describe("commitParty", () => {
  it("books every seat as the public actor with the partner on each", () => {
    const { requests } = commitParty({
      shopId: "shop",
      tripId: "trip",
      party,
      partyTypes: ["diver", "snorkeler"],
      phone: "+1 555",
      referralSource: "hotel",
      holdUntil: null,
    });
    expect(requests).toEqual([
      {
        shopId: "shop",
        tripId: "trip",
        actor: "public",
        ...party[0],
        participantType: "diver",
        email: "lead@example.com",
        phone: "+1 555",
        referralSource: "hotel",
      },
      {
        shopId: "shop",
        tripId: "trip",
        actor: "public",
        ...party[1],
        participantType: "snorkeler",
        email: undefined,
        phone: undefined,
        referralSource: "hotel",
      },
    ]);
  });

  it("never lends the lead's email to a member who left theirs blank", () => {
    const { requests } = commitParty({
      shopId: "s",
      tripId: "t",
      party,
      partyTypes: [],
      phone: "",
      referralSource: null,
      holdUntil: null,
    });
    expect(requests[1]).toMatchObject({ email: undefined });
    expect(requests[0]).toMatchObject({ phone: undefined });
    expect(requests.map((request) => request.participantType)).toEqual(["diver", "diver"]);
  });

  it("carries a group hold's deadline and nothing otherwise", () => {
    const holdUntil = new Date("2030-01-01T00:00:00Z");
    const input = {
      shopId: "s",
      tripId: "t",
      party,
      partyTypes: [],
      phone: "",
      referralSource: null,
    };
    expect(commitParty({ ...input, holdUntil }).options).toEqual({ holdUntil });
    expect(commitParty({ ...input, holdUntil: null }).options).toEqual({});
  });
});
