// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { OfflineTripControls } from "@/features/boarding/manifest-deck/controls";
import { staffTranslator } from "@/i18n/staff-messages";
import type {
  OfflineManifestPayload,
  OfflineRollCallEvent,
} from "@/lib/boarding/offline-manifests";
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
  vi.resetAllMocks();
});

const TENANT = { shopSlug: "blue-mantis", round: 1 };
const CONTEXT = { snapshotId: "snap-trip-1", meetingDay: 0, witness: "proof" };
const RETAINED = { retained: true };
const COMPLETED = { completed: true };
const RELEASED = { released: true };

function observation(
  checkpoint: OfflineRollCallEvent["checkpoint"] = "departure",
): OfflineRollCallEvent {
  return {
    clientEventId: "old-observation",
    snapshotId: "old-snapshot",
    snapshotSavedAt: "2026-08-01T12:00:00Z",
    tripId: "trip-1",
    bookingId: "b-priya",
    checkpoint,
    status: "not_boarded",
    occurredAt: "2026-08-01T13:00:00Z",
    syncStatus: "pending",
    reviewRequired: true,
    rollCallWitness: "original-proof",
    meetingDay: 0,
  };
}

function roster(
  change: (current: OfflineManifestPayload) => void = () => {},
  checkpoint: OfflineRollCallEvent["checkpoint"] = "departure",
) {
  const current: OfflineManifestPayload = {
    ...savedCopy().snapshot,
    rollCallMeetingDay: 0,
    rollCallWitnesses: { [`seat:b-priya:${checkpoint}`]: "proof" },
  };
  current.manifests[0].checkpoint = checkpoint;
  change(current);
  return current;
}

type Answer = { status: number; body: unknown };
const json = ({ status, body }: Answer) => new Response(JSON.stringify(body), { status });

/** Answers each route the review reads or writes; a route left out answers 500. */
function routes({
  identity = { status: 200, body: { name: "Priya Shah", sameAssignment: true } },
  current = { status: 200, body: { current: roster() } },
  receipt = { status: 200, body: { status: "applied", confirmationId: "confirmation-1" } },
}: {
  identity?: Answer;
  current?: Answer;
  receipt?: Answer | Promise<Answer>;
} = {}) {
  const fetcher = vi.fn(async (url: string, init?: RequestInit) => {
    if (url.includes("/identity")) return json(identity);
    if (init?.method === "POST") return json(await receipt);
    return json(current);
  });
  vi.stubGlobal("fetch", fetcher);
  store.prepareOfflineRollCallConfirmation.mockResolvedValue({
    confirmationId: "confirmation-1",
    context: CONTEXT,
  });
  store.loadOfflineManifest.mockResolvedValue(RETAINED);
  store.completeOfflineRollCallConfirmation.mockResolvedValue(COMPLETED);
  store.releaseOfflineRollCallConfirmation.mockResolvedValue(RELEASED);
  store.discardOfflineRollCallReview.mockResolvedValue(RETAINED);
  return fetcher;
}

function review(event = observation(), tenant: () => Promise<typeof TENANT> = async () => TENANT) {
  const ctx = {
    ...controls(),
    reviewTenant: vi.fn(tenant),
    onReviewEnvelope: vi.fn<NonNullable<OfflineTripControls["onReviewEnvelope"]>>(),
  };
  render(<ReviewObservation event={event} controls={ctx} />);
  return ctx;
}

const load = () =>
  fireEvent.click(
    screen.getByRole("button", { name: staff("shared.offlineManifest.single.reviewLoad") }),
  );
const save = () =>
  fireEvent.click(
    screen.getByRole("button", { name: staff("shared.offlineManifest.single.reviewConfirm") }),
  );

async function chooseAboard() {
  load();
  await screen.findByText(/This seat is now Priya Shah/);
  fireEvent.click(screen.getByLabelText("Boarded"));
}

