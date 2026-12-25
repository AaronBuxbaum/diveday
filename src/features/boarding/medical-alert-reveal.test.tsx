// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { OfflineManifestEnvelope } from "@/lib/boarding/offline-manifests";
import {
  anOfflineDiver,
  anOfflineManifest,
  anOfflineManifestEnvelope,
} from "@/test/offline-manifest";

// The device's saved copies, as the reveal's no-signal fallback reads them.
vi.mock("@/features/boarding/offline", () => ({
  loadOfflineManifest: vi.fn(async () => null),
}));
const { loadOfflineManifest } = await import("@/features/boarding/offline");
const { forgetRevealedMedicalAlerts, MedicalAlertReveal } = await import(
  "@/features/boarding/medical-alert-reveal"
);
type Copy = import("@/features/boarding/medical-alert-reveal").MedicalAlertRevealCopy;

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  forgetRevealedMedicalAlerts();
  vi.mocked(loadOfflineManifest).mockReset();
  vi.mocked(loadOfflineManifest).mockResolvedValue(null);
});

const copy = {
  show: "Show the alert",
  showing: "Showing…",
  showHint: "Opening it is noted on their record.",
  failed: "The alert couldn’t be shown.",
  notReviewed: "Written by the diver. Nobody reviewed it, and it doesn’t change who can dive.",
  noSignal: "No signal, and no copy with the words on this phone.",
  fromSavedCopy: "From the copy {name} saved on this phone.",
} satisfies Copy;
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
      render(
        <MedicalAlertReveal
          unreadable={UNREADABLE}
          copy={copy}
          emergency={{
            show,
            copy: {
              offer: "Emergency read",
              confirmBody: "This read is recorded.",
              confirm: "Show now",
              cancel: "Cancel",
              noSignal: "No signal right now",
              notYet: "Not yet",
              closed: "Closed",
            },
          }}
        />,
      );
      fireEvent.click(screen.getByRole("button", { name: "Emergency read" }));
      fireEvent.click(screen.getByRole("button", { name: "Show now" }));
      expect(screen.getByRole("alert")).toHaveTextContent("No signal right now");
      await act(async () => {
        vi.advanceTimersByTime(30_000);
      });
      await act(async () => {
        vi.advanceTimersByTime(1000);
      });
      expect(screen.queryByRole("alert")).toBeNull();
      fireEvent.click(screen.getByRole("button", { name: "Show now" }));
      expect(screen.getByRole("alert")).toHaveTextContent("No signal right now");
      expect(show).not.toHaveBeenCalled();
      expect(screen.queryByText(ALERT)).toBeNull();
    } finally {
      onLine.mockRestore();
    }
  });

  it("shows another identical refusal after the first safety toast expires", async () => {
    vi.useFakeTimers();
    const show = vi.fn(async () => ({ ok: false as const }));
    render(<MedicalAlertReveal show={show} unreadable={UNREADABLE} copy={copy} />);
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: copy.show }));
    });
    expect(screen.getByRole("alert")).toHaveTextContent(copy.failed);
    await act(async () => {
      vi.advanceTimersByTime(30_000);
    });
    await act(async () => {
      vi.advanceTimersByTime(1000);
    });
    expect(screen.queryByRole("alert")).toBeNull();
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: copy.show }));
    });
    expect(show).toHaveBeenCalledTimes(2);
    expect(screen.getByRole("alert")).toHaveTextContent(copy.failed);
    expect(screen.queryByText(ALERT)).toBeNull();
  });

  it("shows nothing of the alert until the tap, then the diver's words and that nobody reviewed them", async () => {
    const show = vi.fn(async () => ({ ok: true as const, text: ALERT }));
    render(<MedicalAlertReveal show={show} unreadable={UNREADABLE} copy={copy} />);
    expect(screen.queryByText(/EpiPen/)).toBeNull();
    expect(screen.queryByText(copy.notReviewed)).toBeNull();
    expect(show).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole("button", { name: copy.show }));

    await waitFor(() => expect(screen.getByText(/EpiPen in the blue dry bag/)).toBeInTheDocument());
    expect(screen.getByText(copy.notReviewed)).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: copy.show })).toBeNull();
    expect(show).toHaveBeenCalledTimes(1);
  });

  it("says so when the server refuses", async () => {
    const show = vi.fn(async () => ({ ok: false as const }));
    render(<MedicalAlertReveal show={show} unreadable={UNREADABLE} copy={copy} />);
    fireEvent.click(screen.getByRole("button", { name: copy.show }));
    await waitFor(() => expect(screen.getByRole("alert")).toHaveTextContent(copy.failed));
    expect(screen.queryByText(/EpiPen/)).toBeNull();
  });

  it("never throws when the call fails at sea, and says to save the trip before leaving the dock", async () => {
    const show = vi.fn(async (): Promise<{ ok: true; text: string }> => {
      throw new TypeError("Failed to fetch");
    });
    render(<MedicalAlertReveal show={show} unreadable={UNREADABLE} copy={copy} savedCopy={SEAT} />);
    fireEvent.click(screen.getByRole("button", { name: copy.show }));
    await waitFor(() => expect(screen.getByRole("alert")).toHaveTextContent(copy.noSignal));
    expect(loadOfflineManifest).toHaveBeenCalledWith("trip-1");
    // The button stays, for when signal comes back. Found, not got: the alert
    // can paint while the transition still reads "Showing…" on a busy runner.
    expect(await screen.findByRole("button", { name: copy.show })).toBeInTheDocument();
  });

  it("shows the words from a copy saved with them on this phone when the call fails", async () => {
    vi.mocked(loadOfflineManifest).mockResolvedValue(savedCopyWith(ALERT));
    const show = vi.fn(async (): Promise<{ ok: true; text: string }> => {
      throw new TypeError("Failed to fetch");
    });
    render(<MedicalAlertReveal show={show} unreadable={UNREADABLE} copy={copy} savedCopy={SEAT} />);
    fireEvent.click(screen.getByRole("button", { name: copy.show }));
    await waitFor(() => expect(screen.getByText(/EpiPen in the blue dry bag/)).toBeInTheDocument());
    expect(
      screen.getByText("From the copy Yusra Idrissi saved on this phone."),
    ).toBeInTheDocument();
    expect(screen.getByText(copy.notReviewed)).toBeInTheDocument();
  });

  it("goes straight to the saved copy with the radio off, without calling out", async () => {
    vi.mocked(loadOfflineManifest).mockResolvedValue(savedCopyWith(undefined));
    const onLine = vi.spyOn(window.navigator, "onLine", "get").mockReturnValue(false);
    try {
      const show = vi.fn(async () => ({ ok: true as const, text: ALERT }));
      render(
        <MedicalAlertReveal show={show} unreadable={UNREADABLE} copy={copy} savedCopy={SEAT} />,
      );
      fireEvent.click(screen.getByRole("button", { name: copy.show }));
      // A copy saved without the words is no help: the no-signal line.
      await waitFor(() => expect(screen.getByRole("alert")).toHaveTextContent(copy.noSignal));
      expect(show).not.toHaveBeenCalled();
    } finally {
      onLine.mockRestore();
    }
  });

  it("keeps the words through closing and reopening the sheet: no second call, no second read", async () => {
    const show = vi.fn(async () => ({ ok: true as const, text: ALERT }));
    const first = render(
      <MedicalAlertReveal show={show} unreadable={UNREADABLE} copy={copy} keepAs="trip-1:b-1" />,
    );
    fireEvent.click(screen.getByRole("button", { name: copy.show }));
    await waitFor(() => expect(screen.getByText(/EpiPen/)).toBeInTheDocument());
    first.unmount();

    render(
      <MedicalAlertReveal show={show} unreadable={UNREADABLE} copy={copy} keepAs="trip-1:b-1" />,
    );
    expect(screen.getByText(/EpiPen/)).toBeInTheDocument();
    expect(show).toHaveBeenCalledTimes(1);
    // Signing out forgets them.
    cleanup();
    forgetRevealedMedicalAlerts();
    render(
      <MedicalAlertReveal show={show} unreadable={UNREADABLE} copy={copy} keepAs="trip-1:b-1" />,
    );
    expect(screen.queryByText(/EpiPen/)).toBeNull();
  });

  it("keeps no words for a sheet that names no diver", async () => {
    const show = vi.fn(async () => ({ ok: true as const, text: ALERT }));
    const sheet = <MedicalAlertReveal show={show} unreadable={UNREADABLE} copy={copy} />;
    const first = render(sheet);
    fireEvent.click(screen.getByRole("button", { name: copy.show }));
    await waitFor(() => expect(screen.getByText(/EpiPen/)).toBeInTheDocument());
    first.unmount();
    render(sheet);
    expect(screen.queryByText(/EpiPen/)).toBeNull();
    expect(screen.getByRole("button", { name: copy.show })).toBeVisible();
  });

  it("offers no tap to a reader who may not read it, and names who can", () => {
    render(<MedicalAlertReveal unreadable={UNREADABLE} copy={copy} />);
    expect(screen.queryByRole("button")).toBeNull();
    expect(screen.getByText(UNREADABLE)).toBeInTheDocument();
  });
});
