// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { staffTranslator } from "@/i18n/staff-messages";
import type { OfflineRollCallEvent } from "@/lib/boarding/offline-manifests";
import { ReviewObservation } from "./ReviewObservation";
import { controls, savedCopy } from "./section-fixtures.test-support";

const staff = staffTranslator("en-US");

const store = vi.hoisted(() => ({
  prepareOfflineRollCallConfirmation: vi.fn(),
  releaseOfflineRollCallConfirmation: vi.fn(),
  completeOfflineRollCallConfirmation: vi.fn(),
  discardOfflineRollCallReview: vi.fn(),
  loadOfflineManifest: vi.fn(),
}));
vi.mock("@/features/boarding/offline", () => store);
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

function observation(): OfflineRollCallEvent {
  return {
    clientEventId: "old-observation",
    snapshotId: "old-snapshot",
    snapshotSavedAt: "2026-08-01T12:00:00Z",
    tripId: "trip-1",
    bookingId: "b-priya",
    checkpoint: "departure",
    status: "not_boarded",
    occurredAt: "2026-08-01T13:00:00Z",
    syncStatus: "pending",
    reviewRequired: true,
    rollCallWitness: "original-proof",
    meetingDay: 0,
  };
}

it("directs a held crew observation to the current live crew count", async () => {
  const saved = savedCopy();
  const event = { ...observation(), bookingId: undefined, crewPersonId: "crew-dana" };
  vi.stubGlobal(
    "fetch",
    vi
      .fn()
      .mockResolvedValue(
        new Response(JSON.stringify({ current: saved.snapshot }), { status: 200 }),
      ),
  );
  render(
    <ReviewObservation
      event={event}
      controls={{
        ...controls(),
        reviewTenant: async () => ({ shopSlug: "blue-mantis", round: 1 }),
        onReviewEnvelope: vi.fn(),
      }}
    />,
  );
  fireEvent.click(
    screen.getByRole("button", { name: staff("shared.offlineManifest.single.reviewLoad") }),
  );
  expect(await screen.findByText(/Dana Divemaster/)).toBeInTheDocument();
  expect(
    screen.getByRole("link", { name: staff("shared.offlineManifest.single.reviewCrewLink") }),
  ).toHaveAttribute("href", "/shop/blue-mantis/trips/trip-1/manifest?checkpoint=departure");
});

it("requires an explicit choice and matches the new live receipt before resolving the original", async () => {
  const envelope = savedCopy();
  envelope.events = [observation()];
  const current = {
    ...envelope.snapshot,
    rollCallMeetingDay: 0,
    rollCallWitnesses: { "seat:b-priya:departure": "proof" },
  };
  const context = { snapshotId: current.snapshotId, meetingDay: 0, witness: "proof" };
  const fetcher = vi
    .fn()
    .mockResolvedValueOnce(
      new Response(JSON.stringify({ name: "Priya Shah", sameAssignment: true }), { status: 200 }),
    )
    .mockResolvedValueOnce(new Response(JSON.stringify({ current }), { status: 200 }))
    .mockResolvedValueOnce(
      new Response(JSON.stringify({ status: "applied", confirmationId: "confirmation-1" }), {
        status: 200,
      }),
    );
  vi.stubGlobal("fetch", fetcher);
  store.prepareOfflineRollCallConfirmation.mockResolvedValue({
    confirmationId: "confirmation-1",
    context,
  });
  store.loadOfflineManifest.mockResolvedValue(envelope);
  store.completeOfflineRollCallConfirmation.mockResolvedValue(envelope);
  const onReviewEnvelope = vi.fn();
  render(
    <ReviewObservation
      event={observation()}
      controls={{
        ...controls(),
        reviewTenant: async () => ({ shopSlug: "blue-mantis", round: 1 }),
        onReviewEnvelope,
      }}
    />,
  );
  fireEvent.click(
    screen.getByRole("button", { name: staff("shared.offlineManifest.single.reviewLoad") }),
  );
  await screen.findByText(/This seat is now Priya Shah/);
  expect(
    screen.getByRole("button", { name: staff("shared.offlineManifest.single.reviewConfirm") }),
  ).toBeDisabled();
  fireEvent.click(screen.getByLabelText("Boarded"));
  fireEvent.click(
    screen.getByRole("button", { name: staff("shared.offlineManifest.single.reviewConfirm") }),
  );
  await waitFor(() =>
    expect(store.completeOfflineRollCallConfirmation).toHaveBeenCalledWith({
      tripId: "trip-1",
      eventId: "old-observation",
      confirmationId: "confirmation-1",
      shopSlug: "blue-mantis",
      tenantRound: 1,
    }),
  );
  expect(JSON.parse(fetcher.mock.calls[2][1].body)).toMatchObject({
    status: "boarded",
    confirmationId: "confirmation-1",
    confirmed: true,
    originalWitness: "original-proof",
    originalSnapshotId: "old-snapshot",
    originalMeetingDay: 0,
    ...context,
  });
  expect(onReviewEnvelope).toHaveBeenCalled();
});