describe("a review with nowhere to send it", () => {
  it.each([
    ["no verified tenant", { onReviewEnvelope: vi.fn() }],
    ["no way to keep the result", { reviewTenant: async () => TENANT }],
  ])("draws nothing with %s", (_, extra) => {
    const { container } = render(
      <ReviewObservation event={observation()} controls={{ ...controls(), ...extra }} />,
    );
    expect(container).toBeEmptyDOMElement();
  });
});

describe("reading the current roster", () => {
  it("holds the button while it reads and frees it after", async () => {
    let answer: (value: Response) => void = () => {};
    vi.stubGlobal(
      "fetch",
      vi.fn(() => new Promise<Response>((resolve) => (answer = resolve))),
    );
    review();
    expect(screen.queryByRole("alert")).toBeNull();
    load();
    await waitFor(() =>
      expect(
        screen.getByRole("button", { name: staff("shared.offlineManifest.single.reviewLoad") }),
      ).toBeDisabled(),
    );
    await act(async () => answer(new Response("{}", { status: 500 })));
    expect(
      screen.getByRole("button", { name: staff("shared.offlineManifest.single.reviewLoad") }),
    ).toBeEnabled();
    expect(screen.getByRole("alert")).toBeVisible();
  });

  it("reads nothing when the tenant cannot be verified", async () => {
    const fetcher = routes();
    review(observation(), () => Promise.reject(new Error("no verified tenant")));
    load();
    expect(await screen.findByRole("alert")).toBeVisible();
    expect(fetcher).not.toHaveBeenCalled();
  });

  it("clears an earlier failure and an earlier identity on the next read", async () => {
    routes({ identity: { status: 500, body: {} } });
    review();
    load();
    expect(await screen.findByRole("alert")).toBeVisible();
    routes();
    load();
    await screen.findByText(/This seat is now Priya Shah/);
    expect(screen.queryByRole("alert")).toBeNull();
    routes({ identity: { status: 200, body: { name: null, sameAssignment: false } } });
    load();
    await waitFor(() => expect(screen.queryByText(/This seat is now Priya Shah/)).toBeNull());
    expect(
      screen.queryByText(
        controls().t("shared.offlineManifest.single.reviewOriginalNameOnline", {
          name: "Priya Shah",
        }),
      ),
    ).toBeNull();
    expect(
      screen.queryByRole("button", { name: staff("shared.offlineManifest.single.reviewConfirm") }),
    ).toBeNull();
  });

  it.each([
    [
      "the seat is someone else's now",
      { identity: { status: 200, body: { name: "Ana", sameAssignment: false } } },
    ],
    [
      "the person left the roster",
      { current: { status: 200, body: { current: roster((c) => (c.manifests[0].divers = [])) } } },
    ],
    [
      "the roster has no snapshot",
      {
        current: {
          status: 200,
          body: { current: roster((c) => (c.snapshotId = undefined)) },
        },
      },
    ],
    [
      "the roster has no meeting day",
      {
        current: {
          status: 200,
          body: { current: roster((c) => (c.rollCallMeetingDay = undefined)) },
        },
      },
    ],
    [
      "the seat has no witness",
      { current: { status: 200, body: { current: roster((c) => (c.rollCallWitnesses = {})) } } },
    ],
  ])("offers no live mark when %s", async (_, answers) => {
    routes(answers);
    review();
    load();
    expect(
      await screen.findByText(controls().t("shared.offlineManifest.single.reviewNoMatch")),
    ).toBeVisible();
    expect(
      screen.queryByRole("button", { name: staff("shared.offlineManifest.single.reviewConfirm") }),
    ).toBeNull();
  });
});

