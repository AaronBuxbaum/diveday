// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { StatusMark } from "@/components/ui/StatusMark";
import { offlineTripView } from "@/features/boarding/manifest-deck/trip-view";
import {
  CLEAR_CONFIRM_MIN_GAP_MS,
  CLEAR_CONFIRM_TIMEOUT_MS,
} from "@/lib/boarding/pre-departure-check";
import { OfflineChecklist, OfflineSnags } from "./Checklist";
import { controls, savedCopy, view } from "./section-fixtures.test-support";

afterEach(cleanup);

describe("OfflineChecklist", () => {
  it("draws no checklist for a shop that keeps none", () => {
    const { container } = render(<OfflineChecklist view={view()} controls={controls()} />);
    expect(container.innerHTML).toBe("");
  });

  it("identifies a rejected checklist change without treating it as checked", () => {
    const envelope = savedCopy();
    envelope.snapshot.checklist = {
      items: [{ id: "oxygen", label: "Emergency oxygen kit aboard" }],
    };
    envelope.checklistEvents = [
      {
        clientEventId: "rejected-check",
        snapshotId: "snapshot-1",
        snapshotSavedAt: "2026-08-01T09:00:00.000Z",
        tripId: "trip-1",
        checklistItemId: "oxygen",
        status: "checked",
        note: null,
        occurredAt: "2026-08-01T09:10:00.000Z",
        syncStatus: "rejected",
      },
    ];
    const found = offlineTripView(envelope, "departure");
    if (!found) throw new Error("missing manifest");
    render(<OfflineChecklist view={found} controls={controls()} />);
    expect(
      screen.getByText(/Emergency oxygen kit aboard: this offline change was not accepted/),
    ).toBeVisible();
    expect(screen.getByRole("button", { name: /Emergency oxygen kit aboard/ })).toHaveAttribute(
      "aria-pressed",
      "false",
    );
  });

  it("shows an unresolved checklist observation for review without treating it as a live check", () => {
    const envelope = savedCopy();
    envelope.snapshot.checklist = {
      items: [{ id: "oxygen", label: "Emergency oxygen kit aboard" }],
    };
    envelope.checklistEvents = [
      {
        clientEventId: "held-check",
        snapshotId: "snapshot-1",
        snapshotSavedAt: "2026-08-01T09:00:00.000Z",
        tripId: "trip-1",
        checklistItemId: "oxygen",
        status: "checked",
        note: null,
        occurredAt: "2026-08-01T09:10:00.000Z",
        syncStatus: "pending",
        reviewRequired: true,
      },
    ];
    const found = offlineTripView(envelope, "departure");
    if (!found) throw new Error("missing manifest");
    render(<OfflineChecklist view={found} controls={controls()} />);
    expect(
      screen.getByText(/Emergency oxygen kit aboard: this offline change remains on this device/),
    ).toBeVisible();
    expect(screen.getByRole("button", { name: /Emergency oxygen kit aboard/ })).toHaveAttribute(
      "aria-pressed",
      "false",
    );
  });

  it("still identifies a rejected change when the checklist item is no longer in the copy", () => {
    const envelope = savedCopy();
    envelope.snapshot.checklist = undefined;
    envelope.checklistEvents = [
      {
        clientEventId: "rejected-check",
        snapshotId: "snapshot-1",
        snapshotSavedAt: "2026-08-01T09:00:00.000Z",
        tripId: "trip-1",
        checklistItemId: "item-12345678",
        status: "checked",
        note: null,
        occurredAt: "2026-08-01T09:10:00.000Z",
        syncStatus: "rejected",
      },
    ];
    const found = offlineTripView(envelope, "departure");
    if (!found) throw new Error("missing manifest");
    render(<OfflineChecklist view={found} controls={controls()} />);
    expect(
      screen.getByText(/Checklist item 12345678: this offline change was not accepted/),
    ).toBeVisible();
  });

  it("draws the boat's open snags as saved, with nothing to press", () => {
    const saved = view();
    saved.envelope.snapshot.snags = {
      heading: "Open on this boat",
      items: [
        {
          line: "Radio check: VHF crackles on 16",
          notedBy: "Noted by Sal Moretti, Wed, Oct 14, 5:16 AM EDT",
          stillThere: "Ana Ruiz found it still there, Wed, Oct 14, 1:05 PM EDT",
        },
      ],
    };
    const { getByRole, getByText, queryByRole } = render(<OfflineSnags view={saved} />);
    expect(getByRole("heading", { name: "Open on this boat" })).toBeTruthy();
    expect(getByText("Radio check: VHF crackles on 16")).toBeTruthy();
    expect(getByText(/Ana Ruiz found it still there/)).toBeTruthy();
    expect(queryByRole("button")).toBeNull();
  });

  it("says nothing more of a snag nobody has looked at again", () => {
    const saved = view();
    saved.envelope.snapshot.snags = {
      heading: "Open on this boat",
      items: [{ line: "Radio crackles", notedBy: "Noted by Sal Moretti" }],
    };
    const { getByRole } = render(<OfflineSnags view={saved} />);
    expect([...getByRole("listitem").children].map((line) => line.textContent)).toEqual([
      "Radio crackles",
      "Noted by Sal Moretti",
    ]);
  });

  it("draws nothing when the copy carries no snags", () => {
    const { container } = render(<OfflineSnags view={view()} />);
    expect(container.innerHTML).toBe("");
  });
});

