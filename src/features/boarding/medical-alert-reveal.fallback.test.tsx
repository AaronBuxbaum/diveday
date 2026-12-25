// @vitest-environment jsdom

import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { staffTranslator } from "@/i18n/staff-messages";
import type { OfflineManifestEnvelope } from "@/lib/boarding/offline-manifests";
import { rollCallCheckpoints } from "@/lib/boarding/roll-call";
import { mapNonEmpty, type NonEmptyList } from "@/lib/platform/non-empty-list";
import {
  anOfflineDiver,
  anOfflineManifest,
  anOfflineManifestEnvelope,
} from "@/test/offline-manifest";

vi.mock("@/features/boarding/offline", () => ({
  loadOfflineManifest: vi.fn(async () => null),
}));
const { loadOfflineManifest } = await import("@/features/boarding/offline");
const { forgetRevealedMedicalAlerts, MedicalAlertReveal } = await import(
  "@/features/boarding/medical-alert-reveal"
);

const load = vi.mocked(loadOfflineManifest);

afterEach(() => {
  cleanup();
  forgetRevealedMedicalAlerts();
  load.mockReset();
  load.mockResolvedValue(null);
  vi.restoreAllMocks();
});

const t = staffTranslator("en-US");
const words = {
  show: t("manifest.medicalAlertShow"),
  showing: t("manifest.medicalAlertShowing"),
  failed: t("manifest.medicalAlertShowFailed"),
  notReviewed: t("manifest.medicalAlertNotReviewed"),
  noSignal: t("manifest.medicalAlertNoSignal"),
  fromSavedCopy: t("manifest.medicalAlertFromSavedCopy", { name: "Yusra Idrissi" }),
  offer: t("manifest.medicalAlertEmergencyOffer"),
  confirmBody: t("manifest.medicalAlertEmergencyConfirmBody"),
  confirm: t("manifest.medicalAlertEmergencyConfirm"),
  cancel: t("manifest.medicalAlertEmergencyCancel"),
  emergencyNoSignal: t("manifest.medicalAlertEmergencyNoSignal"),
  notYet: t("manifest.medicalAlertEmergencyNotYet"),
  closed: t("manifest.medicalAlertEmergencyClosed"),
};
const UNREADABLE = "A manager can read it.";
const SEAT = { tripId: "trip-1", bookingId: "booking-1" };

type SavedDiver = { bookingId: string; medicalAlert?: { text?: string } };

function savedCopy(manifests: NonEmptyList<SavedDiver[]>, savedBy = true): OfflineManifestEnvelope {
  const checkpoints = rollCallCheckpoints(manifests.length - 1);
  return anOfflineManifestEnvelope({
    snapshot: {
      manifests: mapNonEmpty(manifests, (divers, index) =>
        anOfflineManifest({
          checkpoint: checkpoints[index],
          divers: divers.map((diver) => anOfflineDiver(diver)),
        }),
      ),
    },
    ...(savedBy
      ? { medicalAlertsSavedBy: { personId: "p", name: "Yusra Idrissi", savedAt: "" } }
      : {}),
  });
}

function offline() {
  vi.spyOn(window.navigator, "onLine", "get").mockReturnValue(false);
}

function revealOffline(props: Partial<Parameters<typeof MedicalAlertReveal>[0]> = {}) {
  const show = vi.fn(async () => ({ ok: true as const, text: "server words" }));
  render(
    <MedicalAlertReveal t={t} show={show} unreadable={UNREADABLE} savedSeat={SEAT} {...props} />,
  );
  fireEvent.click(screen.getByRole("button", { name: words.show }));
  return show;
}

describe("MedicalAlertReveal's saved-copy fallback", () => {
  it("shows no words from a copy nobody saved them on", async () => {
    offline();
    load.mockResolvedValue(
      savedCopy([[{ bookingId: "booking-1", medicalAlert: { text: "Asthma" } }]], false),
    );
    revealOffline();
    await waitFor(() => expect(screen.getByRole("alert")).toHaveTextContent(words.noSignal));
    expect(screen.queryByText("Asthma")).toBeNull();
  });

  it("never shows another seat's words", async () => {
    offline();
    load.mockResolvedValue(
      savedCopy([[{ bookingId: "booking-2", medicalAlert: { text: "Not this diver" } }]]),
    );
    revealOffline();
    await waitFor(() => expect(screen.getByRole("alert")).toHaveTextContent(words.noSignal));
    expect(screen.queryByText("Not this diver")).toBeNull();
  });

  it("reads past a checkpoint with no words for the seat to one that has them", async () => {
    offline();
    const saved = savedCopy([
      [{ bookingId: "booking-1", medicalAlert: {} }],
      [{ bookingId: "booking-1", medicalAlert: { text: "Asthma, inhaler in the dry bag" } }],
    ]);
    expect(mapNonEmpty(saved.snapshot.manifests, ({ checkpoint }) => checkpoint)).toEqual([
      "departure",
      "after_dive_1",
    ]);
    load.mockResolvedValue(saved);
    revealOffline();
    await waitFor(() =>
      expect(screen.getByText("Asthma, inhaler in the dry bag")).toBeInTheDocument(),
    );
    expect(screen.getByText(words.fromSavedCopy)).toBeInTheDocument();
  });

  it("says the call failed, not no signal, for a seat with no saved copy to look in", async () => {
    offline();
    render(<MedicalAlertReveal t={t} show={vi.fn()} unreadable={UNREADABLE} />);
    fireEvent.click(screen.getByRole("button", { name: words.show }));
    await waitFor(() => expect(screen.getByRole("alert")).toHaveTextContent(words.failed));
    expect(load).not.toHaveBeenCalled();
  });
});

