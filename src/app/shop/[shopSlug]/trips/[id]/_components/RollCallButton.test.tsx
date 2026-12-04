// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import { flushSync } from "react-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useDeckMutation } from "@/components/offline-manifest/DeckFlow";
import {
  TOUCH_REFUSED_ATTRIBUTE,
  TOUCH_REFUSED_CUE_MS,
  TOUCH_REFUSED_EVENT,
} from "@/components/roll-call-touch-guard";
import {
  clientRollCallEvidenceId,
  type RollCallCausalContext,
} from "@/lib/boarding/roll-call-causality";
import type { RollCallAction, RollCallButtonCopy, RollCallResult } from "./RollCallButton";
import { RollCallButton } from "./RollCallButton";
import { RollCallCausalProvider } from "./roll-call-causal-context";

vi.mock("@/components/offline-manifest/DeckFlow", () => ({ useDeckMutation: vi.fn() }));
beforeEach(() => vi.mocked(useDeckMutation).mockReturnValue(null));

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

function mockAction(result: RollCallResult) {
  return vi.fn<RollCallAction>(async () => result);
}

const DEFAULT_COPY: RollCallButtonCopy = {
  errorRefusal: "That didn’t save. Recheck your connection or tap again.",
  blockedMessage: "Diver is still blocked. Open Trip to resolve the blocker, then try again.",
};

function setup(action: RollCallAction, copy: RollCallButtonCopy = DEFAULT_COPY) {
  render(
    <RollCallButton
      action={action}
      subject={{ field: "bookingId", id: "00000000-0000-4000-8000-000000000001" }}
      status="boarded"
      label="Board"
      pendingLabel="Boarding…"
      className="btn"
      copy={copy}
    />,
  );
}

