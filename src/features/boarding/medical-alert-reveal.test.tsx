// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { staffTranslator } from "@/i18n/staff-messages";
import type { OfflineManifestEnvelope } from "@/lib/boarding/offline-manifests";
import {
  anOfflineDiver,
  anOfflineManifest,
  anOfflineManifestEnvelope,
} from "@/test/offline-manifest";
import { serverMarkup, wake } from "@/test/server-markup";

// The device's saved copies, as the reveal's no-signal fallback reads them.
vi.mock("@/features/boarding/offline", () => ({
  loadOfflineManifest: vi.fn(async () => null),
}));
const { loadOfflineManifest } = await import("@/features/boarding/offline");
const { forgetRevealedMedicalAlerts, MedicalAlertReveal } = await import(
  "@/features/boarding/medical-alert-reveal"
);

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  forgetRevealedMedicalAlerts();
  vi.mocked(loadOfflineManifest).mockReset();
  vi.mocked(loadOfflineManifest).mockResolvedValue(null);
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
const ALERT = "Bee-sting allergy.\nEpiPen in the blue dry bag.";
const UNREADABLE = "The owner, a manager or crew a manager put on this departure can read it.";
const SEAT = { tripId: "trip-1", bookingId: "booking-1" };

function savedCopyWith(text: string | undefined): OfflineManifestEnvelope {
  return anOfflineManifestEnvelope({
    snapshot: {
      manifests: [
        anOfflineManifest({
          divers: [anOfflineDiver({ bookingId: "booking-1", medicalAlert: text ? { text } : {} })],
        }),
      ],
    },
    ...(text
      ? { medicalAlertsSavedBy: { personId: "p", name: "Yusra Idrissi", savedAt: "" } }
      : {}),
  });
}

