// @vitest-environment jsdom
import { cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useDeckMutation } from "@/features/boarding/offline-manifest/DeckFlow";
import { queueRollCallOnPhone } from "@/features/boarding/offline-manifest/queue-roll-call";
import type { RollCallAction, RollCallButtonCopy } from "./RollCallButton";
import { RollCallButton } from "./RollCallButton";
import { RollCallCausalProvider } from "./roll-call-causal-context";

vi.mock("@/features/boarding/offline-manifest/DeckFlow", () => ({ useDeckMutation: vi.fn() }));
vi.mock("@/features/boarding/offline-manifest/queue-roll-call", () => ({
  queueRollCallOnPhone: vi.fn(),
}));

const SUBJECT = "00000000-0000-4000-8000-000000000001";
const COPY: RollCallButtonCopy = {
  errorRefusal: "That didn’t save. Check your connection and tap again.",
  blockedMessage: "Diver is still blocked.",
  savedOnPhone: "Saved here · sends with signal",
};
const QUEUED = {
  ok: true as const,
  event: {
    clientEventId: "queued-1",
    occurredAt: "2026-08-01T13:00:00.000Z",
    syncStatus: "pending" as const,
  },
} as Awaited<ReturnType<typeof queueRollCallOnPhone>>;

const offline = vi.fn<RollCallAction>(async () => {
  throw new TypeError("Failed to fetch");
});

function renderLive(action: RollCallAction = offline, status = "boarded") {
  render(
    <RollCallCausalProvider contexts={{}} trip={{ tripId: "trip-1", checkpoint: "after_dive_1" }}>
      <RollCallButton
        action={action}
        subject={{ field: "bookingId", id: SUBJECT }}
        status={status}
        label="Board"
        pendingLabel="Boarding…"
        className="btn"
        copy={COPY}
      />
    </RollCallCausalProvider>,
  );
}

beforeEach(() => vi.mocked(useDeckMutation).mockReturnValue(null));
afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe("a live roll-call tap with no signal", () => {
  it("queues the same mark on this phone and stays on the person's receipt", async () => {
    const saved = vi.fn();
    vi.mocked(useDeckMutation).mockReturnValue({
      saved,
      setBusy: vi.fn(),
      setDeviceNotice: vi.fn(),
    } as unknown as ReturnType<typeof useDeckMutation>);
    vi.mocked(queueRollCallOnPhone).mockResolvedValue(QUEUED);

    renderLive();
    await userEvent.click(screen.getByRole("button", { name: "Board" }));

    // The tap's own id rides along, so a replay of a tap whose reply was lost is one event.
    expect(queueRollCallOnPhone).toHaveBeenCalledWith({
      clientEventId: expect.any(String),
      tripId: "trip-1",
      checkpoint: "after_dive_1",
      subject: { bookingId: SUBJECT },
      statement: { status: "boarded" },
      note: undefined,
    });
    expect(saved).toHaveBeenCalledWith(SUBJECT, "boarded", {
      observedAt: "2026-08-01T13:00:00.000Z",
      pending: true,
    });
    expect(screen.queryByText(COPY.errorRefusal)).toBeNull();
  });

  it("says it is saved on this phone where no Deck shows a receipt", async () => {
    vi.mocked(queueRollCallOnPhone).mockResolvedValue(QUEUED);
    renderLive();
    await userEvent.click(screen.getByRole("button", { name: "Board" }));
    expect(await screen.findByText(COPY.savedOnPhone as string)).toBeTruthy();
  });

  it("fails the tap as before when this phone holds no saved copy", async () => {
    vi.mocked(queueRollCallOnPhone).mockResolvedValue({ ok: false, reason: "no_copy" });
    renderLive();
    await userEvent.click(screen.getByRole("button", { name: "Board" }));
    expect(await screen.findByText(COPY.errorRefusal)).toBeTruthy();
  });

  it("refuses a diver the saved copy did not clear to board", async () => {
    vi.mocked(queueRollCallOnPhone).mockResolvedValue({ ok: false, reason: "not_allowed" });
    renderLive();
    await userEvent.click(screen.getByRole("button", { name: "Board" }));
    expect(await screen.findByText("Diver is still blocked.")).toBeTruthy();
  });

  it("does not queue an undo, which takes back a mark only DiveDay holds", async () => {
    renderLive(offline, "cleared");
    await userEvent.click(screen.getByRole("button", { name: "Board" }));
    expect(await screen.findByText(COPY.errorRefusal)).toBeTruthy();
    expect(queueRollCallOnPhone).not.toHaveBeenCalled();
  });

  it("does not queue when DiveDay answered and refused", async () => {
    renderLive(vi.fn<RollCallAction>(async () => ({ ok: false, reason: "error" })));
    await userEvent.click(screen.getByRole("button", { name: "Board" }));
    expect(await screen.findByText(COPY.errorRefusal)).toBeTruthy();
    expect(queueRollCallOnPhone).not.toHaveBeenCalled();
  });
});