describe("choosing the live mark", () => {
  it("names a missing diver ashore at the dock and not back aboard after a dive", async () => {
    routes({ current: { status: 200, body: { current: roster(undefined, "after_dive_1") } } });
    review(observation("after_dive_1"));
    load();
    await screen.findByText(/This seat is now Priya Shah/);
    const t = controls().t;
    expect(
      screen.getByLabelText(t("shared.offlineManifest.single.notBackAboardActive")),
    ).toBeVisible();
    expect(screen.queryByLabelText(t("shared.presence.notBoarded"))).toBeNull();
    cleanup();
    routes();
    review();
    load();
    await screen.findByText(/This seat is now Priya Shah/);
    expect(screen.getByLabelText(t("shared.presence.notBoarded"))).toBeVisible();
  });

  it("checks only the mark chosen and sends it", async () => {
    const fetcher = routes();
    review();
    await chooseAboard();
    const t = controls().t;
    expect(screen.getByLabelText("Boarded")).toBeChecked();
    expect(screen.getByLabelText(t("shared.presence.notBoarded"))).not.toBeChecked();
    fireEvent.click(screen.getByLabelText(t("shared.presence.notBoarded")));
    expect(screen.getByLabelText("Boarded")).not.toBeChecked();
    expect(screen.getByLabelText(t("shared.presence.notBoarded"))).toBeChecked();
    save();
    await waitFor(() => expect(store.completeOfflineRollCallConfirmation).toHaveBeenCalled());
    expect(store.prepareOfflineRollCallConfirmation).toHaveBeenCalledWith({
      tripId: "trip-1",
      eventId: "old-observation",
      status: "not_boarded",
      shopSlug: "blue-mantis",
      tenantRound: 1,
      context: CONTEXT,
    });
    const post = fetcher.mock.calls.find(
      ([url, init]) => init?.method === "POST" && !url.includes("/identity"),
    );
    expect(JSON.parse(String(post?.[1]?.body))).toMatchObject({ status: "not_boarded" });
  });
});

