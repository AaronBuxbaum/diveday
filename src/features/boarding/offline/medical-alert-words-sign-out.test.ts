// @vitest-environment jsdom
import "fake-indexeddb/auto";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { forgetThisDevice } from "@/components/forget-device";
import { anOfflineManifestEnvelope } from "@/test/offline-manifest";
import { saveMissingMedicalAlertWords } from "./medical-alert-words";
import {
  beginOfflineTenantVerificationRound,
  loadOfflineManifest,
  persistEnvelope,
} from "./storage";

const READER = { personId: "p-owner", name: "Dana Reyes", savedAt: "2026-08-01T11:00:00.000Z" };

beforeEach(() => vi.stubGlobal("fetch", vi.fn()));

afterEach(async () => {
  vi.unstubAllGlobals();
  await new Promise((resolve) => {
    indexedDB.deleteDatabase("diveday-offline-manifests").onsuccess = resolve;
  });
});

it("leaves no words on the phone when sign-out wipes it while a save is waiting", async () => {
  const copy = anOfflineManifestEnvelope();
  copy.snapshot.manifests.splice(1);
  const manifest = copy.snapshot.manifests[0];
  const diver = manifest?.divers[0];
  if (!manifest || !diver) throw new Error("the fixture carries a diver");
  diver.medicalAlert = { release: "release-1" };
  await persistEnvelope(copy);
  const answer = () =>
    Response.json({
      words: { [diver.bookingId]: { text: "Bee-sting allergy.", release: "release-1" } },
      savedBy: READER,
    });
  vi.mocked(fetch)
    .mockImplementationOnce(async () => {
      await forgetThisDevice();
      return answer();
    })
    .mockImplementation(async () => answer());

  const backgroundSaveRound = await beginOfflineTenantVerificationRound();
  await saveMissingMedicalAlertWords(copy, backgroundSaveRound).catch(() => {});
  await saveMissingMedicalAlertWords(copy, backgroundSaveRound).catch(() => {});

  const after = await loadOfflineManifest(manifest.trip.id);
  expect(after?.snapshot.manifests[0]?.divers[0]?.medicalAlert?.text).toBeUndefined();
  expect(after?.medicalAlertsSavedBy).toBeUndefined();
});