it("does not resolve a review when the receipt does not match", async () => {
  const envelope = savedCopy();
  const current = {
    ...envelope.snapshot,
    rollCallMeetingDay: 0,
    rollCallWitnesses: { "seat:b-priya:departure": "proof" },
  };
  vi.stubGlobal(
    "fetch",
    vi
      .fn()
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ name: "Priya Shah", sameAssignment: true }), { status: 200 }),
      )
      .mockResolvedValueOnce(new Response(JSON.stringify({ current }), { status: 200 }))
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ status: "applied", confirmationId: "other" }), {
          status: 200,
        }),
      ),
  );
  store.prepareOfflineRollCallConfirmation.mockResolvedValue({
    confirmationId: "confirmation-1",
    context: { snapshotId: current.snapshotId, meetingDay: 0, witness: "proof" },
  });
  store.loadOfflineManifest.mockResolvedValue(envelope);
  render(
    <ReviewObservation
      event={observation()}
      controls={{
        ...controls(),
        reviewTenant: async () => ({ shopSlug: "blue-mantis", round: 1 }),
        onReviewEnvelope: vi.fn(),
      }}
    />,
  );
  fireEvent.click(
    screen.getByRole("button", { name: staff("shared.offlineManifest.single.reviewLoad") }),
  );
  await screen.findByText(/This seat is now Priya Shah/);
  fireEvent.click(screen.getByLabelText("Boarded"));
  fireEvent.click(
    screen.getByRole("button", { name: staff("shared.offlineManifest.single.reviewConfirm") }),
  );
  await screen.findByRole("alert");
  expect(store.completeOfflineRollCallConfirmation).not.toHaveBeenCalled();
  expect(store.releaseOfflineRollCallConfirmation).not.toHaveBeenCalled();
});

