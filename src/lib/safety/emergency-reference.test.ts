import { describe, expect, it } from "vitest";
import { aTripManifest } from "@/test/manifest";
import {
  EMPTY_EMERGENCY_REFERENCE,
  emergencyReferenceForDeparture,
  hasEmergencyReference,
  MAX_EMERGENCY_LINES,
  normalizeCallSign,
  normalizeEmergencyReference,
  normalizeMmsi,
  normalizeWorkingChannel,
} from "./emergency-reference";

describe("normalizing what a shop typed", () => {
  const base = { lines: [], vessel: "", shoreContact: "", plan: "" };

  it("drops a line with no number", () => {
    // A label with nothing to dial is a note, and the manifest is not the place
    // for notes.
    const result = normalizeEmergencyReference({
      ...base,
      lines: [
        { label: "Chamber", phone: "" },
        { label: "DAN", phone: "+1 919 684 9111" },
      ],
    });
    expect(result.lines).toEqual([{ label: "DAN", phone: "+1 919 684 9111" }]);
  });

  it("keeps a number with no label — it is still dialable", () => {
    const result = normalizeEmergencyReference({ ...base, lines: [{ label: "", phone: "911" }] });
    expect(result.lines).toEqual([{ label: "", phone: "911" }]);
  });

  it("trims everything and bounds the list", () => {
    const many = Array.from({ length: MAX_EMERGENCY_LINES + 3 }, (_, i) => ({
      label: `  Line ${i}  `,
      phone: `  55500${i}  `,
    }));
    const result = normalizeEmergencyReference({ ...base, lines: many, vessel: "  Mantis I  " });
    expect(result.lines).toHaveLength(MAX_EMERGENCY_LINES);
    expect(result.lines[0]).toEqual({ label: "Line 0", phone: "555000" });
    expect(result.vessel).toBe("Mantis I");
  });
});

describe("whether the shop has recorded anything", () => {
  it("is false for an untouched shop", () => {
    // Which is what makes the manifest ask, rather than render an empty panel a
    // crew cannot tell apart from a shop with no numbers.
    expect(hasEmergencyReference(EMPTY_EMERGENCY_REFERENCE)).toBe(false);
  });

  it("is true on any one field", () => {
    for (const filled of [
      { lines: [{ label: "Chamber", phone: "911" }] },
      { vessel: "Mantis I" },
      { shoreContact: "Dana, +1 305 555 0100" },
      { plan: "Call the chamber first." },
    ]) {
      expect(hasEmergencyReference({ ...EMPTY_EMERGENCY_REFERENCE, ...filled })).toBe(true);
    }
  });
});

/**
 * **It has to be in the snapshot, or none of it matters.**
 *
 * The whole argument for this feature is that the numbers are on the device
 * when the signal is not. A chamber number that renders on the live manifest
 * and drops out of the offline copy is the laminated-card-in-the-shop failure
 * with extra steps, so this asserts the contract at the boundary the snapshot
 * actually crosses.
 */
describe("the offline snapshot's shop identity", () => {
  it("carries the emergency reference through serialization", async () => {
    const { serializeManifests } = await import("@/lib/boarding/offline-manifest-serialize");
    const reference = {
      lines: [{ label: "Chamber (Key Largo)", phone: "+1 305 555 0111" }],
      vessel: "Mantis I",
      shoreContact: "Dana, +1 305 555 0100",
      plan: "Call the chamber, then the coastguard.",
    };

    const payload = serializeManifests({
      manifests: [aTripManifest()],
      shop: {
        slug: "blue-mantis",
        name: "Blue Mantis",
        timezone: "America/New_York",
        emergencyReference: reference,
      },
      resolveBlockerText: (blocker) => blocker.code,
    });

    expect(payload.shop.emergencyReference).toEqual(reference);
    // And it survives the JSON round trip the encrypted store puts it through —
    // a `Date` or a `Map` in here would arrive on the boat as an empty object.
    expect(JSON.parse(JSON.stringify(payload)).shop.emergencyReference).toEqual(reference);
  });
});