/**
 * **Checking is one tap; clearing is two**, the same rule the live
 * checklist keeps: on the boat, a wet hand brushing the phone must
 * not quietly undo "Emergency oxygen kit aboard".
 */
describe("OfflineChecklist: clearing a checked item asks first", () => {
  beforeEach(() => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  function setup() {
    const envelope = savedCopy();
    envelope.snapshot.checklist = {
      items: [
        {
          id: "oxygen",
          label: "Emergency oxygen kit aboard",
          check: {
            state: "checked",
            occurredAt: "2026-08-01T12:10:00.000Z",
            recordedByName: "Dana Divemaster",
            note: null,
          },
        },
        { id: "radio", label: "Radio check done" },
      ],
    };
    const found = offlineTripView(envelope, "departure");
    if (!found) throw new Error("the fixture carries a manifest");
    const tripControls = controls();
    render(<OfflineChecklist view={found} controls={tripControls} />);
    const oxygen = () => screen.getByRole("button", { name: /Emergency oxygen kit aboard/ });
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    return { record: tripControls.recordChecklistCheck, oxygen, user };
  }
  /** The pause a deliberate second tap takes; a bounce never does. */
  const pause = (ms = CLEAR_CONFIRM_MIN_GAP_MS) => act(() => vi.advanceTimersByTimeAsync(ms));

  it("checks an unchecked item in one tap", async () => {
    const { record, user } = setup();
    await user.click(screen.getByRole("button", { name: /Radio check done/ }));
    expect(record).toHaveBeenCalledExactlyOnceWith("radio", "checked");
  });

  it("does not clear a checked item on one tap, and says what the next tap does", async () => {
    const { record, oxygen, user } = setup();
    await user.click(oxygen());
    await pause();
    expect(record).not.toHaveBeenCalled();
    expect(oxygen()).toHaveTextContent("Tap again to clear");
    // Announced, since a changed button name is not.
    expect(screen.getAllByRole("status").map((status) => status.textContent)).toContain(
      "Tap again to clear",
    );
  });

  it("clears it on a second tap within the timeout", async () => {
    const { record, oxygen, user } = setup();
    await user.click(oxygen());
    await pause();
    await user.click(oxygen());
    expect(record).toHaveBeenCalledExactlyOnceWith("oxygen", "cleared");
  });

  it("ignores a bounced double tap: two taps 50ms apart only ask", async () => {
    const { record, oxygen } = setup();
    fireEvent.click(oxygen());
    await pause(50);
    fireEvent.click(oxygen());
    await pause();
    expect(record).not.toHaveBeenCalled();
    expect(oxygen()).toHaveTextContent("Tap again to clear");
  });

  it("lets the ask lapse after the timeout, so a single tap again only asks", async () => {
    const { record, oxygen } = setup();
    fireEvent.click(oxygen());
    await pause();
    expect(oxygen()).toHaveTextContent("Tap again to clear");
    await pause(CLEAR_CONFIRM_TIMEOUT_MS);
    expect(oxygen()).not.toHaveTextContent("Tap again to clear");
    fireEvent.click(oxygen());
    await pause();
    expect(record).not.toHaveBeenCalled();
    expect(oxygen()).toHaveTextContent("Tap again to clear");
  });

  it("stands down when the tap goes elsewhere, and on Escape", async () => {
    const { record, oxygen, user } = setup();
    await user.click(oxygen());
    await pause();
    fireEvent.blur(oxygen());
    expect(oxygen()).not.toHaveTextContent("Tap again to clear");
    await user.click(oxygen());
    await pause();
    fireEvent.keyDown(oxygen(), { key: "Escape" });
    expect(oxygen()).not.toHaveTextContent("Tap again to clear");
    expect(record).not.toHaveBeenCalled();
  });

  it("ignores a held Enter key, so one press cannot ask and then clear", async () => {
    const { record, oxygen } = setup();
    // A browser repeats keydown while Enter is held, and each repeat clicks a
    // focused button: the first asks, one past the gap would clear.
    expect(fireEvent.keyDown(oxygen(), { key: "Enter", repeat: true })).toBe(false);
    // The first press is the browser's to turn into a click.
    expect(fireEvent.keyDown(oxygen(), { key: "Enter" })).toBe(true);
    expect(record).not.toHaveBeenCalled();
  });

  it("spends the ask when the local write settles", async () => {
    const envelope = savedCopy();
    envelope.snapshot.checklist = {
      items: [
        {
          id: "oxygen",
          label: "Emergency oxygen kit aboard",
          check: {
            state: "checked",
            occurredAt: "2026-08-01T12:10:00.000Z",
            recordedByName: "Dana Divemaster",
            note: null,
          },
        },
      ],
    };
    const found = offlineTripView(envelope, "departure");
    if (!found) throw new Error("the fixture carries a manifest");
    const tripControls = controls();
    const { rerender } = render(<OfflineChecklist view={found} controls={tripControls} />);
    const oxygen = screen.getByRole("button", { name: /Emergency oxygen kit aboard/ });

    fireEvent.click(oxygen);
    await pause();
    expect(oxygen).toHaveTextContent("Tap again to clear");
    rerender(
      <OfflineChecklist view={found} controls={{ ...tripControls, busyChecklistItem: "oxygen" }} />,
    );
    rerender(<OfflineChecklist view={found} controls={tripControls} />);
    expect(oxygen).not.toHaveTextContent("Tap again to clear");

    fireEvent.click(oxygen);
    await pause();
    expect(oxygen).toHaveTextContent("Tap again to clear");
    expect(tripControls.recordChecklistCheck).not.toHaveBeenCalled();
  });

  it("names two taps to a screen reader on a checked item", () => {
    const { oxygen } = setup();
    expect(oxygen()).toHaveAccessibleName(/press twice to clear/);
  });
});

describe("OfflineChecklist: what each row says and allows", () => {
  function checklistView() {
    const envelope = savedCopy();
    envelope.snapshot.checklist = {
      items: [
        {
          id: "oxygen",
          label: "Emergency oxygen kit aboard",
          check: {
            state: "checked",
            occurredAt: "2026-08-01T12:10:00.000Z",
            recordedByName: "Dana Divemaster",
            note: null,
          },
        },
        { id: "radio", label: "Radio check done" },
      ],
    };
    const found = offlineTripView(envelope, "departure");
    if (!found) throw new Error("the fixture carries a manifest");
    return found;
  }
  const oxygen = () => screen.getByRole("button", { name: /Emergency oxygen kit aboard/ });
  const radio = () => screen.getByRole("button", { name: /Radio check done/ });

  function markOf(variant: "checked" | "unchecked") {
    const { container, unmount } = render(<StatusMark variant={variant} size="md" />);
    const html = container.innerHTML;
    unmount();
    return html;
  }

  it("draws a checked mark on a checked item and an empty one on an open item", () => {
    const checked = markOf("checked");
    const unchecked = markOf("unchecked");
    render(<OfflineChecklist view={checklistView()} controls={controls()} />);
    expect(oxygen().querySelector("svg")?.outerHTML).toBe(checked);
    expect(radio().querySelector("svg")?.outerHTML).toBe(unchecked);
  });

  it("names an open item as one press to check", () => {
    render(<OfflineChecklist view={checklistView()} controls={controls()} />);
    expect(radio()).toHaveAccessibleName(/Not checked — press to mark checked/);
    expect(oxygen()).toHaveAccessibleName(/Checked — press twice to clear/);
  });

  it("announces nothing until a clear is asked, and no refusal when none came back", () => {
    render(<OfflineChecklist view={checklistView()} controls={controls()} />);
    const statuses = screen.getAllByRole("status");
    // One announcer per row; no refusal block.
    expect(statuses).toHaveLength(2);
    for (const status of statuses) expect(status).toHaveTextContent("");
  });

  it("locks every row on an expired copy", () => {
    const found = checklistView();
    found.expired = true;
    render(<OfflineChecklist view={found} controls={controls()} />);
    expect(oxygen()).toBeDisabled();
    expect(radio()).toBeDisabled();
  });

  it("locks only the row that is saving", () => {
    render(
      <OfflineChecklist
        view={checklistView()}
        controls={{ ...controls(), busyChecklistItem: "radio" }}
      />,
    );
    expect(radio()).toBeDisabled();
    expect(oxygen()).toBeEnabled();
  });

  it("stops asking once the second tap clears", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      const tripControls = controls();
      render(<OfflineChecklist view={checklistView()} controls={tripControls} />);
      fireEvent.click(oxygen());
      await act(() => vi.advanceTimersByTimeAsync(CLEAR_CONFIRM_MIN_GAP_MS));
      fireEvent.click(oxygen());
      expect(tripControls.recordChecklistCheck).toHaveBeenCalledExactlyOnceWith(
        "oxygen",
        "cleared",
      );
      expect(oxygen()).not.toHaveTextContent("Tap again to clear");
    } finally {
      vi.useRealTimers();
    }
  });
});