it("releases only an exact durable no-write refusal so the observation can be reviewed or discarded", async () => {
  const envelope = savedCopy();
  const current = {
    ...envelope.snapshot,
    rollCallMeetingDay: 0,
    rollCallWitnesses: { "seat:b-priya:departure": "proof" },
  };
  vi.stubGlobal(
    "fetch",
    vi
      .fn()
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ name: "Priya Shah", sameAssignment: true }), { status: 200 }),
      )
      .mockResolvedValueOnce(new Response(JSON.stringify({ current }), { status: 200 }))
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            error: "review_required",
            status: "not_applied",
            confirmationId: "confirmation-1",
          }),
          { status: 409 },
        ),
      ),
  );
  store.prepareOfflineRollCallConfirmation.mockResolvedValue({
    confirmationId: "confirmation-1",
    context: { snapshotId: current.snapshotId, meetingDay: 0, witness: "proof" },
  });
  store.loadOfflineManifest.mockResolvedValue(envelope);
  store.releaseOfflineRollCallConfirmation.mockResolvedValue(envelope);
  render(
    <ReviewObservation
      event={observation()}
      controls={{
        ...controls(),
        reviewTenant: async () => ({ shopSlug: "blue-mantis", round: 1 }),
        onReviewEnvelope: vi.fn(),
      }}
    />,
  );
  fireEvent.click(
    screen.getByRole("button", { name: staff("shared.offlineManifest.single.reviewLoad") }),
  );
  await screen.findByText(/This seat is now Priya Shah/);
  fireEvent.click(screen.getByLabelText("Boarded"));
  fireEvent.click(
    screen.getByRole("button", { name: staff("shared.offlineManifest.single.reviewConfirm") }),
  );
  await waitFor(() =>
    expect(store.releaseOfflineRollCallConfirmation).toHaveBeenCalledWith({
      tripId: "trip-1",
      eventId: "old-observation",
      confirmationId: "confirmation-1",
      shopSlug: "blue-mantis",
      tenantRound: 1,
    }),
  );
  expect(store.completeOfflineRollCallConfirmation).not.toHaveBeenCalled();
  expect(
    screen.getByRole("button", { name: staff("shared.offlineManifest.single.reviewDiscard") }),
  ).toBeVisible();
});

it("retries the exact earlier confirmation even when the subject is no longer on the current roster", async () => {
  const envelope = savedCopy();
  const event = observation();
  const context = { snapshotId: "previous-snapshot", meetingDay: 0, witness: "previous-proof" };
  event.reviewConfirmation = { clientEventId: "confirmation-1", status: "boarded", context };
  const fetcher = vi.fn().mockResolvedValueOnce(
    new Response(JSON.stringify({ status: "duplicate", confirmationId: "confirmation-1" }), {
      status: 200,
    }),
  );
  vi.stubGlobal("fetch", fetcher);
  store.completeOfflineRollCallConfirmation.mockResolvedValue(envelope);
  render(
    <ReviewObservation
      event={event}
      controls={{
        ...controls(),
        reviewTenant: async () => ({ shopSlug: "blue-mantis", round: 1 }),
        onReviewEnvelope: vi.fn(),
      }}
    />,
  );
  fireEvent.click(screen.getByRole("button", { name: "Try again" }));
  await waitFor(() => expect(store.completeOfflineRollCallConfirmation).toHaveBeenCalled());
  expect(JSON.parse(fetcher.mock.calls[0][1].body)).toMatchObject({
    confirmationId: "confirmation-1",
    ...context,
  });
  expect(store.prepareOfflineRollCallConfirmation).not.toHaveBeenCalled();
});

it("requires a second deliberate action before discarding an unresolved observation", async () => {
  const envelope = savedCopy();
  const onReviewEnvelope = vi.fn();
  store.discardOfflineRollCallReview.mockResolvedValue(envelope);
  render(
    <ReviewObservation
      event={observation()}
      controls={{
        ...controls(),
        reviewTenant: async () => ({ shopSlug: "blue-mantis", round: 1 }),
        onReviewEnvelope,
      }}
    />,
  );
  fireEvent.click(
    screen.getByRole("button", { name: staff("shared.offlineManifest.single.reviewDiscard") }),
  );
  expect(store.discardOfflineRollCallReview).not.toHaveBeenCalled();
  fireEvent.click(
    screen.getByRole("button", {
      name: staff("shared.offlineManifest.single.reviewDiscardConfirm"),
    }),
  );
  await waitFor(() =>
    expect(store.discardOfflineRollCallReview).toHaveBeenCalledWith(
      "trip-1",
      "old-observation",
      "blue-mantis",
      1,
    ),
  );
  expect(onReviewEnvelope).toHaveBeenCalledWith(envelope);
  await waitFor(() =>
    expect(
      screen.getByRole("button", {
        name: staff("shared.offlineManifest.single.reviewDiscardConfirm"),
      }),
    ).toBeEnabled(),
  );
});