describe("sending the live mark", () => {
  it("keeps the retained copy, then the resolved one, and holds the button meanwhile", async () => {
    let answer: (value: Answer) => void = () => {};
    routes({ receipt: new Promise<Answer>((resolve) => (answer = resolve)) });
    const ctx = review();
    await chooseAboard();
    save();
    await waitFor(() => expect(ctx.onReviewEnvelope).toHaveBeenCalledWith(RETAINED));
    expect(
      screen.getByRole("button", { name: staff("shared.offlineManifest.single.reviewConfirm") }),
    ).toBeDisabled();
    await act(async () =>
      answer({ status: 200, body: { status: "applied", confirmationId: "confirmation-1" } }),
    );
    expect(ctx.onReviewEnvelope.mock.calls).toEqual([[RETAINED], [COMPLETED]]);
    expect(screen.queryByRole("alert")).toBeNull();
    expect(
      screen.getByRole("button", { name: staff("shared.offlineManifest.single.reviewConfirm") }),
    ).toBeEnabled();
  });

  it("keeps nothing when the store holds no retained copy", async () => {
    routes();
    store.loadOfflineManifest.mockResolvedValue(undefined);
    const ctx = review();
    await chooseAboard();
    save();
    await waitFor(() => expect(store.completeOfflineRollCallConfirmation).toHaveBeenCalled());
    expect(ctx.onReviewEnvelope.mock.calls).toEqual([[COMPLETED]]);
  });

  it.each([
    ["the verified tenant is gone", () => Promise.reject(new Error("no verified tenant"))],
    ["another shop is now signed in", async () => ({ shopSlug: "other-shop", round: 1 })],
  ])("sends nothing when %s", async (_, tenant) => {
    const fetcher = routes();
    let calls = 0;
    // The read asks three times: before it starts and after each answer.
    review(observation(), async () => (calls++ < 3 ? TENANT : tenant()));
    await chooseAboard();
    save();
    expect(await screen.findByRole("alert")).toBeVisible();
    expect(store.prepareOfflineRollCallConfirmation).not.toHaveBeenCalled();
    expect(
      fetcher.mock.calls.some(
        ([url, init]) => init?.method === "POST" && !url.includes("/identity"),
      ),
    ).toBe(false);
  });

  it.each([
    [
      "a refusal naming another confirmation",
      { status: 409, body: { status: "not_applied", confirmationId: "other" } },
    ],
    [
      "a conflict that is not a refusal",
      { status: 409, body: { status: "applied", confirmationId: "confirmation-1" } },
    ],
    [
      "a refusal word without the conflict",
      { status: 200, body: { status: "not_applied", confirmationId: "confirmation-1" } },
    ],
    [
      "an applied word on a failed answer",
      { status: 500, body: { status: "applied", confirmationId: "confirmation-1" } },
    ],
    ["an empty answer", { status: 200, body: null }],
  ])("neither resolves nor releases on %s", async (_, receipt) => {
    routes({ receipt });
    review();
    await chooseAboard();
    save();
    expect(await screen.findByRole("alert")).toBeVisible();
    expect(store.completeOfflineRollCallConfirmation).not.toHaveBeenCalled();
    expect(store.releaseOfflineRollCallConfirmation).not.toHaveBeenCalled();
    expect(screen.getByLabelText("Boarded")).toBeChecked();
    expect(
      screen.getByRole("button", { name: staff("shared.offlineManifest.single.reviewConfirm") }),
    ).toBeEnabled();
  });

  it("starts the review over after an exact refusal", async () => {
    routes({
      receipt: { status: 409, body: { status: "not_applied", confirmationId: "confirmation-1" } },
    });
    const ctx = review();
    await chooseAboard();
    save();
    await waitFor(() => expect(ctx.onReviewEnvelope).toHaveBeenCalledWith(RELEASED));
    expect(await screen.findByRole("alert")).toBeVisible();
    expect(screen.queryByText(/This seat is now Priya Shah/)).toBeNull();
    expect(
      screen.queryByRole("button", { name: staff("shared.offlineManifest.single.reviewConfirm") }),
    ).toBeNull();
    expect(
      screen.queryByText(controls().t("shared.offlineManifest.single.reviewNoMatch")),
    ).toBeNull();
    expect(
      screen.queryByText(
        controls().t("shared.offlineManifest.single.reviewOriginalNameOnline", {
          name: "Priya Shah",
        }),
      ),
    ).toBeNull();
    routes();
    load();
    await screen.findByText(/This seat is now Priya Shah/);
    expect(screen.getByLabelText("Boarded")).not.toBeChecked();
    expect(
      screen.getByRole("button", { name: staff("shared.offlineManifest.single.reviewConfirm") }),
    ).toBeDisabled();
  });
});

describe("retrying an earlier confirmation", () => {
  function earlier() {
    const event = observation();
    event.reviewConfirmation = {
      clientEventId: "confirmation-1",
      status: "boarded",
      context: CONTEXT,
    };
    return event;
  }

  it("holds the button while it sends and offers no new choice or delete", async () => {
    let answer: (value: Answer) => void = () => {};
    routes({ receipt: new Promise<Answer>((resolve) => (answer = resolve)) });
    review(earlier());
    expect(
      screen.queryByRole("button", { name: staff("shared.offlineManifest.single.reviewDiscard") }),
    ).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    await waitFor(() => expect(screen.getByRole("button", { name: "Try again" })).toBeDisabled());
    await act(async () => answer({ status: 500, body: {} }));
    expect(screen.getByRole("button", { name: "Try again" })).toBeEnabled();
    expect(screen.getByRole("alert")).toBeVisible();
  });

  it("offers no fresh choice even on a matching roster", async () => {
    routes();
    review(earlier());
    load();
    await screen.findByText(/This seat is now Priya Shah/);
    expect(screen.queryByLabelText("Boarded")).toBeNull();
    expect(
      screen.queryByRole("button", { name: staff("shared.offlineManifest.single.reviewConfirm") }),
    ).toBeNull();
  });
});

