import { describe, expect, it } from "vitest";
import { recordWaiverTemplate } from "@/db/waivers/waivers-templates";
import { DEFAULT_WAIVER_BODY } from "@/lib/waivers/waivers";
import { fileScopedShopContext } from "@/test/db";
import { firstRunFrom, liveReleaseIsSample, readFirstRun } from "./first-run";

const ctx = fileScopedShopContext();

/** The facts, or a failure: every test below leaves at least one step open. */
async function factsOf(
  db: Parameters<typeof readFirstRun>[0],
  shop: Parameters<typeof firstRunFrom>[1] & { id: string },
  stripeAccount: Parameters<typeof firstRunFrom>[2],
) {
  const facts = firstRunFrom(await readFirstRun(db, shop.id), shop, stripeAccount);
  if (!facts) throw new Error("expected an open step");
  return facts;
}

const BARE = {
  contactEmail: null,
  contactPhone: null,
  tagline: null,
  description: null,
  logoUrl: null,
  unitsConfirmedAt: null,
  emergencyReference: { lines: [], vessel: "", shoreContact: "", plan: "" },
};

describe("the first-run facts of a shop", () => {
  it("counts the release as done only once it is the shop's own words", async () => {
    const { db, shop } = ctx;
    await recordWaiverTemplate(db, { shopId: shop.id, body: DEFAULT_WAIVER_BODY, material: true });
    const sample = await factsOf(db, { id: shop.id, ...BARE }, null);
    expect(sample.steps.releaseDone).toBe(false);

    await recordWaiverTemplate(db, {
      shopId: shop.id,
      body: "Our own release, in our own words.",
      material: true,
    });
    const own = await factsOf(db, { id: shop.id, ...BARE }, null);
    expect(own.steps.releaseDone).toBe(true);
    expect(own.doneCount - sample.doneCount).toBe(1);
  });

  it("reads the shop row's steps and leaves the guided rows out of the count", async () => {
    const { db, shop } = ctx;
    await recordWaiverTemplate(db, { shopId: shop.id, body: DEFAULT_WAIVER_BODY, material: true });
    const facts = await factsOf(
      db,
      {
        ...BARE,
        id: shop.id,
        contactEmail: "desk@example.com",
        tagline: "Reef days",
        unitsConfirmedAt: shop.createdAt,
      },
      null,
    );
    expect(facts.steps).toMatchObject({
      contactDone: true,
      profileDone: true,
      unitsDone: true,
      releaseDone: false,
      emergencyDone: false,
      stripeDone: false,
    });
    // The seeded shop has public departures, divers and a crew on file.
    expect(facts.steps).toMatchObject({ tripDone: true, diversDone: true, teamDone: true });
    const siteStep = facts.steps.diveSiteCount > 0 ? 1 : 0;
    expect(facts.doneCount).toBe(6 + siteStep);
  });

  it("counts the emergency card done once it carries a number to dial", async () => {
    const { db, shop } = ctx;
    const facts = await factsOf(
      db,
      {
        ...BARE,
        id: shop.id,
        emergencyReference: {
          ...BARE.emergencyReference,
          lines: [{ label: "Chamber", phone: "+1 305 555 0177" }],
        },
      },
      null,
    );
    expect(facts.steps.emergencyDone).toBe(true);
  });
});

/** desk-ops-01: the group goes when every step is done, not when a trip exists. */
describe("firstRunFrom", () => {
  const ALL_SET = {
    id: "shop",
    contactEmail: "desk@example.com",
    contactPhone: null,
    tagline: "Reef days",
    description: null,
    logoUrl: null,
    unitsConfirmedAt: new Date("2026-09-01T00:00:00Z"),
    emergencyReference: {
      lines: [{ label: "Chamber", phone: "+1 305 555 0177" }],
      vessel: "",
      shoreContact: "",
      plan: "",
    },
  };
  const reads = (setup: Partial<Parameters<typeof firstRunFrom>[0]["setup"]> = {}) => ({
    diveSiteCount: 1,
    releaseDone: true,
    setup: {
      publicTrip: true,
      privateTrip: null,
      hasDivers: true,
      teamInvited: true,
      switchingFrom: null,
      ...setup,
    },
  });
  const connected = { chargesEnabled: true, disconnectedAt: null } as Parameters<
    typeof firstRunFrom
  >[2];

  it("stays while the only departure is the private one sign-up made", () => {
    const privateTrip = { id: "trip", title: "Sea Turtle" };
    const facts = firstRunFrom(reads({ publicTrip: false, privateTrip }), ALL_SET, connected);
    expect(facts?.steps.tripDone).toBe(false);
    expect(facts?.steps.privateTrip).toEqual(privateTrip);
    expect(facts?.doneCount).toBe(9);
  });

  it("stays for a shop with departures that has not invited its team", () => {
    expect(firstRunFrom(reads({ teamInvited: false }), ALL_SET, connected)?.doneCount).toBe(9);
  });

  it("is gone once every step is done", () => {
    expect(firstRunFrom(reads(), ALL_SET, connected)).toBeNull();
  });
});

/** The release step outlives first run on Today. */
describe("liveReleaseIsSample", () => {
  it("is true while divers sign the sample, and false once the shop's own words are live", async () => {
    const { db, shop } = ctx;
    await recordWaiverTemplate(db, { shopId: shop.id, body: DEFAULT_WAIVER_BODY, material: true });
    expect(await liveReleaseIsSample(db, shop.id)).toBe(true);
    await recordWaiverTemplate(db, { shopId: shop.id, body: "Our own words.", material: true });
    expect(await liveReleaseIsSample(db, shop.id)).toBe(false);
  });
});
