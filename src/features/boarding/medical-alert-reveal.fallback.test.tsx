// @vitest-environment jsdom

import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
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
type Copy = import("@/features/boarding/medical-alert-reveal").MedicalAlertRevealCopy;

const load = vi.mocked(loadOfflineManifest);

afterEach(() => {
  cleanup();
  forgetRevealedMedicalAlerts();
  load.mockReset();
  load.mockResolvedValue(null);
  vi.restoreAllMocks();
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
    <MedicalAlertReveal
      show={show}
      unreadable={UNREADABLE}
      copy={copy}
      savedCopy={SEAT}
      {...props}
    />,
  );
  fireEvent.click(screen.getByRole("button", { name: copy.show }));
  return show;
}

describe("MedicalAlertReveal's saved-copy fallback", () => {
  it("shows no words from a copy nobody saved them on", async () => {
    offline();
    load.mockResolvedValue(
      savedCopy([[{ bookingId: "booking-1", medicalAlert: { text: "Asthma" } }]], false),
    );
    revealOffline();
    await waitFor(() => expect(screen.getByRole("alert")).toHaveTextContent(copy.noSignal));
    expect(screen.queryByText("Asthma")).toBeNull();
  });

  it("never shows another seat's words", async () => {
    offline();
    load.mockResolvedValue(
      savedCopy([[{ bookingId: "booking-2", medicalAlert: { text: "Not this diver" } }]]),
    );
    revealOffline();
    await waitFor(() => expect(screen.getByRole("alert")).toHaveTextContent(copy.noSignal));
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
    expect(
      screen.getByText("From the copy Yusra Idrissi saved on this phone."),
    ).toBeInTheDocument();
  });

  it("says the call failed, not no signal, for a seat with no saved copy to look in", async () => {
    offline();
    render(<MedicalAlertReveal show={vi.fn()} unreadable={UNREADABLE} copy={copy} />);
    fireEvent.click(screen.getByRole("button", { name: copy.show }));
    await waitFor(() => expect(screen.getByRole("alert")).toHaveTextContent(copy.failed));
    expect(load).not.toHaveBeenCalled();
  });
});

describe("MedicalAlertReveal's tap", () => {
  it("says the call failed when the page has no words for lost signal", async () => {
    offline();
    revealOffline({ copy: { ...copy, noSignal: undefined } });
    await waitFor(() => expect(screen.getByRole("alert")).toHaveTextContent(copy.failed));
  });

  it("names no saver on words the server sent", async () => {
    const show = vi.fn(async () => ({ ok: true as const, text: "Asthma" }));
    render(<MedicalAlertReveal show={show} unreadable={UNREADABLE} copy={copy} />);
    fireEvent.click(screen.getByRole("button", { name: copy.show }));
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
    render(<MedicalAlertReveal show={show} unreadable={UNREADABLE} copy={copy} />);
    const button = screen.getByRole("button", { name: copy.show });
    expect(button.className).toContain("disabled:cursor-wait");
    fireEvent.click(button);
    expect(await screen.findByRole("button", { name: copy.showing })).toBeDisabled();
    answer({ ok: true, text: "Asthma" });
    await waitFor(() => expect(screen.getByText("Asthma")).toBeInTheDocument());
  });
});

describe("MedicalAlertReveal's emergency read", () => {
  const emergencyCopy = {
    offer: "Emergency read",
    confirmBody: "This read is recorded.",
    confirm: "Show now",
    cancel: "Cancel",
    noSignal: "No signal right now",
    notYet: "Not yet",
    closed: "Closed",
  };

  function emergency(
    show: () => Promise<{ ok: true; text: string } | { ok: false; reason: "not_yet" | "closed" }>,
  ) {
    render(
      <MedicalAlertReveal
        unreadable={UNREADABLE}
        copy={copy}
        emergency={{ show, copy: emergencyCopy }}
      />,
    );
    fireEvent.click(screen.getByRole("button", { name: "Emergency read" }));
  }

  it("raises nothing before a confirm", () => {
    emergency(vi.fn());
    expect(screen.getByText("This read is recorded.")).toBeInTheDocument();
    expect(screen.queryByRole("alert")).toBeNull();
    expect(screen.getByRole("button", { name: "Show now" }).className).toContain(
      "disabled:cursor-wait",
    );
  });

  it("raises the same refusal again on a second confirm with no signal", async () => {
    offline();
    emergency(vi.fn());
    const confirm = () => fireEvent.click(screen.getByRole("button", { name: "Show now" }));
    confirm();
    const first = screen.getByRole("alert");
    confirm();
    expect(screen.getByRole("alert")).toHaveTextContent("No signal right now");
    expect(first.isConnected).toBe(false);
  });

  it("keeps the server's own refusal once the wait would have run out, and drops a late answer", async () => {
    vi.useFakeTimers();
    try {
      const answers: ((answer: { ok: false; reason: "closed" }) => void)[] = [];
      emergency(() => new Promise((resolve) => answers.push(resolve)));
      const confirm = () => fireEvent.click(screen.getByRole("button", { name: "Show now" }));
      confirm();
      await act(async () => answers[0]({ ok: false, reason: "closed" }));
      expect(screen.getByRole("alert")).toHaveTextContent("Closed");
      await act(async () => vi.advanceTimersByTimeAsync(15_000));
      expect(screen.queryByText("No signal right now")).toBeNull();

      confirm();
      await act(async () => vi.advanceTimersByTimeAsync(14_999));
      expect(screen.queryByRole("alert")).toBeNull();
      await act(async () => vi.advanceTimersByTimeAsync(1));
      expect(screen.getByRole("alert")).toHaveTextContent("No signal right now");
      await act(async () => answers[1]({ ok: false, reason: "closed" }));
      expect(screen.getByRole("alert")).toHaveTextContent("No signal right now");
    } finally {
      vi.useRealTimers();
    }
  });

  it("shows the words once the server allows the read", async () => {
    emergency(async () => ({ ok: true, text: "Asthma" }));
    fireEvent.click(screen.getByRole("button", { name: "Show now" }));
    expect(await screen.findByText("Asthma")).toBeVisible();
    expect(screen.queryByRole("button")).toBeNull();
  });

  it("takes a refusal down when the staffer confirms again", async () => {
    const show = vi
      .fn()
      .mockResolvedValueOnce({ ok: false, reason: "closed" })
      .mockReturnValueOnce(new Promise(() => {}));
    emergency(show);
    fireEvent.click(screen.getByRole("button", { name: "Show now" }));
    await waitFor(() => expect(screen.getByRole("alert")).toHaveTextContent("Closed"));
    fireEvent.click(screen.getByRole("button", { name: "Show now" }));
    await waitFor(() => expect(screen.queryByRole("alert")).toBeNull());
  });

  it("takes a refusal down on cancel", async () => {
    emergency(vi.fn(async () => ({ ok: false as const, reason: "not_yet" as const })));
    fireEvent.click(screen.getByRole("button", { name: "Show now" }));
    await waitFor(() => expect(screen.getByRole("alert")).toHaveTextContent("Not yet"));
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("offers a fresh confirm after backing out of one still waiting", async () => {
    emergency(vi.fn(() => new Promise<never>(() => {})));
    fireEvent.click(screen.getByRole("button", { name: "Show now" }));
    expect(await screen.findByRole("button", { name: copy.showing })).toBeDisabled();
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    fireEvent.click(screen.getByRole("button", { name: "Emergency read" }));
    expect(screen.getByRole("button", { name: "Show now" })).toBeEnabled();
  });
});
