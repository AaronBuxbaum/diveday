// @vitest-environment jsdom
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, expect, it } from "vitest";
import { MissingRollCallRefusals } from "./MissingRollCallRefusals";
import { controls, view } from "./section-fixtures.test-support";

afterEach(cleanup);

it("says which mark didn't send and keeps the references behind Details", () => {
  const trip = view();
  trip.envelope.events = [
    {
      clientEventId: "mark-review",
      snapshotId: "snap-trip-1",
      snapshotSavedAt: "2026-08-01T12:00:00.000Z",
      tripId: "trip-1",
      bookingId: "removed-booking",
      checkpoint: "after_dive_1",
      meetingDay: 1,
      status: "not_boarded",
      occurredAt: "2026-08-01T13:00:00.000Z",
      syncStatus: "pending",
      reviewRequired: true,
      rejectionReason: "booking_unavailable",
    },
  ];
  render(<MissingRollCallRefusals view={trip} controls={controls()} />);
  expect(screen.getByRole("status")).toHaveTextContent(
    "A diver at After dive 1 didn’t send. Check them on the live list.",
  );
  expect(screen.getByRole("status")).not.toHaveTextContent("removed-booking");
  const details = screen.getByText("Details").closest("details");
  expect(details).toHaveTextContent("Reference removed-booking");
  expect(details).toHaveTextContent("Marked Not back aboard");
  expect(details).toHaveTextContent("Day 2");
  expect(details).toHaveTextContent("Trip reference trip-1");
});

it("shows a refused mark for a person no longer on the roster", () => {
  const trip = view();
  trip.envelope.events = [
    {
      clientEventId: "mark-1",
      snapshotId: "snap-trip-1",
      snapshotSavedAt: "2026-08-01T12:00:00.000Z",
      tripId: "trip-1",
      bookingId: "removed-booking",
      checkpoint: "after_dive_1",
      status: "boarded",
      occurredAt: "2026-08-01T13:00:00.000Z",
      syncStatus: "rejected",
      rejectionReason: "not_bookable",
    },
  ];
  render(<MissingRollCallRefusals view={trip} controls={controls()} />);
  expect(screen.getByRole("status")).toHaveTextContent("A diver at After dive 1 wasn’t accepted");
});

it("identifies a refused mark for a subject still on the roster", () => {
  const trip = view();
  trip.envelope.events = [
    {
      clientEventId: "mark-1",
      snapshotId: "snap-trip-1",
      snapshotSavedAt: "2026-08-01T12:00:00.000Z",
      tripId: "trip-1",
      bookingId: "b-priya",
      checkpoint: "departure",
      status: "boarded",
      occurredAt: "2026-08-01T13:00:00.000Z",
      syncStatus: "rejected",
      rejectionReason: "not_bookable",
    },
  ];
  render(<MissingRollCallRefusals view={trip} controls={controls()} />);
  expect(screen.getByRole("status")).toHaveTextContent(
    "Priya Shah at Before departure wasn’t accepted. Check them on the live list.",
  );
});

it("names the original subject only when the saved copy is the capture snapshot", () => {
  const trip = view();
  trip.envelope.events = [
    {
      clientEventId: "mark-review",
      snapshotId: "snap-trip-1",
      snapshotSavedAt: "2026-08-01T12:00:00.000Z",
      tripId: "trip-1",
      bookingId: "b-priya",
      checkpoint: "departure",
      status: "boarded",
      occurredAt: "2026-08-01T13:00:00.000Z",
      syncStatus: "pending",
      reviewRequired: true,
    },
  ];
  const { rerender } = render(<MissingRollCallRefusals view={trip} controls={controls()} />);
  expect(screen.getByRole("status")).toHaveTextContent("Priya Shah at Before departure");
  expect(screen.getByText("Details").closest("details")).toHaveTextContent("Trip: Two-Tank Reef");
  trip.envelope.snapshot.snapshotId = "different-snapshot";
  rerender(<MissingRollCallRefusals view={trip} controls={controls()} />);
  expect(screen.getByRole("status")).toHaveTextContent("A diver at Before departure");
  const item = screen.getByRole("status").parentElement;
  expect(item).not.toHaveTextContent("Priya Shah");
  expect(item).toHaveTextContent("Trip reference trip-1");
  expect(item).not.toHaveTextContent("Two-Tank Reef");
});

it.each([
  ["crew-dana", "not_boarded", "Dana Divemaster", "Not boarded"],
  ["crew-gone", "cleared", "A crew member", "Withdrawal"],
] as const)("names crew mark %s (%s) as crew", (crewPersonId, status, name, mark) => {
  const trip = view();
  trip.envelope.events = [
    {
      clientEventId: "mark-crew",
      snapshotId: "snap-trip-1",
      snapshotSavedAt: "2026-08-01T12:00:00.000Z",
      tripId: "trip-1",
      crewPersonId,
      checkpoint: "departure",
      status,
      occurredAt: "2026-08-01T13:00:00.000Z",
      syncStatus: "rejected",
      rejectionReason: "not_bookable",
    },
  ];
  render(<MissingRollCallRefusals view={trip} controls={controls()} />);
  expect(screen.getByRole("status")).toHaveTextContent(`${name} at Before departure`);
  const details = screen.getByText("Details").closest("details");
  expect(details).toHaveTextContent(`Reference ${crewPersonId}`);
  expect(details).toHaveTextContent(`Marked ${mark}`);
});