/** The words are read on purpose, never at rest. */
describe("MedicalAlertReveal", () => {
  it("repeats an offline emergency refusal after its safety toast expires without calling the server", async () => {
    vi.useFakeTimers();
    const onLine = vi.spyOn(window.navigator, "onLine", "get").mockReturnValue(false);
    const show = vi.fn(async () => ({ ok: false as const, reason: "closed" as const }));
    try {
      render(<MedicalAlertReveal t={t} unreadable={UNREADABLE} emergency={show} />);
      fireEvent.click(screen.getByRole("button", { name: words.offer }));
      fireEvent.click(screen.getByRole("button", { name: words.confirm }));
      expect(screen.getByRole("alert")).toHaveTextContent(words.emergencyNoSignal);
      await act(async () => {
        vi.advanceTimersByTime(30_000);
      });
      await act(async () => {
        vi.advanceTimersByTime(1000);
      });
      expect(screen.queryByRole("alert")).toBeNull();
      fireEvent.click(screen.getByRole("button", { name: words.confirm }));
      expect(screen.getByRole("alert")).toHaveTextContent(words.emergencyNoSignal);
      expect(show).not.toHaveBeenCalled();
      expect(screen.queryByText(ALERT)).toBeNull();
    } finally {
      onLine.mockRestore();
    }
  });

  it("shows another identical refusal after the first safety toast expires", async () => {
    vi.useFakeTimers();
    const show = vi.fn(async () => ({ ok: false as const }));
    render(<MedicalAlertReveal t={t} show={show} unreadable={UNREADABLE} />);
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: words.show }));
    });
    expect(screen.getByRole("alert")).toHaveTextContent(words.failed);
    await act(async () => {
      vi.advanceTimersByTime(30_000);
    });
    await act(async () => {
      vi.advanceTimersByTime(1000);
    });
    expect(screen.queryByRole("alert")).toBeNull();
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: words.show }));
    });
    expect(show).toHaveBeenCalledTimes(2);
    expect(screen.getByRole("alert")).toHaveTextContent(words.failed);
    expect(screen.queryByText(ALERT)).toBeNull();
  });

  it("shows nothing of the alert until the tap, then the diver's words and that nobody reviewed them", async () => {
    const show = vi.fn(async () => ({ ok: true as const, text: ALERT }));
    render(<MedicalAlertReveal t={t} show={show} unreadable={UNREADABLE} />);
    expect(screen.queryByText(/EpiPen/)).toBeNull();
    expect(screen.queryByText(words.notReviewed)).toBeNull();
    expect(show).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole("button", { name: words.show }));

    await waitFor(() => expect(screen.getByText(/EpiPen in the blue dry bag/)).toBeInTheDocument());
    expect(screen.getByText(words.notReviewed)).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: words.show })).toBeNull();
    expect(show).toHaveBeenCalledTimes(1);
  });

  it("says so when the server refuses", async () => {
    const show = vi.fn(async () => ({ ok: false as const }));
    render(<MedicalAlertReveal t={t} show={show} unreadable={UNREADABLE} />);
    fireEvent.click(screen.getByRole("button", { name: words.show }));
    await waitFor(() => expect(screen.getByRole("alert")).toHaveTextContent(words.failed));
    expect(screen.queryByText(/EpiPen/)).toBeNull();
  });

  it("never throws when the call fails at sea, and says to save the trip before leaving the dock", async () => {
    const show = vi.fn(async (): Promise<{ ok: true; text: string }> => {
      throw new TypeError("Failed to fetch");
    });
    render(<MedicalAlertReveal t={t} show={show} unreadable={UNREADABLE} savedSeat={SEAT} />);
    fireEvent.click(screen.getByRole("button", { name: words.show }));
    await waitFor(() => expect(screen.getByRole("alert")).toHaveTextContent(words.noSignal));
    expect(loadOfflineManifest).toHaveBeenCalledWith("trip-1");
    // The button stays, for when signal comes back. Found, not got: the alert
    // can paint while the transition still reads "Showing…" on a busy runner.
    expect(await screen.findByRole("button", { name: words.show })).toBeInTheDocument();
  });

  it("shows the words from a copy saved with them on this phone when the call fails", async () => {
    vi.mocked(loadOfflineManifest).mockResolvedValue(savedCopyWith(ALERT));
    const show = vi.fn(async (): Promise<{ ok: true; text: string }> => {
      throw new TypeError("Failed to fetch");
    });
    render(<MedicalAlertReveal t={t} show={show} unreadable={UNREADABLE} savedSeat={SEAT} />);
    fireEvent.click(screen.getByRole("button", { name: words.show }));
    await waitFor(() => expect(screen.getByText(/EpiPen in the blue dry bag/)).toBeInTheDocument());
    expect(screen.getByText(words.fromSavedCopy)).toBeInTheDocument();
    expect(screen.getByText(words.notReviewed)).toBeInTheDocument();
  });

  it("goes straight to the saved copy with the radio off, without calling out", async () => {
    vi.mocked(loadOfflineManifest).mockResolvedValue(savedCopyWith(undefined));
    const onLine = vi.spyOn(window.navigator, "onLine", "get").mockReturnValue(false);
    try {
      const show = vi.fn(async () => ({ ok: true as const, text: ALERT }));
      render(<MedicalAlertReveal t={t} show={show} unreadable={UNREADABLE} savedSeat={SEAT} />);
      fireEvent.click(screen.getByRole("button", { name: words.show }));
      // A copy saved without the words is no help: the no-signal line.
      await waitFor(() => expect(screen.getByRole("alert")).toHaveTextContent(words.noSignal));
      expect(show).not.toHaveBeenCalled();
    } finally {
      onLine.mockRestore();
    }
  });

  it("keeps the words through closing and reopening the sheet: no second call, no second read", async () => {
    const show = vi.fn(async () => ({ ok: true as const, text: ALERT }));
    const first = render(
      <MedicalAlertReveal t={t} show={show} unreadable={UNREADABLE} keepAs="trip-1:b-1" />,
    );
    fireEvent.click(screen.getByRole("button", { name: words.show }));
    await waitFor(() => expect(screen.getByText(/EpiPen/)).toBeInTheDocument());
    first.unmount();

    render(<MedicalAlertReveal t={t} show={show} unreadable={UNREADABLE} keepAs="trip-1:b-1" />);
    expect(screen.getByText(/EpiPen/)).toBeInTheDocument();
    expect(show).toHaveBeenCalledTimes(1);
    // Signing out forgets them.
    cleanup();
    forgetRevealedMedicalAlerts();
    render(<MedicalAlertReveal t={t} show={show} unreadable={UNREADABLE} keepAs="trip-1:b-1" />);
    expect(screen.queryByText(/EpiPen/)).toBeNull();
  });

  it("keeps no words for a sheet that names no diver", async () => {
    const show = vi.fn(async () => ({ ok: true as const, text: ALERT }));
    const sheet = <MedicalAlertReveal t={t} show={show} unreadable={UNREADABLE} />;
    const first = render(sheet);
    fireEvent.click(screen.getByRole("button", { name: words.show }));
    await waitFor(() => expect(screen.getByText(/EpiPen/)).toBeInTheDocument());
    first.unmount();
    render(sheet);
    expect(screen.queryByText(/EpiPen/)).toBeNull();
    expect(screen.getByRole("button", { name: words.show })).toBeVisible();
  });

  it("offers no tap to a reader who may not read it, and names who can", () => {
    render(<MedicalAlertReveal t={t} unreadable={UNREADABLE} />);
    expect(screen.queryByRole("button")).toBeNull();
    expect(screen.getByText(UNREADABLE)).toBeInTheDocument();
  });
});

it("waits for the page's code before it offers the words, or the emergency read", async () => {
  const show = async () => ({ ok: true as const, text: ALERT });
  const ui = (
    <>
      <MedicalAlertReveal t={t} show={show} unreadable={UNREADABLE} />
      <MedicalAlertReveal t={t} emergency={show} unreadable={UNREADABLE} />
    </>
  );
  const page = serverMarkup(ui);
  const buttons = within(page).getAllByRole("button");
  expect(buttons).toHaveLength(2);
  for (const button of buttons) expect(button).toBeDisabled();
  await wake(page, ui);
  for (const button of buttons) expect(button).toBeEnabled();
});