describe("MedicalAlertReveal's tap", () => {
  it("names no saver on words the server sent", async () => {
    const show = vi.fn(async () => ({ ok: true as const, text: "Asthma" }));
    render(<MedicalAlertReveal t={t} show={show} unreadable={UNREADABLE} />);
    fireEvent.click(screen.getByRole("button", { name: words.show }));
    await waitFor(() => expect(screen.getByText("Asthma")).toBeInTheDocument());
    expect(screen.queryByText(/From the copy/)).toBeNull();
  });

  it("says it is showing while the server answers, and takes no second tap", async () => {
    let answer: (value: { ok: true; text: string }) => void = () => {};
    const show = vi.fn(
      () =>
        new Promise<{ ok: true; text: string }>((resolve) => {
          answer = resolve;
        }),
    );
    render(<MedicalAlertReveal t={t} show={show} unreadable={UNREADABLE} />);
    const button = screen.getByRole("button", { name: words.show });
    expect(button.className).toContain("disabled:cursor-wait");
    fireEvent.click(button);
    expect(await screen.findByRole("button", { name: words.showing })).toBeDisabled();
    answer({ ok: true, text: "Asthma" });
    await waitFor(() => expect(screen.getByText("Asthma")).toBeInTheDocument());
  });
});

describe("MedicalAlertReveal's emergency read", () => {
  function emergency(
    show: () => Promise<{ ok: true; text: string } | { ok: false; reason: "not_yet" | "closed" }>,
  ) {
    render(<MedicalAlertReveal t={t} unreadable={UNREADABLE} emergency={show} />);
    fireEvent.click(screen.getByRole("button", { name: words.offer }));
  }

  it("raises nothing before a confirm", () => {
    emergency(vi.fn());
    expect(screen.getByText(words.confirmBody)).toBeInTheDocument();
    expect(screen.queryByRole("alert")).toBeNull();
    expect(screen.getByRole("button", { name: words.confirm }).className).toContain(
      "disabled:cursor-wait",
    );
  });

  it("raises the same refusal again on a second confirm with no signal", async () => {
    offline();
    emergency(vi.fn());
    const confirm = () => fireEvent.click(screen.getByRole("button", { name: words.confirm }));
    confirm();
    const first = screen.getByRole("alert");
    confirm();
    expect(screen.getByRole("alert")).toHaveTextContent(words.emergencyNoSignal);
    expect(first.isConnected).toBe(false);
  });

  it("keeps the server's own refusal once the wait would have run out, and drops a late answer", async () => {
    vi.useFakeTimers();
    try {
      const answers: ((answer: { ok: false; reason: "closed" }) => void)[] = [];
      emergency(() => new Promise((resolve) => answers.push(resolve)));
      const confirm = () => fireEvent.click(screen.getByRole("button", { name: words.confirm }));
      confirm();
      await act(async () => answers[0]({ ok: false, reason: "closed" }));
      expect(screen.getByRole("alert")).toHaveTextContent(words.closed);
      await act(async () => vi.advanceTimersByTimeAsync(15_000));
      expect(screen.queryByText(words.emergencyNoSignal)).toBeNull();

      confirm();
      await act(async () => vi.advanceTimersByTimeAsync(14_999));
      expect(screen.queryByRole("alert")).toBeNull();
      await act(async () => vi.advanceTimersByTimeAsync(1));
      expect(screen.getByRole("alert")).toHaveTextContent(words.emergencyNoSignal);
      await act(async () => answers[1]({ ok: false, reason: "closed" }));
      expect(screen.getByRole("alert")).toHaveTextContent(words.emergencyNoSignal);
    } finally {
      vi.useRealTimers();
    }
  });

  it("shows the words once the server allows the read, sending the action nothing extra", async () => {
    const show = vi.fn(async () => ({ ok: true as const, text: "Asthma" }));
    emergency(show);
    fireEvent.click(screen.getByRole("button", { name: words.confirm }));
    expect(await screen.findByText("Asthma")).toBeVisible();
    expect(show).toHaveBeenCalledExactlyOnceWith();
    expect(screen.queryByRole("button")).toBeNull();
  });

  it("takes a refusal down when the staffer confirms again", async () => {
    const show = vi
      .fn()
      .mockResolvedValueOnce({ ok: false, reason: "closed" })
      .mockReturnValueOnce(new Promise(() => {}));
    emergency(show);
    fireEvent.click(screen.getByRole("button", { name: words.confirm }));
    await waitFor(() => expect(screen.getByRole("alert")).toHaveTextContent(words.closed));
    fireEvent.click(screen.getByRole("button", { name: words.confirm }));
    await waitFor(() => expect(screen.queryByRole("alert")).toBeNull());
  });

  it("takes a refusal down on cancel", async () => {
    emergency(vi.fn(async () => ({ ok: false as const, reason: "not_yet" as const })));
    fireEvent.click(screen.getByRole("button", { name: words.confirm }));
    await waitFor(() => expect(screen.getByRole("alert")).toHaveTextContent(words.notYet));
    fireEvent.click(screen.getByRole("button", { name: words.cancel }));
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("offers a fresh confirm after backing out of one still waiting", async () => {
    emergency(vi.fn(() => new Promise<never>(() => {})));
    fireEvent.click(screen.getByRole("button", { name: words.confirm }));
    expect(await screen.findByRole("button", { name: words.showing })).toBeDisabled();
    fireEvent.click(screen.getByRole("button", { name: words.cancel }));
    fireEvent.click(screen.getByRole("button", { name: words.offer }));
    expect(screen.getByRole("button", { name: words.confirm })).toBeEnabled();
  });
});
