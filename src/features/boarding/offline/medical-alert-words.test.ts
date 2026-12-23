// @vitest-environment jsdom
import "fake-indexeddb/auto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { forgetThisDevice } from "@/components/forget-device";
import type { OfflineManifestEnvelope } from "@/lib/boarding/offline-manifests";
import { callArgs } from "@/test/mock-calls";
import { anOfflineManifestEnvelope } from "@/test/offline-manifest";
import { saveMissingMedicalAlertWords } from "./medical-alert-words";
import {
  beginOfflineTenantVerificationRound,
  loadOfflineManifest,
  persistEnvelope,
} from "./storage";

const ALERT = "Bee-sting allergy. EpiPen in the blue dry bag.";
const READER = { personId: "p-owner", name: "Dana Reyes", savedAt: "2026-08-01T11:00:00.000Z" };

const WORDS = { text: ALERT, release: "release-1" };

type Alert = NonNullable<
  OfflineManifestEnvelope["snapshot"]["manifests"][number]["divers"][number]["medicalAlert"]
>;

async function copyWith(medicalAlert: Alert | undefined) {
  const copy = anOfflineManifestEnvelope();
  copy.snapshot.manifests.splice(1);
  const [diver] = copy.snapshot.manifests[0]?.divers ?? [];
  if (!diver) throw new Error("the fixture carries a diver");
  diver.medicalAlert = medicalAlert;
  if (medicalAlert?.text) copy.medicalAlertsSavedBy = READER;
  await persistEnvelope(copy);
  return { copy, tripId: copy.snapshot.manifests[0]?.trip.id ?? "", bookingId: diver.bookingId };
}

const alertOn = async (tripId: string) =>
  (await loadOfflineManifest(tripId))?.snapshot.manifests[0]?.divers[0]?.medicalAlert;

const saveWords = async (copy: OfflineManifestEnvelope) =>
  saveMissingMedicalAlertWords(copy, await beginOfflineTenantVerificationRound());

const answer = (bookingId: string, text = ALERT, release = "release-1") =>
  Response.json({ words: { [bookingId]: { text, release } }, savedBy: READER });

beforeEach(() => vi.stubGlobal("fetch", vi.fn()));

afterEach(async () => {
  vi.unstubAllGlobals();
  await new Promise((resolve) => {
    indexedDB.deleteDatabase("diveday-offline-manifests").onsuccess = resolve;
  });
});

describe("saveMissingMedicalAlertWords", () => {
  it("asks for the seat this copy cannot read out and writes its words", async () => {
    const { copy, tripId, bookingId } = await copyWith({ release: "release-1" });
    vi.mocked(fetch).mockResolvedValue(answer(bookingId));
    await saveWords(copy);
    const [url, init] = callArgs(vi.mocked(fetch));
    expect(url).toBe(`/api/offline-manifests/${tripId}/medical-alerts`);
    expect(JSON.parse(String(init?.body))).toEqual({ bookingIds: [bookingId] });
    expect((await alertOn(tripId))?.text).toBe(ALERT);
    expect((await loadOfflineManifest(tripId))?.medicalAlertsSavedBy).toEqual(READER);
  });

  it("asks nothing when no seat has an alert or the copy has every word", async () => {
    await saveWords((await copyWith(undefined)).copy);
    const held = await copyWith({ release: "release-1", text: ALERT, textRelease: "release-1" });
    await saveWords(held.copy);
    expect(fetch).not.toHaveBeenCalled();
  });

  it("replaces the words when the diver signs again, and keeps the old ones until then", async () => {
    const signedAgain = { release: "release-2", text: ALERT, textRelease: "release-1" };
    const { copy, tripId, bookingId } = await copyWith(signedAgain);
    vi.mocked(fetch).mockResolvedValueOnce(new Response(null, { status: 500 }));
    await saveWords(copy);
    expect((await alertOn(tripId))?.text).toBe(ALERT);
    vi.mocked(fetch).mockResolvedValueOnce(answer(bookingId, "EpiPen in the galley.", "release-2"));
    await saveWords(copy);
    expect((await alertOn(tripId))?.text).toBe("EpiPen in the galley.");
  });

  it("writes nothing for a refused reader or an answer it cannot read", async () => {
    const { copy, tripId, bookingId } = await copyWith({ release: "release-1" });
    for (const refused of [
      Response.json({ error: "forbidden" }, { status: 403 }),
      Response.json({ words: { [bookingId]: WORDS }, savedBy: READER }, { status: 403 }),
      Response.json({ words: {}, savedBy: null }),
      Response.json({ savedBy: READER }),
      Response.json({ words: { [bookingId]: null }, savedBy: READER }),
      Response.json({ words: { [bookingId]: { ...WORDS, text: 5 } }, savedBy: READER }),
      Response.json({ words: { [bookingId]: { text: ALERT } }, savedBy: READER }),
      Response.json({ words: { [bookingId]: WORDS }, savedBy: { ...READER, personId: 7 } }),
      Response.json({ words: { [bookingId]: WORDS }, savedBy: { ...READER, name: null } }),
      Response.json(null),
    ]) {
      vi.mocked(fetch).mockClear().mockResolvedValueOnce(refused);
      await saveWords(copy);
      expect(fetch).toHaveBeenCalledTimes(1);
      expect((await alertOn(tripId))?.text).toBeUndefined();
    }
  });

  it("does not try again on a phone with no signal", async () => {
    const { copy } = await copyWith({ release: "release-1" });
    vi.mocked(fetch).mockRejectedValue(new TypeError("no signal"));
    vi.spyOn(navigator, "onLine", "get").mockReturnValue(false);
    await saveWords(copy);
    vi.restoreAllMocks();
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it("tries once more when the request fails, then leaves it to the next save", async () => {
    const { copy, tripId } = await copyWith({ release: "release-1" });
    vi.mocked(fetch).mockRejectedValue(new TypeError("no signal"));
    await saveWords(copy);
    expect(fetch).toHaveBeenCalledTimes(2);
    expect((await alertOn(tripId))?.text).toBeUndefined();
  });

  it("ends the whole save, asking nothing more, once a sign-out starts a newer round", async () => {
    const { copy, tripId, bookingId } = await copyWith({ release: "release-1" });
    vi.mocked(fetch).mockImplementation(async () => {
      await forgetThisDevice();
      return answer(bookingId);
    });
    await expect(saveWords(copy)).rejects.toMatchObject({ code: "round_superseded" });
    expect(fetch).toHaveBeenCalledTimes(1);
    expect((await alertOn(tripId))?.text).toBeUndefined();
  });

  it("writes the words though the answer's saved time is not text", async () => {
    const { copy, tripId, bookingId } = await copyWith({ release: "release-1" });
    vi.mocked(fetch).mockResolvedValue(
      Response.json({ words: { [bookingId]: WORDS }, savedBy: { ...READER, savedAt: 5 } }),
    );
    await saveWords(copy);
    expect((await loadOfflineManifest(tripId))?.medicalAlertsSavedBy).toEqual({
      ...READER,
      savedAt: "",
    });
  });
});
