import { describe, expect, it } from "vitest";
import {
  bookingsNeedingMedicalAlertWords,
  medicalAlertWordsOf,
  withMedicalAlertWords,
} from "@/lib/boarding/offline-medical-alerts";
import type { NonEmptyList } from "@/lib/platform/non-empty-list";
import { anOfflineDiver, anOfflineManifest } from "@/test/offline-manifest";
import {
  offlineManifestMayHoldMedicalAlertWords,
  offlineManifestPayloads,
  offlineManifestShopSlug,
  offlineManifestViewerPersonId,
} from "./offline-manifest-identity";
import {
  OFFLINE_FALLBACK_PARAM,
  offlineFallbackReason,
  offlineRollCallSubject,
  offlineTripHref,
} from "./offline-manifests";

const manifestOf = (
  divers: Parameters<typeof anOfflineDiver>[0][],
): NonEmptyList<ReturnType<typeof anOfflineManifest>> => [
  anOfflineManifest({ divers: divers.map(anOfflineDiver) }),
];

describe("the offline manifest's small pure edges", () => {
  it("names a fallback reason only from the param, and reads anything but 'slow' as failed", () => {
    const reason = (query: string) => offlineFallbackReason(new URLSearchParams(query));
    expect(reason("")).toBeNull();
    expect(reason(`${OFFLINE_FALLBACK_PARAM}=slow`)).toBe("slow");
    expect(reason(`${OFFLINE_FALLBACK_PARAM}=<script>`)).toBe("failed");
  });

  it("keeps the fallback reason on a saved trip's address, and adds none when there is none", () => {
    expect(offlineTripHref("t1", null)).toBe("/offline-manifest?trip=t1");
    expect(offlineTripHref("t1", "slow")).toContain("trip=t1&");
  });

  it("reads no shop from an empty name, which would wipe every saved roster", () => {
    expect(offlineManifestShopSlug({ shop: { slug: "s" } })).toBe("s");
    expect(offlineManifestShopSlug({ shop: { slug: "" } })).toBeNull();
    expect(offlineManifestShopSlug({ shop: { slug: ["s"] } })).toBeNull();
    expect(offlineManifestShopSlug({})).toBeNull();
    expect(offlineManifestViewerPersonId({ viewer: { personId: "p" } })).toBe("p");
    expect(offlineManifestViewerPersonId({ viewer: { personId: "" } })).toBeNull();
    expect(offlineManifestViewerPersonId({ viewer: { personId: ["p"] } })).toBeNull();
  });

  it("names one person for a queued mark, and nobody for an empty or doubled one", () => {
    expect(offlineRollCallSubject({ bookingId: "b", crewPersonId: "" })).toEqual({
      kind: "diver",
      bookingId: "b",
    });
    expect(offlineRollCallSubject({ bookingId: "", crewPersonId: "c" })).toEqual({
      kind: "crew",
      crewPersonId: "c",
    });
    expect(offlineRollCallSubject({ bookingId: "", crewPersonId: "" })).toBeNull();
    expect(offlineRollCallSubject({ bookingId: "b", crewPersonId: "c" })).toBeNull();
  });

  it("refuses medical alert words from a body that cannot be read", () => {
    const body = { mayHoldMedicalAlertWords: { t1: true, t2: false } };
    expect(offlineManifestMayHoldMedicalAlertWords(body, "t1")).toBe(true);
    expect(offlineManifestMayHoldMedicalAlertWords(body, "t2")).toBe(false);
    expect(offlineManifestMayHoldMedicalAlertWords(body, "t3")).toBe(false);
    expect(offlineManifestMayHoldMedicalAlertWords(body, undefined)).toBe(false);
    expect(offlineManifestMayHoldMedicalAlertWords(null, "t1")).toBe(false);
    expect(offlineManifestMayHoldMedicalAlertWords({}, "t1")).toBe(false);
    expect(offlineManifestMayHoldMedicalAlertWords({ mayHoldMedicalAlertWords: null }, "t1")).toBe(
      false,
    );
    expect(offlineManifestMayHoldMedicalAlertWords({ mayHoldMedicalAlertWords: "t1" }, "t1")).toBe(
      false,
    );
    // A key inherited from the prototype is not an answer about this trip.
    expect(
      offlineManifestMayHoldMedicalAlertWords({ mayHoldMedicalAlertWords: {} }, "toString"),
    ).toBe(false);
  });

  it("takes the board's payloads only when it is an array", () => {
    expect(offlineManifestPayloads(null)).toEqual([]);
    expect(offlineManifestPayloads({})).toEqual([]);
    expect(offlineManifestPayloads({ payloads: "nope" })).toEqual([]);
  });

  it("leaves out a payload that names no shop or no trip, and keeps the rest of the board", () => {
    const whole = { shop: { slug: "blue-mantle" }, manifests: [{ trip: { id: "trip-1" } }] };
    expect(
      offlineManifestPayloads({
        payloads: [
          { trip: 1 },
          null,
          { ...whole, shop: {} },
          { ...whole, manifests: [] },
          { ...whole, manifests: [{ trip: {} }] },
          whole,
        ],
      }),
    ).toEqual([whole]);
  });

  it("puts a diver's alert words back only by their own booking, and never from the prototype", () => {
    const divers = [
      { bookingId: "a", medicalAlert: {} },
      { bookingId: "b", medicalAlert: {} },
      { bookingId: "toString", medicalAlert: {} },
      { bookingId: "c", medicalAlert: undefined },
    ];
    const [out] = withMedicalAlertWords(manifestOf(divers), {
      a: { text: "asthma", release: "r1" },
      b: { text: "", release: "r1" },
    });
    expect(out?.divers.map((diver) => diver.medicalAlert)).toEqual([
      { text: "asthma", textRelease: "r1" },
      {},
      {},
      undefined,
    ]);
  });

  it("collects only the words a copy actually carries", () => {
    const manifests = manifestOf([
      { bookingId: "a", medicalAlert: { text: "asthma", textRelease: "r1" } },
      { bookingId: "b", medicalAlert: {} },
      { bookingId: "c" },
    ]);
    expect(medicalAlertWordsOf(manifests)).toEqual({ a: { text: "asthma", release: "r1" } });
  });

  it("asks again for missing words and for words from a release since replaced, once per seat", () => {
    const divers = [
      { bookingId: "held", medicalAlert: { release: "r1", text: "asthma", textRelease: "r1" } },
      { bookingId: "missing", medicalAlert: { release: "r1" } },
      { bookingId: "resigned", medicalAlert: { release: "r2", text: "asthma", textRelease: "r1" } },
      { bookingId: "none" },
    ];
    expect(
      bookingsNeedingMedicalAlertWords([...manifestOf(divers), ...manifestOf(divers)]),
    ).toEqual(["missing", "resigned"]);
  });
});