describe("RollCallButton", () => {
  it("submits the signed context shown for a live recount", async () => {
    const subjectId = "00000000-0000-4000-8000-000000000001";
    const proof = {
      snapshotId: "00000000-0000-4000-8000-000000000002",
      witness: "signed",
      meetingDay: 0,
    };
    const action = vi.fn<RollCallAction>(async () => ({ ok: true }));
    render(
      <RollCallCausalProvider
        contexts={{
          [`bookingId:${subjectId}`]: {
            meetingDay: 0,
            conflict: false,
            orderingUnknown: false,
            unknownMeetingDay: false,
            observedEvidenceIds: [],
            evidence: [],
            liveRecountProof: proof,
          },
        }}
      >
        <RollCallButton
          action={action}
          subject={{ field: "bookingId", id: subjectId }}
          status="boarded"
          label="Record named person"
          pendingLabel="Recording…"
          className="btn"
          copy={DEFAULT_COPY}
        />
      </RollCallCausalProvider>,
    );
    await userEvent.click(screen.getByRole("button", { name: "Record named person" }));
    expect(JSON.parse(String(action.mock.calls[0]?.[1].get("liveRecountProof")))).toEqual(proof);
  });
  it("includes the just-accepted receipt in an immediate Undo basis while the server projection is still stale", async () => {
    const eventId = "00000000-0000-4000-8000-0000000000e1";
    const subjectId = "00000000-0000-4000-8000-000000000001";
    const action = vi.fn<RollCallAction>(async () => ({
      ok: true,
      eventId,
      observedAt: "2026-11-21T12:30:00.000Z",
    }));
    const stale: RollCallCausalContext = {
      meetingDay: 0,
      conflict: false,
      orderingUnknown: false,
      unknownMeetingDay: false,
      observedEvidenceIds: [],
      evidence: [],
    };
    type Receipt = Parameters<NonNullable<ReturnType<typeof useDeckMutation>>["saved"]>[2];
    function Harness() {
      const [receipt, setReceipt] = useState<Receipt | null>(null);
      const deck = {
        ...receipt,
        setBusy: vi.fn(),
        setDeviceNotice: vi.fn(),
        saved: (_id: string, status: string, saved?: Receipt) => {
          if (status === "boarded") setReceipt(saved);
        },
      };
      vi.mocked(useDeckMutation).mockReturnValue(deck);
      return (
        <RollCallCausalProvider contexts={{ [`bookingId:${subjectId}`]: stale }}>
          <RollCallButton
            key={receipt ? "undo" : "record"}
            action={action}
            subject={{ field: "bookingId", id: subjectId }}
            status={receipt ? "cleared" : "boarded"}
            retracts={receipt?.eventId}
            label={receipt ? "Undo named record" : "Record named person"}
            pendingLabel="Recording…"
            className="btn"
            copy={DEFAULT_COPY}
          />
        </RollCallCausalProvider>
      );
    }
    render(<Harness />);
    await userEvent.click(screen.getByRole("button", { name: "Record named person" }));
    await userEvent.click(await screen.findByRole("button", { name: "Undo named record" }));
    expect(action).toHaveBeenCalledTimes(2);
    const originalClientId = action.mock.calls[0]?.[1].get("clientEventId");
    if (typeof originalClientId !== "string") throw new Error("expected original tap identity");
    const undo = action.mock.calls[1]?.[1];
    expect(undo?.get("retractsEventId")).toBe(eventId);
    expect(JSON.parse(String(undo?.get("observedEvidenceIds")))).toContain(
      clientRollCallEvidenceId(originalClientId),
    );
  });

  for (const field of ["bookingId", "personId"] as const) {
    it(`delivers the exact named ${field} receipt when a server rerender removes the action control before it settles`, async () => {
      const saved = vi.fn();
      vi.mocked(useDeckMutation).mockReturnValue({
        saved,
        setBusy: vi.fn(),
        setDeviceNotice: vi.fn(),
      });
      const subjectId = "00000000-0000-4000-8000-000000000001";
      const eventId = "00000000-0000-4000-8000-0000000000e1";
      const observedAt = "2026-11-21T12:30:00.000Z";
      function Harness() {
        const [showCorrection, setShowCorrection] = useState(true);
        const action: RollCallAction = async () => {
          // A returned RSC tree can remove a conditional correction control
          // before useActionState publishes its successful result to an effect.
          flushSync(() => setShowCorrection(false));
          return { ok: true, status: "boarded", eventId, observedAt };
        };
        return showCorrection ? (
          <RollCallButton
            action={action}
            subject={{ field, id: subjectId }}
            status="boarded"
            label="Mark back aboard"
            pendingLabel="Recording…"
            className="btn"
            copy={DEFAULT_COPY}
          />
        ) : (
          <p>Boarded</p>
        );
      }
      render(<Harness />);
      await userEvent.click(screen.getByRole("button", { name: "Mark back aboard" }));
      expect(screen.getByText("Boarded")).toBeVisible();
      expect(saved).toHaveBeenCalledExactlyOnceWith(
        subjectId,
        "boarded",
        expect.objectContaining({
          eventId,
          observedAt,
          evidenceId: expect.stringMatching(/^client:/),
        }),
      );
    });
  }

  it("never creates a success receipt for a refused individual save", async () => {
    const saved = vi.fn();
    vi.mocked(useDeckMutation).mockReturnValue({
      saved,
      setBusy: vi.fn(),
      setDeviceNotice: vi.fn(),
    });
    setup(mockAction({ ok: false, reason: "error" }));
    await userEvent.click(screen.getByRole("button", { name: "Board" }));
    expect(await screen.findByRole("alert")).toHaveTextContent(DEFAULT_COPY.errorRefusal);
    expect(saved).not.toHaveBeenCalled();
  });

  it("announces a repeated refusal after the previous safety toast expires", async () => {
    vi.useFakeTimers();
    const action = mockAction({ ok: false, reason: "not_ready" });
    setup(action);
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Board" }));
    });
    expect(screen.getByRole("alert")).toHaveTextContent(DEFAULT_COPY.blockedMessage as string);
    await act(async () => {
      vi.advanceTimersByTime(30_000);
    });
    await act(async () => {
      vi.advanceTimersByTime(1000);
    });
    expect(screen.queryByRole("alert")).toBeNull();
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Board" }));
    });
    expect(action).toHaveBeenCalledTimes(2);
    expect(screen.getByRole("alert")).toHaveTextContent(DEFAULT_COPY.blockedMessage as string);
    expect(screen.getByRole("button", { name: "Board" })).toBeEnabled();
  });

  it("rolls back with the worded reason and vibrates with warning pattern when the server refuses, keeping the label", async () => {
    const vibrateMock = vi.fn();
    vi.stubGlobal("navigator", { vibrate: vibrateMock });

    const action = mockAction({ ok: false, reason: "not_ready" });
    setup(action);

    await userEvent.click(screen.getByRole("button", { name: "Board" }));

    expect(await screen.findByRole("alert")).toHaveTextContent(/still blocked/i);
    // The safety line: a refused board never shows a confirmed state.
    expect(screen.getByRole("button")).toHaveTextContent("Board");
    expect(action).toHaveBeenCalledOnce();
    // The booking id and target status ride along in the posted form.
    const formData = action.mock.calls[0]?.[1];
    expect(formData?.get("bookingId")).toBe("00000000-0000-4000-8000-000000000001");
    expect(formData?.get("status")).toBe("boarded");

    expect(vibrateMock).toHaveBeenCalledWith([40, 40, 40]);

    vi.unstubAllGlobals();
  });

  /** dde-3 #6: a turned-away seat the desk has since sold is not the rail's to take back. */
  it("says the boat is full when the server refuses a reclaim over capacity", async () => {
    setup(mockAction({ ok: false, reason: "boat_full" }), {
      ...DEFAULT_COPY,
      boatFull: "Boat full. See the desk.",
    });
    await userEvent.click(screen.getByRole("button", { name: "Board" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("Boat full. See the desk.");
    expect(screen.getByRole("button")).toHaveTextContent("Board");
  });

  /** #3995: an undo names the mark on screen, and says so when it changed first. */
  it("posts the mark an undo takes back, and words a superseded undo", async () => {
    const action = mockAction({ ok: false, reason: "superseded" });
    render(
      <RollCallButton
        action={action}
        subject={{ field: "bookingId", id: "00000000-0000-4000-8000-000000000001" }}
        status="cleared"
        retracts="00000000-0000-4000-8000-0000000000e1"
        label="Undo"
        pendingLabel="Undoing…"
        className="btn"
        copy={{ ...DEFAULT_COPY, superseded: "The mark changed before it could be undone." }}
      />,
    );
    await userEvent.click(screen.getByRole("button", { name: "Undo" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("The mark changed");
    expect(action.mock.calls[0]?.[1].get("retractsEventId")).toBe(
      "00000000-0000-4000-8000-0000000000e1",
    );
  });

  it("posts no target on a statement", async () => {
    const action = mockAction({ ok: true });
    setup(action);
    await userEvent.click(screen.getByRole("button", { name: "Board" }));
    expect(action.mock.calls[0]?.[1].get("retractsEventId")).toBeNull();
  });

  it("shows no rollback message and triggers haptic vibration when the board succeeds", async () => {
    const vibrateMock = vi.fn();
    vi.stubGlobal("navigator", { vibrate: vibrateMock });

    const action = mockAction({ ok: true });
    setup(action);

    await userEvent.click(screen.getByRole("button", { name: "Board" }));
    // Give the action microtask a chance to resolve.
    await screen.findByRole("button", { name: "Board" });

    expect(screen.queryByRole("alert")).toBeNull();
    expect(vibrateMock).toHaveBeenCalledWith(10);

    vi.unstubAllGlobals();
  });

  it("links a readiness refusal to the Trip control", async () => {
    // `blockedMessage` is pre-rendered by the Server Component caller (see
    // manifest's `roll-call-copy.tsx` `t.rich` call) — the test stands in for that here.
    setup(mockAction({ ok: false, reason: "not_ready" }), {
      ...DEFAULT_COPY,
      blockedMessage: (
        <>
          Diver is still blocked.{" "}
          <a href="/shop/blue-mantis/trips/trip-1#booking-1">Open Trip to resolve the blocker</a>,
          then try again.
        </>
      ),
    });

    await userEvent.click(screen.getByRole("button", { name: "Board" }));

    expect(await screen.findByRole("link", { name: /open trip/i })).toHaveAttribute(
      "href",
      "/shop/blue-mantis/trips/trip-1#booking-1",
    );
  });

  it("keying by checkpoint (the caller's documented contract) drops a stale refusal on a checkpoint switch", async () => {
    // the manifest's real fix: the checkpoint switcher reuses the same
    // route, so without a checkpoint-derived `key` this instance — and its
    // useActionState `result`, which has no external setter — would survive
    // a switch and misattribute a refusal to the wrong checkpoint. This
    // stands in for that caller by wrapping the same `key` pattern.
    function Harness({ checkpoint, action }: { checkpoint: string; action: RollCallAction }) {
      return (
        <RollCallButton
          key={checkpoint}
          action={action}
          subject={{ field: "bookingId", id: "00000000-0000-4000-8000-000000000001" }}
          status="boarded"
          label="Board"
          pendingLabel="Boarding…"
          className="btn"
          copy={DEFAULT_COPY}
        />
      );
    }

    const action = mockAction({ ok: false, reason: "not_ready" });
    const { rerender } = render(<Harness checkpoint="departure" action={action} />);

    await userEvent.click(screen.getByRole("button", { name: "Board" }));
    expect(await screen.findByRole("alert")).toHaveTextContent(/still blocked/i);

    // Switch checkpoints — same route, different key.
    rerender(<Harness checkpoint="after_dive_1" action={action} />);

    expect(screen.queryByRole("alert")).toBeNull();
  });

  /**
   * The water lock is gone (ADR 20261001-logbook), so the mark itself refuses
   * the press a wet palm or a sheet of spray makes: several contacts at once.
   */
  describe("a press under more than one touch contact", () => {
    function touch(type: "pointerDown" | "pointerUp", pointerId: number) {
      fireEvent[type](document, { pointerId, pointerType: "touch", isPrimary: pointerId === 1 });
    }

    it("does not submit while two contacts were down", async () => {
      const action = mockAction({ ok: true });
      setup(action);
      touch("pointerDown", 1);
      touch("pointerDown", 2);
      fireEvent.click(screen.getByRole("button", { name: "Board" }));
      touch("pointerUp", 2);
      touch("pointerUp", 1);
      await Promise.resolve();
      expect(action).not.toHaveBeenCalled();
    });

    /**
     * **The refusal shows on the control and is said aloud** (issue #2328),
     * and the guard still holds: nothing is posted, and nothing is posted
     * later on the crew's behalf either.
     */
    it("puts the cue on the refused control and never submits it afterwards", async () => {
      vi.useFakeTimers();
      try {
        const action = mockAction({ ok: true });
        setup(action);
        const heard = vi.fn();
        document.addEventListener(TOUCH_REFUSED_EVENT, heard);
        const button = screen.getByRole("button", { name: "Board" });
        touch("pointerDown", 1);
        touch("pointerDown", 2);
        fireEvent.click(button);
        touch("pointerUp", 2);
        touch("pointerUp", 1);
        expect(button).toHaveAttribute(TOUCH_REFUSED_ATTRIBUTE);
        expect(heard).toHaveBeenCalledOnce();
        await vi.advanceTimersByTimeAsync(TOUCH_REFUSED_CUE_MS * 4);
        expect(button).not.toHaveAttribute(TOUCH_REFUSED_ATTRIBUTE);
        expect(action).not.toHaveBeenCalled();
        document.removeEventListener(TOUCH_REFUSED_EVENT, heard);
      } finally {
        vi.useRealTimers();
      }
    });

    it("submits a single deliberate touch, and a mouse or keyboard press", async () => {
      const action = mockAction({ ok: true });
      setup(action);
      touch("pointerDown", 1);
      touch("pointerUp", 1);
      await userEvent.click(screen.getByRole("button", { name: "Board" }));
      expect(action).toHaveBeenCalledOnce();
    });

    it("forgets a palm once every contact has lifted", async () => {
      const action = mockAction({ ok: true });
      setup(action);
      touch("pointerDown", 1);
      touch("pointerDown", 2);
      touch("pointerUp", 1);
      touch("pointerUp", 2);
      touch("pointerDown", 3);
      touch("pointerUp", 3);
      await userEvent.click(screen.getByRole("button", { name: "Board" }));
      expect(action).toHaveBeenCalledOnce();
    });
  });
});
