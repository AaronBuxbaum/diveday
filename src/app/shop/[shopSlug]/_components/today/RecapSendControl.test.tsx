// @vitest-environment jsdom
import { act, cleanup, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { renderStaff } from "@/test/staff-intl";
import { RecapSendControl } from "./RecapSendControl";

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.useRealTimers();
});

describe("RecapSendControl", () => {
  it("shows a live countdown to automatic sending and allows immediate manual send", () => {
    renderStaff(
      <RecapSendControl
        sendAction={vi.fn()}
        togglePauseAction={vi.fn()}
        tripId="trip-123"
        autoSendAt="2026-08-16T16:00:00.000Z"
        autoSendAtLabel="Aug 16, 2026, 12:00 PM EDT"
        paused={false}
        nowMs={new Date("2026-08-16T12:00:00.000Z").getTime()}
      />,
    );
    expect(screen.getByText("4h 00m")).toHaveAttribute("title", "Aug 16, 2026, 12:00 PM EDT");
    expect(screen.getByText(/Automatic recap sending begins in/)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Pause automatic sending" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Send recap now" })).toBeEnabled();
  });

  it("shows paused status and unpause button when automatic sending is paused", () => {
    renderStaff(
      <RecapSendControl
        sendAction={vi.fn()}
        togglePauseAction={vi.fn()}
        tripId="trip-123"
        autoSendAt="2026-08-16T16:00:00.000Z"
        paused={true}
        nowMs={new Date("2026-08-16T12:00:00.000Z").getTime()}
      />,
    );
    expect(screen.getByText("Automatic recap sending is paused.")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Unpause automatic sending" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Send recap now" })).toBeEnabled();
  });

  it("shows failed status when automatic sending failed", () => {
    renderStaff(
      <RecapSendControl
        sendAction={vi.fn()}
        togglePauseAction={vi.fn()}
        tripId="trip-123"
        autoSendAt="2026-08-16T16:00:00.000Z"
        paused={false}
        failed={true}
        nowMs={new Date("2026-08-16T16:00:00.000Z").getTime()}
      />,
    );
    expect(screen.getByText("Automatic recap sending failed.")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Send recap now" })).toBeEnabled();
  });

  it("shows due status when autoSendAt has arrived", () => {
    renderStaff(
      <RecapSendControl
        sendAction={vi.fn()}
        togglePauseAction={vi.fn()}
        tripId="trip-123"
        autoSendAt="2026-08-16T16:00:00.000Z"
        paused={false}
        nowMs={new Date("2026-08-16T16:00:00.000Z").getTime()}
      />,
    );
    expect(screen.getByText("Goes out within the hour.")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Pause automatic sending" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Send recap now" })).toBeEnabled();
  });

  it("shows no scheduled return message when autoSendAt is null", () => {
    renderStaff(
      <RecapSendControl
        sendAction={vi.fn()}
        togglePauseAction={vi.fn()}
        tripId="trip-123"
        autoSendAt={null}
        paused={false}
        nowMs={new Date("2026-08-16T12:00:00.000Z").getTime()}
      />,
    );
    expect(
      screen.getByText("No scheduled return time. Recaps will not be sent automatically."),
    ).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /pause/i })).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Send recap now" })).toBeEnabled();
  });

  it("recounts the time left every thirty seconds", () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-08-16T12:00:40.000Z"));
    renderStaff(
      <RecapSendControl
        sendAction={vi.fn()}
        togglePauseAction={vi.fn()}
        tripId="trip-123"
        autoSendAt="2026-08-16T16:00:00.000Z"
        paused={false}
        nowMs={Date.now()}
      />,
    );
    expect(screen.getByText("4h 00m")).toBeInTheDocument();
    act(() => vi.advanceTimersByTime(29_999));
    expect(screen.getByText("4h 00m")).toBeInTheDocument();
    act(() => vi.advanceTimersByTime(1));
    expect(screen.getByText("3h 59m")).toBeInTheDocument();
  });
});