it("shows the witnessed original person's current name separately from the current roster", async () => {
  const envelope = savedCopy();
  const event = observation();
  event.rollCallWitness = "original-proof";
  event.meetingDay = 0;
  const current = {
    ...envelope.snapshot,
    rollCallMeetingDay: 0,
    rollCallWitnesses: { "seat:b-priya:departure": "current-proof" },
  };
  const fetcher = vi
    .fn()
    .mockResolvedValueOnce(
      new Response(JSON.stringify({ name: "Original Person", sameAssignment: true }), {
        status: 200,
      }),
    )
    .mockResolvedValueOnce(new Response(JSON.stringify({ current }), { status: 200 }));
  vi.stubGlobal("fetch", fetcher);
  render(
    <ReviewObservation
      event={event}
      controls={{
        ...controls(),
        reviewTenant: async () => ({ shopSlug: "blue-mantis", round: 1 }),
        onReviewEnvelope: vi.fn(),
      }}
    />,
  );
  fireEvent.click(
    screen.getByRole("button", { name: staff("shared.offlineManifest.single.reviewLoad") }),
  );
  expect(await screen.findByText("Now booked as Original Person.")).toBeVisible();
  expect(screen.getByText(/This seat is now Priya Shah/)).toBeVisible();
  expect(JSON.parse(fetcher.mock.calls[0][1].body)).toMatchObject({
    snapshotId: "old-snapshot",
    bookingId: "b-priya",
    witness: "original-proof",
    meetingDay: 0,
  });
});

it("keeps a reassigned or unidentifiable original observation unresolved", async () => {
  const envelope = savedCopy();
  const event = observation();
  event.rollCallWitness = "original-proof";
  event.meetingDay = 0;
  const current = {
    ...envelope.snapshot,
    rollCallMeetingDay: 0,
    rollCallWitnesses: { "seat:b-priya:departure": "current-proof" },
  };
  const fetcher = vi
    .fn()
    .mockResolvedValueOnce(
      new Response(JSON.stringify({ name: "Original Person", sameAssignment: false }), {
        status: 200,
      }),
    )
    .mockResolvedValueOnce(new Response(JSON.stringify({ current }), { status: 200 }));
  vi.stubGlobal("fetch", fetcher);
  render(
    <ReviewObservation
      event={event}
      controls={{
        ...controls(),
        reviewTenant: async () => ({ shopSlug: "blue-mantis", round: 1 }),
        onReviewEnvelope: vi.fn(),
      }}
    />,
  );
  fireEvent.click(
    screen.getByRole("button", { name: staff("shared.offlineManifest.single.reviewLoad") }),
  );
  await screen.findByText("Now booked as Original Person.");
  expect(
    screen.queryByRole("button", { name: staff("shared.offlineManifest.single.reviewConfirm") }),
  ).toBeNull();
  expect(store.prepareOfflineRollCallConfirmation).not.toHaveBeenCalled();
  expect(store.completeOfflineRollCallConfirmation).not.toHaveBeenCalled();
});

it("does not display a delayed identity response after the verified tenant changes", async () => {
  const event = observation();
  let tenantCurrent = true;
  let answer: ((response: Response) => void) | undefined;
  vi.stubGlobal(
    "fetch",
    vi.fn(
      () =>
        new Promise<Response>((resolve) => {
          answer = resolve;
        }),
    ),
  );
  render(
    <ReviewObservation
      event={event}
      controls={{
        ...controls(),
        reviewTenant: async () => ({ shopSlug: tenantCurrent ? "blue-mantis" : "reef", round: 1 }),
        onReviewEnvelope: vi.fn(),
      }}
    />,
  );
  fireEvent.click(
    screen.getByRole("button", { name: staff("shared.offlineManifest.single.reviewLoad") }),
  );
  await waitFor(() => expect(answer).toBeDefined());
  tenantCurrent = false;
  answer?.(
    new Response(JSON.stringify({ name: "Original Person", sameAssignment: true }), {
      status: 200,
    }),
  );
  await screen.findByRole("alert");
  expect(screen.queryByText("Now booked as Original Person.")).toBeNull();
});