describe("the departure's own boat (fourth review, item 11)", () => {
  const shop = {
    lines: [{ label: "DAN", phone: "+1 919 684 9111" }],
    vessel: "Mantis II - VHF 16, MMSI 338055501",
    shoreContact: "Front desk",
    plan: "Radio first.",
  };
  const mantisOne = { name: "Mantis I", callSign: "WDM2201", mmsi: "338055502" };

  it("prints the boat the departure sails on, never the shop-wide hull", () => {
    // The shop line names Mantis II; a departure on Mantis I read that MMSI
    // off the card made for the coastguard's first question.
    const reference = emergencyReferenceForDeparture(shop, mantisOne);
    expect(reference.boat).toEqual(mantisOne);
    expect(reference.vessel).toBe("");
    expect(reference.lines).toEqual(shop.lines);
    expect(reference.plan).toBe("Radio first.");
  });

  it("keeps the shop line when the boat's row holds no call sign and no MMSI", () => {
    // Review B1: on upgrade day every boat has neither, and the shop line is
    // where the MMSI was typed. Dropping it lost the one figure the card was
    // read for until someone found the two new fields.
    const bare = { name: "Mantis I", callSign: null, mmsi: null };
    const reference = emergencyReferenceForDeparture(shop, bare);
    expect(reference.boat).toEqual(bare);
    expect(reference.vessel).toBe(shop.vessel);
  });

  it("drops the shop line once the boat holds either radio fact", () => {
    expect(
      emergencyReferenceForDeparture(shop, { name: "Mantis I", callSign: "WDM2201", mmsi: null })
        .vessel,
    ).toBe("");
    expect(
      emergencyReferenceForDeparture(shop, { name: "Mantis I", callSign: null, mmsi: "338055502" })
        .vessel,
    ).toBe("");
  });

  it("carries the boat's working channel to the card (issue #2672)", () => {
    const withChannel = { ...mantisOne, workingChannel: "68" };
    expect(emergencyReferenceForDeparture(shop, withChannel).boat).toEqual(withChannel);
  });

  it("keeps the shop line under a boat that holds only a working channel", () => {
    // A channel is not the boat's identity: the MMSI the shop typed in its
    // own line is still the only one there is.
    const channelOnly = { name: "Mantis I", callSign: null, mmsi: null, workingChannel: "68" };
    expect(emergencyReferenceForDeparture(shop, channelOnly).vessel).toBe(shop.vessel);
  });

  it("keeps the shop line for a departure on no boat", () => {
    const reference = emergencyReferenceForDeparture(shop, null);
    expect(reference.boat).toBeNull();
    expect(reference.vessel).toBe(shop.vessel);
  });

  it("never counts a boat alone as something recorded", () => {
    // The boat is the departure's, not the shop's reference: a hull name and
    // call sign are not an emergency number, so the absence is still stated.
    const boatOnly = { name: "Mantis I", callSign: "WDM2201", mmsi: null };
    expect(
      hasEmergencyReference(emergencyReferenceForDeparture(EMPTY_EMERGENCY_REFERENCE, boatOnly)),
    ).toBe(false);
    expect(
      hasEmergencyReference(emergencyReferenceForDeparture(EMPTY_EMERGENCY_REFERENCE, null)),
    ).toBe(false);
  });
});

describe("a boat's radio identity as typed", () => {
  it("reads an MMSI with the spaces a licence prints", () => {
    expect(normalizeMmsi(" 338 055 502 ")).toEqual({ ok: true, value: "338055502" });
    expect(normalizeMmsi("338-055-502")).toEqual({ ok: true, value: "338055502" });
    expect(normalizeMmsi("")).toEqual({ ok: true, value: null });
  });

  it("refuses an MMSI that is not nine digits", () => {
    expect(normalizeMmsi("33805550")).toEqual({ ok: false, reason: "invalid" });
    expect(normalizeMmsi("3380555021")).toEqual({ ok: false, reason: "invalid" });
    expect(normalizeMmsi("33805550O")).toEqual({ ok: false, reason: "invalid" });
  });

  it("upper-cases a call sign and refuses one that cannot be read over the radio", () => {
    expect(normalizeCallSign("  wdm2201 ")).toEqual({ ok: true, value: "WDM2201" });
    expect(normalizeCallSign("   ")).toEqual({ ok: true, value: null });
    expect(normalizeCallSign("WDM/2201")).toEqual({ ok: false, reason: "invalid" });
    expect(normalizeCallSign("A".repeat(13))).toEqual({ ok: false, reason: "invalid" });
  });

  it("reads a working channel as VHF channels (issue #2672)", () => {
    expect(normalizeWorkingChannel("  68 ")).toEqual({ ok: true, value: "68" });
    expect(normalizeWorkingChannel("72  OR   69")).toEqual({ ok: true, value: "72 or 69" });
    expect(normalizeWorkingChannel("68 / 72")).toEqual({ ok: true, value: "68/72" });
    expect(normalizeWorkingChannel("22a")).toEqual({ ok: true, value: "22A" });
    expect(normalizeWorkingChannel("1")).toEqual({ ok: true, value: "1" });
    expect(normalizeWorkingChannel("88")).toEqual({ ok: true, value: "88" });
    expect(normalizeWorkingChannel("   ")).toEqual({ ok: true, value: null });
  });

  it("refuses a phone number, free text or a channel past 88 (dock review S4)", () => {
    expect(normalizeWorkingChannel("+1 305 555 0177")).toEqual({ ok: false, reason: "invalid" });
    expect(normalizeWorkingChannel("3055550177")).toEqual({ ok: false, reason: "invalid" });
    expect(normalizeWorkingChannel("we work 68")).toEqual({ ok: false, reason: "invalid" });
    expect(normalizeWorkingChannel("0")).toEqual({ ok: false, reason: "invalid" });
    expect(normalizeWorkingChannel("89")).toEqual({ ok: false, reason: "invalid" });
    expect(normalizeWorkingChannel("68/99")).toEqual({ ok: false, reason: "invalid" });
  });

  it("refuses 16 and 70, which are for distress and calling, never a working channel", () => {
    expect(normalizeWorkingChannel("16")).toEqual({ ok: false, reason: "distress" });
    expect(normalizeWorkingChannel("70")).toEqual({ ok: false, reason: "distress" });
    expect(normalizeWorkingChannel("16/68")).toEqual({ ok: false, reason: "distress" });
    expect(normalizeWorkingChannel("68 or 70")).toEqual({ ok: false, reason: "distress" });
  });
});
