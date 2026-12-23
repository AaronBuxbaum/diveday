import { describe, expect, it } from "vitest";
import { aManifestDiver } from "@/test/manifest";
import { anOfflineManifestEnvelope } from "@/test/offline-manifest";
import type { OfflineManifestPayload } from "./offline-manifests";
import {
  bookingsNeedingMedicalAlertWords,
  medicalAlertWordsOf,
  offlineMedicalAlert,
  withMedicalAlertWords,
} from "./offline-medical-alerts";

const WORDS = { text: "EpiPen in the blue dry bag.", release: "release-1" };

type Alert = OfflineManifestPayload["manifests"][number]["divers"][number]["medicalAlert"];

function manifestsWith(medicalAlert: Alert) {
  const { manifests } = anOfflineManifestEnvelope().snapshot;
  const [diver] = manifests[0]?.divers ?? [];
  if (!diver) throw new Error("the fixture carries a diver");
  diver.medicalAlert = medicalAlert;
  return { manifests, bookingId: diver.bookingId };
}

const alertOf = (manifests: OfflineManifestPayload["manifests"]) =>
  manifests[0]?.divers[0]?.medicalAlert;

describe("a diver's alert words on a saved copy", () => {
  it("sit beside the release they were read from", () => {
    const { manifests, bookingId } = manifestsWith({ release: "release-1" });
    const saved = withMedicalAlertWords(manifests, { [bookingId]: WORDS });
    expect(alertOf(saved)).toEqual({
      release: "release-1",
      text: WORDS.text,
      textRelease: "release-1",
    });
    expect(medicalAlertWordsOf(saved)).toEqual({ [bookingId]: WORDS });
    expect(bookingsNeedingMedicalAlertWords(saved)).toEqual([]);
  });

  it("leave the flag and its release standing when they are taken off", () => {
    const { manifests } = manifestsWith({
      release: "release-1",
      text: WORDS.text,
      textRelease: "release-1",
    });
    expect(alertOf(withMedicalAlertWords(manifests, {}))).toEqual({ release: "release-1" });
  });

  it("are asked for again once the diver signs a newer release", () => {
    const { manifests, bookingId } = manifestsWith({
      release: "release-2",
      text: WORDS.text,
      textRelease: "release-1",
    });
    expect(bookingsNeedingMedicalAlertWords(manifests)).toEqual([bookingId]);
  });

  it("keep no release when the copy never named one", () => {
    const { manifests, bookingId } = manifestsWith({ text: WORDS.text });
    expect(medicalAlertWordsOf(manifests)).toEqual({ [bookingId]: { ...WORDS, release: "" } });
  });

  it("never flag a diver with no alert", () => {
    const { manifests, bookingId } = manifestsWith(undefined);
    expect(alertOf(withMedicalAlertWords(manifests, { [bookingId]: WORDS }))).toBeUndefined();
  });
});

describe("the alert's fact on a saved copy", () => {
  type Diver = Parameters<typeof offlineMedicalAlert>[0];
  const diver = (facts: Partial<Diver>) => aManifestDiver(facts);

  it("is the release alone, and nothing for a held seat or a diver without one", () => {
    const alerted = { medicalAlert: true, medicalAlertRelease: "release-1" };
    expect(offlineMedicalAlert(diver(alerted))).toEqual({ medicalAlert: { release: "release-1" } });
    expect(offlineMedicalAlert(diver({ ...alerted, identityWithheld: true }))).toEqual({});
    expect(offlineMedicalAlert(diver({ medicalAlert: false }))).toEqual({});
  });
});