describe("deleting the held observation", () => {
  it("deletes nothing when the tenant cannot be verified", async () => {
    routes();
    const ctx = review(observation(), () => Promise.reject(new Error("no verified tenant")));
    fireEvent.click(
      screen.getByRole("button", { name: staff("shared.offlineManifest.single.reviewDiscard") }),
    );
    fireEvent.click(
      screen.getByRole("button", {
        name: staff("shared.offlineManifest.single.reviewDiscardConfirm"),
      }),
    );
    expect(await screen.findByRole("alert")).toBeVisible();
    expect(store.discardOfflineRollCallReview).not.toHaveBeenCalled();
    expect(ctx.onReviewEnvelope).not.toHaveBeenCalled();
  });

  it("holds the button while it deletes and says when the store refuses", async () => {
    let refuse: (reason: Error) => void = () => {};
    routes();
    store.discardOfflineRollCallReview.mockImplementation(
      () => new Promise((_, reject) => (refuse = reject)),
    );
    review();
    fireEvent.click(
      screen.getByRole("button", { name: staff("shared.offlineManifest.single.reviewDiscard") }),
    );
    fireEvent.click(
      screen.getByRole("button", {
        name: staff("shared.offlineManifest.single.reviewDiscardConfirm"),
      }),
    );
    await waitFor(() =>
      expect(
        screen.getByRole("button", {
          name: staff("shared.offlineManifest.single.reviewDiscardConfirm"),
        }),
      ).toBeDisabled(),
    );
    await act(async () => refuse(new Error("locked")));
    expect(screen.getByRole("alert")).toBeVisible();
    expect(
      screen.getByRole("button", {
        name: staff("shared.offlineManifest.single.reviewDiscardConfirm"),
      }),
    ).toBeEnabled();
  });
});

describe("a later attempt after a failure", () => {
  it("forgets the earlier identity when the next read fails, and offers no mark on the old roster", async () => {
    routes();
    review();
    load();
    await screen.findByText(/This seat is now Priya Shah/);
    routes({ identity: { status: 500, body: {} } });
    load();
    expect(await screen.findByRole("alert")).toBeVisible();
    expect(
      screen.queryByText(
        controls().t("shared.offlineManifest.single.reviewOriginalNameOnline", {
          name: "Priya Shah",
        }),
      ),
    ).toBeNull();
    expect(
      screen.queryByRole("button", { name: staff("shared.offlineManifest.single.reviewConfirm") }),
    ).toBeNull();
  });

  it("takes the earlier failure down while the mark is sent again", async () => {
    routes({ receipt: { status: 500, body: {} } });
    review();
    await chooseAboard();
    save();
    expect(await screen.findByRole("alert")).toBeVisible();
    routes({ receipt: new Promise<Answer>(() => {}) });
    save();
    await waitFor(() => expect(screen.queryByRole("alert")).toBeNull());
  });

  it("takes the earlier failure down while the delete is tried again", async () => {
    routes();
    store.discardOfflineRollCallReview.mockRejectedValueOnce(new Error("locked"));
    review();
    fireEvent.click(
      screen.getByRole("button", { name: staff("shared.offlineManifest.single.reviewDiscard") }),
    );
    fireEvent.click(
      screen.getByRole("button", {
        name: staff("shared.offlineManifest.single.reviewDiscardConfirm"),
      }),
    );
    expect(await screen.findByRole("alert")).toBeVisible();
    store.discardOfflineRollCallReview.mockReturnValueOnce(new Promise(() => {}));
    fireEvent.click(
      screen.getByRole("button", {
        name: staff("shared.offlineManifest.single.reviewDiscardConfirm"),
      }),
    );
    await waitFor(() => expect(screen.queryByRole("alert")).toBeNull());
  });
});

it("offers no confirmation until an answer is chosen", async () => {
  routes();
  review();
  load();
  await screen.findByText(/This seat is now Priya Shah/);
  const confirm = screen.getByRole("button", {
    name: staff("shared.offlineManifest.single.reviewConfirm"),
  });
  expect(confirm).toBeDisabled();
  fireEvent.click(screen.getByLabelText("Boarded"));
  expect(confirm).toBeEnabled();
});
