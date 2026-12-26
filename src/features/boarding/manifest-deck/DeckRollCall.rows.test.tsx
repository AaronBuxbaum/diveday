// @vitest-environment jsdom

import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { TOUCH_REFUSED_ATTRIBUTE, watchRollCallTouches } from "@/components/roll-call-touch-guard";
import {
  controls,
  savedCopy,
  view,
} from "@/features/boarding/offline-manifest/section-fixtures.test-support";
import { rollCallLabelText } from "@/i18n/manifest-labels";
import { staffTranslator } from "@/i18n/staff-messages";
import { rollCallLabel } from "@/lib/boarding/manifests";
import type { OfflineRollCallResult } from "@/lib/boarding/offline-manifest-latest-records";
import type {
  OfflineManifestEnvelope,
  OfflineRollCallEvent,
} from "@/lib/boarding/offline-manifests";
import { openPastTheHold } from "@/test/deck-hold";
import { withSavedEnvelope } from "@/test/saved-roll-call-evidence";
import type { OfflineRecordReceipt, OfflineTripControls } from "./controls";
import { DeckRollCall } from "./DeckRollCall";
import { type OfflineTripView, offlineTripView } from "./trip-view";

const staff = staffTranslator("en-US");

afterEach(cleanup);

const OBSERVED = "2026-08-01T12:05:00.000Z";

function receipt(eventId: string, pending = true): OfflineRecordReceipt {
  return { ok: true, observedAt: OBSERVED, eventId, pending };
}

function deck(current: OfflineTripView = view(), ctx: OfflineTripControls = controls()) {
  const rendered = render(<DeckRollCall view={current} controls={ctx} details={null} />);
  return { ctx, ...rendered };
}

function open(name: string) {
  fireEvent.click(screen.getByRole("button", { name: staff("manifest.deck.find") }));
  openPastTheHold(() => {
    fireEvent.click(screen.getByRole("button", { name }));
  });
}

function statements(ctx: OfflineTripControls) {
  return vi.mocked(ctx.record).mock.calls;
}

function derived(
  checkpoint: "departure" | "after_dive_1",
  change: (copy: OfflineManifestEnvelope) => void,
) {
  const copy = savedCopy();
  copy.snapshot.manifests[0].checkpoint = checkpoint;
  change(copy);
  const found = offlineTripView(withSavedEnvelope(copy), checkpoint);
  if (!found) throw new Error("expected a saved checkpoint");
  return found;
}

const boarded = (at = OBSERVED) => ({
  state: "boarded" as const,
  occurredAt: at,
  recordedByName: "Dana",
});

describe("one tap on the Deck", () => {
  it("says it is saving, holds the deck, and frees both when the device refuses", async () => {
    let settle: (value: false) => void = () => {};
    const ctx = controls();
    ctx.record = vi.fn(() => new Promise<false>((resolve) => (settle = resolve)));
    deck(view(), ctx);
    open("Priya Shah");
    expect(screen.queryByRole("alert")).toBeNull();
    await act(async () =>
      fireEvent.click(screen.getByRole("button", { name: "Record Priya Shah aboard" })),
    );
    const saving = screen.getByRole("button", { name: ctx.t("words.busy.saving") });
    expect(saving).toBeDisabled();
    expect(saving).toHaveAttribute("aria-busy", "true");
    expect(screen.getByRole("button", { name: staff("manifest.deck.find") })).toBeDisabled();
    await act(async () => settle(false));
    const again = screen.getByRole("button", { name: "Record Priya Shah aboard" });
    expect(again).toBeEnabled();
    expect(again).toHaveAttribute("aria-busy", "false");
    expect(screen.getByRole("button", { name: staff("manifest.deck.find") })).toBeEnabled();
    expect(screen.getByRole("alert")).toHaveTextContent(
      ctx.t("shared.offlineManifest.single.record.genericError"),
    );
    expect(screen.getByRole("heading", { name: "Priya Shah" })).toBeVisible();
  });

  it.each([
    ["throws", () => Promise.reject(new Error("quota"))],
    ["confirms nothing", async () => undefined],
  ])("keeps the same person and raises the safety toast when the append %s", async (_, outcome) => {
    const ctx = controls();
    ctx.record = vi.fn(outcome);
    deck(view(), ctx);
    open("Priya Shah");
    await act(async () =>
      fireEvent.click(screen.getByRole("button", { name: "Record Priya Shah aboard" })),
    );
    expect(screen.getByRole("alert")).toHaveTextContent(
      ctx.t("shared.offlineManifest.single.record.genericError"),
    );
    expect(screen.getByRole("heading", { name: "Priya Shah" })).toBeVisible();
    expect(screen.getByRole("button", { name: staff("manifest.deck.find") })).toBeEnabled();
    expect(screen.queryByText(staff("manifest.deck.savedAboard"))).toBeNull();
  });

  it("buzzes three times on a refusal and once on a receipt", async () => {
    const vibrate = vi.fn(() => true);
    Object.defineProperty(navigator, "vibrate", { configurable: true, value: vibrate });
    try {
      const ctx = controls();
      ctx.record = vi.fn().mockResolvedValueOnce(false).mockResolvedValueOnce(receipt("first"));
      deck(view(), ctx);
      open("Priya Shah");
      const tap = () =>
        act(async () =>
          fireEvent.click(screen.getByRole("button", { name: "Record Priya Shah aboard" })),
        );
      await tap();
      expect(vibrate.mock.calls).toEqual([[[40, 40, 40]]]);
      await tap();
      expect(vibrate.mock.calls).toEqual([[[40, 40, 40]], [10]]);
    } finally {
      Reflect.deleteProperty(navigator, "vibrate");
    }
  });

  it("stamps the crew's observation time on an aboard but never on the retraction", async () => {
    const ctx = controls();
    ctx.record = vi
      .fn()
      .mockResolvedValueOnce(receipt("first"))
      .mockResolvedValueOnce(receipt("cleared-first"))
      .mockResolvedValueOnce(receipt("second"));
    deck(view(), ctx);
    fireEvent.click(screen.getByText("More", { selector: "summary" }));
    const field = document.getElementById("deck-observed-at");
    if (!field) throw new Error("observation field missing");
    fireEvent.change(field, { target: { value: "2026-08-01T08:30" } });
    open("Priya Shah");
    await act(async () =>
      fireEvent.click(screen.getByRole("button", { name: "Record Priya Shah aboard" })),
    );
    await act(async () =>
      fireEvent.click(screen.getByRole("button", { name: "Undo Priya Shah’s record" })),
    );
    await act(async () =>
      fireEvent.click(screen.getByRole("button", { name: "Record Priya Shah aboard" })),
    );
    expect(statements(ctx)).toStrictEqual([
      [{ bookingId: "b-priya" }, { status: "boarded", occurredAt: "2026-08-01T12:30:00.000Z" }],
      [{ bookingId: "b-priya" }, { status: "cleared", retractsClientEventId: "first" }],
      [{ bookingId: "b-priya" }, { status: "boarded", occurredAt: "2026-08-01T12:30:00.000Z" }],
    ]);
  });

  it("sends a plain aboard with no observation time and no retraction target", async () => {
    const ctx = controls();
    ctx.record = vi.fn(async () => receipt("first"));
    deck(view(), ctx);
    open("Marcus Reed");
    await act(async () =>
      fireEvent.click(screen.getByRole("button", { name: "Record Marcus Reed aboard" })),
    );
    expect(statements(ctx)).toStrictEqual([[{ bookingId: "b-marcus" }, { status: "boarded" }]]);
    expect(screen.getByText(staff("manifest.deck.savedAboard"))).toBeVisible();
  });

  it("drops an aboard or an undo pressed under two fingers", async () => {
    watchRollCallTouches();
    const touch = (type: "pointerDown" | "pointerUp", pointerId: number) =>
      fireEvent[type](document, { pointerId, pointerType: "touch" });
    const ctx = controls();
    ctx.record = vi.fn(async () => receipt("first"));
    deck(view(), ctx);
    open("Priya Shah");
    try {
      touch("pointerDown", 1);
      touch("pointerDown", 2);
      const record = screen.getByRole("button", { name: "Record Priya Shah aboard" });
      await act(async () => fireEvent.click(record));
      expect(record).toHaveAttribute(TOUCH_REFUSED_ATTRIBUTE);
      expect(ctx.record).not.toHaveBeenCalled();
      touch("pointerUp", 1);
      touch("pointerUp", 2);
      fireEvent.keyDown(document, { key: "Enter" });
      await act(async () => fireEvent.click(record));
      expect(ctx.record).toHaveBeenCalledTimes(1);
      touch("pointerDown", 1);
      touch("pointerDown", 2);
      const undo = screen.getByRole("button", { name: "Undo Priya Shah’s record" });
      await act(async () => fireEvent.click(undo));
      expect(undo).toHaveAttribute(TOUCH_REFUSED_ATTRIBUTE);
      expect(ctx.record).toHaveBeenCalledTimes(1);
    } finally {
      touch("pointerUp", 1);
      touch("pointerUp", 2);
      fireEvent.keyDown(document, { key: "Enter" });
    }
  });

  it("holds the deck while an undo saves and raises the toast when it is refused", async () => {
    let settle: (value: false) => void = () => {};
    const ctx = controls();
    ctx.record = vi
      .fn()
      .mockResolvedValueOnce(receipt("first"))
      .mockImplementationOnce(() => new Promise<false>((resolve) => (settle = resolve)));
    deck(view(), ctx);
    open("Priya Shah");
    await act(async () =>
      fireEvent.click(screen.getByRole("button", { name: "Record Priya Shah aboard" })),
    );
    await act(async () =>
      fireEvent.click(screen.getByRole("button", { name: "Undo Priya Shah’s record" })),
    );
    const saving = screen.getByRole("button", { name: ctx.t("words.busy.saving") });
    expect(saving).toBeDisabled();
    expect(saving).toHaveAttribute("aria-busy", "true");
    expect(screen.getByRole("button", { name: staff("manifest.deck.next") })).toBeDisabled();
    await act(async () => settle(false));
    expect(screen.getByRole("button", { name: "Undo Priya Shah’s record" })).toBeEnabled();
    expect(screen.getByRole("button", { name: staff("manifest.deck.next") })).toBeEnabled();
    expect(screen.getByRole("alert")).toBeVisible();
    expect(screen.getByText(staff("manifest.deck.savedAboard"))).toBeVisible();
  });

  it("refuses an undo on an expired copy", async () => {
    const ctx = controls();
    ctx.record = vi.fn(async () => receipt("first"));
    const { rerender } = deck(view(), ctx);
    open("Priya Shah");
    await act(async () =>
      fireEvent.click(screen.getByRole("button", { name: "Record Priya Shah aboard" })),
    );
    rerender(<DeckRollCall view={{ ...view(), expired: true }} controls={ctx} details={null} />);
    expect(screen.getByRole("button", { name: "Undo Priya Shah’s record" })).toBeDisabled();
  });
});

describe("a receipt that the saved copy catches up with", () => {
  function caughtUp(observedEvidenceIds: string[]) {
    const synced = view();
    synced.localStates[0] = {
      state: "boarded",
      occurredAt: OBSERVED,
      pending: false,
      implied: false,
      local: false,
      causalContext: {
        meetingDay: 0,
        observedEvidenceIds,
        conflict: false,
        orderingUnknown: false,
        unknownMeetingDay: false,
        evidence: [],
      },
    };
    return synced;
  }

  async function receiptFor(eventId: string) {
    const ctx = controls();
    ctx.record = vi.fn(async () => receipt(eventId));
    const rendered = deck(view(), ctx);
    open("Priya Shah");
    await act(async () =>
      fireEvent.click(screen.getByRole("button", { name: "Record Priya Shah aboard" })),
    );
    expect(screen.getByText(ctx.t("manifest.deck.pendingReceipt"))).toBeVisible();
    return rendered;
  }

  it("stops saying it waits once the copy holds this device's event", async () => {
    const { ctx, rerender } = await receiptFor("device-event");
    rerender(
      <DeckRollCall view={caughtUp(["client:device-event"])} controls={ctx} details={null} />,
    );
    await waitFor(() =>
      expect(screen.queryByText(ctx.t("manifest.deck.pendingReceipt"))).toBeNull(),
    );
  });

  it.each([
    ["two observations", ["client:device-event", "client:other"]],
    ["the server's own evidence", ["server:device-event"]],
    ["another device's event", ["client:other-event"]],
    ["no evidence", []],
  ])("keeps waiting when the copy names %s", async (_, ids) => {
    const { ctx, rerender } = await receiptFor("device-event");
    rerender(<DeckRollCall view={caughtUp(ids)} controls={ctx} details={null} />);
    expect(screen.getByText(ctx.t("manifest.deck.pendingReceipt"))).toBeVisible();
  });
});

describe("who still needs counting", () => {
  it("keeps a diver reported missing open and offers no aboard tap for them", () => {
    const missing = derived("after_dive_1", (copy) => {
      const manifest = copy.snapshot.manifests[0];
      manifest.divers[0].rollCall = { ...boarded(), state: "not_boarded" };
      manifest.divers[1].rollCall = boarded();
      manifest.crew[0].rollCall = boarded();
    });
    const { ctx } = deck(missing);
    expect(screen.getByText("2 of 3 people accounted for")).toBeVisible();
    fireEvent.click(screen.getAllByRole("button", { name: "Needs attention" })[0]);
    openPastTheHold(() => {
      fireEvent.click(screen.getByRole("button", { name: "Priya Shah" }));
    });
    expect(screen.getByText(ctx.t("manifest.deck.missing"))).toBeVisible();
    expect(screen.queryByRole("button", { name: "Record Priya Shah aboard" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Marcus Reed" })).toBeNull();
  });

  it("keeps a crew member reported missing open and offers no aboard tap for them", () => {
    const missing = derived("after_dive_1", (copy) => {
      const manifest = copy.snapshot.manifests[0];
      for (const row of manifest.divers) row.rollCall = boarded();
      manifest.crew[0].rollCall = { ...boarded(), state: "not_boarded" };
    });
    const { ctx } = deck(missing);
    expect(screen.getByText("2 of 3 people accounted for")).toBeVisible();
    fireEvent.click(screen.getAllByRole("button", { name: "Needs attention" })[0]);
    fireEvent.click(screen.getByRole("button", { name: "Dana Divemaster" }));
    expect(screen.getByText(ctx.t("manifest.deck.missing"))).toBeVisible();
    expect(screen.queryByRole("button", { name: "Record Dana Divemaster aboard" })).toBeNull();
  });

  it("counts everyone once every role has a standing statement", () => {
    const counted = derived("after_dive_1", (copy) => {
      const manifest = copy.snapshot.manifests[0];
      for (const row of [...manifest.divers, ...manifest.crew]) row.rollCall = boarded();
    });
    deck(counted);
    expect(screen.getByText("3 of 3 people accounted for")).toBeVisible();
    expect(screen.queryByRole("button", { name: "Needs attention" })).toBeNull();
  });

  it("keeps an unnamed crew member on the attention list with no aboard tap", () => {
    const current = view();
    current.crewWithKeys[0] = { ...current.crewWithKeys[0], id: "", key: "" };
    deck(current);
    fireEvent.click(screen.getAllByRole("button", { name: "Needs attention" })[0]);
    openPastTheHold(() => {
      fireEvent.click(screen.getByRole("button", { name: "Dana Divemaster" }));
    });
    expect(screen.getByRole("button", { name: "Record Dana Divemaster aboard" })).toBeDisabled();
  });

  it("offers a named crew member's aboard tap and records it by person", async () => {
    const ctx = controls();
    ctx.record = vi.fn(async () => receipt("crew-event"));
    deck(view(), ctx);
    expect(screen.queryByRole("button", { name: "Needs attention" })).toBeNull();
    open("Dana Divemaster");
    await act(async () =>
      fireEvent.click(screen.getByRole("button", { name: "Record Dana Divemaster aboard" })),
    );
    expect(statements(ctx)).toStrictEqual([[{ crewPersonId: "crew-dana" }, { status: "boarded" }]]);
    expect(screen.getByText(staff("manifest.deck.savedAboard"))).toBeVisible();
    await act(async () =>
      fireEvent.click(screen.getByRole("button", { name: "Undo Dana Divemaster’s record" })),
    );
    expect(statements(ctx)[1]).toStrictEqual([
      { crewPersonId: "crew-dana" },
      { status: "cleared", retractsClientEventId: "crew-event" },
    ]);
  });

  it("refuses a crew aboard on an expired copy", () => {
    deck({ ...view(), expired: true });
    open("Dana Divemaster");
    expect(screen.getByRole("button", { name: "Record Dana Divemaster aboard" })).toBeDisabled();
  });
});

describe("a diver blocked at the dock", () => {
  function blocked(
    change: (
      diver: OfflineManifestEnvelope["snapshot"]["manifests"][0]["divers"][0],
    ) => void = () => {},
  ) {
    return derived("departure", (copy) => {
      const diver = copy.snapshot.manifests[0].divers[0];
      diver.readiness = {
        status: "blocked",
        blockers: [{ code: "waiver_not_sent", text: "Waiver not sent" }],
      };
      change(diver);
    });
  }

  it("shows why instead of an aboard tap and offers the physical-presence statement", async () => {
    const ctx = controls();
    ctx.record = vi.fn(async () => receipt("physical"));
    deck(blocked(), ctx);
    fireEvent.click(screen.getAllByRole("button", { name: "Needs attention" })[0]);
    openPastTheHold(() => {
      fireEvent.click(screen.getByRole("button", { name: "Priya Shah" }));
    });
    expect(screen.queryByRole("button", { name: "Record Priya Shah aboard" })).toBeNull();
    expect(screen.getAllByText(/Waiver not sent/)[0]).toBeVisible();
    expect(screen.getByText(ctx.t("manifest.deck.physicalHint"))).toBeVisible();
    await act(async () =>
      fireEvent.click(screen.getByRole("button", { name: "Record Priya Shah physically aboard" })),
    );
    expect(statements(ctx)).toStrictEqual([
      [{ bookingId: "b-priya" }, { status: "boarded", physicalPresenceOnly: true }],
    ]);
    expect(screen.getByText(staff("manifest.deck.savedAboard"))).toBeVisible();
    expect(screen.getByRole("button", { name: "Undo Priya Shah’s record" })).toBeVisible();
  });

  it("refuses the physical-presence statement on an expired copy", () => {
    deck({ ...blocked(), expired: true });
    fireEvent.click(screen.getAllByRole("button", { name: "Needs attention" })[0]);
    openPastTheHold(() => {
      fireEvent.click(screen.getByRole("button", { name: "Priya Shah" }));
    });
    expect(
      screen.getByRole("button", { name: "Record Priya Shah physically aboard" }),
    ).toBeDisabled();
  });

  it.each([
    ["released by the desk", { notHere: true }],
    ["turned away", { notHere: true, turnedAway: true as const }],
  ])("offers no physical-presence statement for a diver %s", (_, release) => {
    deck(blocked((diver) => Object.assign(diver, release)));
    fireEvent.click(screen.getAllByRole("button", { name: "Needs attention" })[0]);
    openPastTheHold(() => {
      fireEvent.click(screen.getByRole("button", { name: "Priya Shah" }));
    });
    expect(
      screen.queryByRole("button", { name: "Record Priya Shah physically aboard" }),
    ).toBeNull();
  });

  it("offers no physical-presence statement for a blocked diver reported missing", () => {
    const missing = derived("after_dive_1", (copy) => {
      const diver = copy.snapshot.manifests[0].divers[0];
      diver.readiness = {
        status: "blocked",
        blockers: [{ code: "waiver_not_sent", text: "Waiver not sent" }],
      };
      diver.rollCall = { ...boarded(), state: "not_boarded" };
    });
    deck({ ...missing, isDeparture: true });
    fireEvent.click(screen.getAllByRole("button", { name: "Needs attention" })[0]);
    openPastTheHold(() => {
      fireEvent.click(screen.getByRole("button", { name: "Priya Shah" }));
    });
    expect(
      screen.queryByRole("button", { name: "Record Priya Shah physically aboard" }),
    ).toBeNull();
  });

  it("counts a blocked diver after the dive with an ordinary aboard tap", () => {
    const later = derived("after_dive_1", (copy) => {
      const diver = copy.snapshot.manifests[0].divers[0];
      diver.readiness = {
        status: "blocked",
        blockers: [{ code: "waiver_not_sent", text: "Waiver not sent" }],
      };
    });
    deck(later);
    open("Priya Shah");
    expect(screen.getByRole("button", { name: "Record Priya Shah aboard" })).toBeEnabled();
    expect(
      screen.queryByRole("button", { name: "Record Priya Shah physically aboard" }),
    ).toBeNull();
  });
});

describe("what a person's line says", () => {
  const word = (ctx: OfflineTripControls, state: OfflineRollCallResult) =>
    rollCallLabelText(ctx.t, rollCallLabel("departure", state));
  const standing = (pending: boolean): OfflineRollCallResult => ({
    state: "boarded",
    occurredAt: OBSERVED,
    pending,
    implied: false,
    local: pending,
    clientEventId: pending ? "queued" : undefined,
  });

  function line(change: (current: OfflineTripView) => void, person = "Priya Shah") {
    const current = view();
    change(current);
    const { ctx } = deck(current);
    open(person);
    return ctx;
  }

  const says = (text: string) => expect(screen.getByText(text, { selector: "p" })).toBeVisible();

  it("names a standing statement and that it still waits for signal", () => {
    const state = standing(true);
    const ctx = line((current) => {
      current.localStates[0] = state;
    });
    says(`${word(ctx, state)} · ${ctx.t("manifest.deck.pendingReceipt")}`);
  });

  it("names a sent statement alone", () => {
    const state = standing(false);
    const ctx = line((current) => {
      current.localStates[0] = state;
    });
    says(word(ctx, state));
  });

  it("adds the recount a standing statement still needs", () => {
    const state = standing(false);
    const ctx = line((current) => {
      current.localStates[0] = state;
      current.manifest.divers[0].recountRequired = true;
    });
    says(
      `${word(ctx, state)} · ${ctx.t("manifest.deck.recountRequired")} · ${ctx.t("manifest.deck.recountOfflineGuidance")}`,
    );
  });

  it("puts an earlier observation's review ahead of a recount", () => {
    const state = standing(false);
    const ctx = line((current) => {
      current.localStates[0] = state;
      current.manifest.divers[0].recountRequired = true;
      current.manifest.divers[0].historicalReviewRequired = true;
    });
    says(`${word(ctx, state)} · ${ctx.t("manifest.deck.historicalReviewRequired")}`);
  });

  it.each([
    ["recount", { recountRequired: true }, "recount"],
    ["earlier observation", { historicalReviewRequired: true }, "historical"],
    ["both", { recountRequired: true, historicalReviewRequired: true }, "historical"],
  ] as const)("names a %s review with nothing recorded yet", (_, flags, expected) => {
    const ctx = line((current) => {
      Object.assign(current.manifest.divers[0], flags);
    });
    says(
      expected === "recount"
        ? `${ctx.t("manifest.deck.recountRequired")} · ${ctx.t("manifest.deck.recountOfflineGuidance")}`
        : ctx.t("manifest.deck.historicalReviewRequired"),
    );
  });

  it("says nothing for a person with no statement and no review", () => {
    const ctx = line(() => {});
    expect(screen.queryByText(ctx.t("manifest.deck.recountRequired"), { exact: false })).toBeNull();
    expect(screen.queryByText(ctx.t("manifest.deck.pendingReceipt"), { exact: false })).toBeNull();
  });

  it.each([
    ["recount", { recountRequired: true }],
    ["earlier observation", { historicalReviewRequired: true }],
  ] as const)("names a crew member's %s review", (_, flags) => {
    const state = standing(true);
    const ctx = line((current) => {
      current.crewWithKeys[0] = { ...current.crewWithKeys[0], state, ...flags };
    }, "Dana Divemaster");
    says(
      `${word(ctx, state)} · ${ctx.t("manifest.deck.pendingReceipt")} · ${
        "historicalReviewRequired" in flags
          ? ctx.t("manifest.deck.historicalReviewRequired")
          : `${ctx.t("manifest.deck.recountRequired")} · ${ctx.t("manifest.deck.recountOfflineGuidance")}`
      }`,
    );
  });
});

describe("a person whose count needs review", () => {
  it.each([
    [
      "guest",
      "Priya Shah",
      (current: OfflineTripView) => (current.manifest.divers[0].recountRequired = true),
    ],
    [
      "guest",
      "Priya Shah",
      (current: OfflineTripView) => (current.manifest.divers[0].historicalReviewRequired = true),
    ],
    [
      "crew",
      "Dana Divemaster",
      (current: OfflineTripView) =>
        (current.crewWithKeys[0] = { ...current.crewWithKeys[0], recountRequired: true }),
    ],
    [
      "crew",
      "Dana Divemaster",
      (current: OfflineTripView) =>
        (current.crewWithKeys[0] = { ...current.crewWithKeys[0], historicalReviewRequired: true }),
    ],
  ])(
    "puts the %s on the attention list and reviews instead of undoing",
    async (_, name, change) => {
      const current = view();
      change(current);
      const ctx = controls();
      ctx.record = vi.fn(async () => receipt("reviewed"));
      deck(current, ctx);
      fireEvent.click(screen.getAllByRole("button", { name: "Needs attention" })[0]);
      openPastTheHold(() => {
        fireEvent.click(screen.getByRole("button", { name }));
      });
      await act(async () =>
        fireEvent.click(screen.getByRole("button", { name: `Record ${name} aboard` })),
      );
      expect(screen.getByText(staff("manifest.deck.savedAboard"))).toBeVisible();
      expect(screen.getByRole("button", { name: staff("manifest.deck.review") })).toBeVisible();
      expect(screen.queryByRole("button", { name: `Undo ${name}’s record` })).toBeNull();
    },
  );
});

describe("the exception sheet inside the Deck", () => {
  it.each([
    ["guest", "Priya Shah", "Mark not boarded", { bookingId: "b-priya" }],
    ["crew", "Dana Divemaster", "Mark not aboard", { crewPersonId: "crew-dana" }],
  ])("records a %s staying ashore and opens their receipt", async (_, name, mark, subject) => {
    const ctx = controls();
    ctx.record = vi.fn(async () => receipt("ashore", false));
    deck(view(), ctx);
    fireEvent.click(screen.getByText("More", { selector: "summary" }));
    const field = document.getElementById("deck-observed-at");
    if (!field) throw new Error("observation field missing");
    fireEvent.change(field, { target: { value: "2026-08-01T08:30" } });
    open(name);
    fireEvent.click(screen.getByRole("button", { name: staff("manifest.deck.exception") }));
    await act(async () => fireEvent.click(screen.getByRole("button", { name: mark })));
    expect(statements(ctx)[0].slice(0, 2)).toStrictEqual([
      subject,
      { status: "not_boarded", occurredAt: "2026-08-01T12:30:00.000Z" },
    ]);
    expect(screen.getByText(staff("manifest.deck.savedAshore"))).toBeVisible();
    expect(screen.getByRole("heading", { name })).toBeVisible();
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("shows only the guest's own row for a guest who shares an index with crew", () => {
    deck();
    open("Priya Shah");
    fireEvent.click(screen.getByRole("button", { name: staff("manifest.deck.exception") }));
    expect(
      screen.getByRole("button", { name: staff("shared.offlineManifest.single.markNotBoarded") }),
    ).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: staff("manifest.crewMarkNotAboard") })).toBeNull();
  });

  it.each([
    ["refused", async () => false as const],
    ["thrown", () => Promise.reject(new Error("quota"))],
  ])("raises the safety toast when the exception is %s", async (_, outcome) => {
    const ctx = controls();
    ctx.record = vi.fn(outcome);
    deck(view(), ctx);
    open("Priya Shah");
    fireEvent.click(screen.getByRole("button", { name: staff("manifest.deck.exception") }));
    expect(screen.queryByRole("alert")).toBeNull();
    await act(async () =>
      fireEvent.click(
        screen.getByRole("button", { name: staff("shared.offlineManifest.single.markNotBoarded") }),
      ),
    );
    expect(screen.getByRole("alert")).toHaveTextContent(
      ctx.t("shared.offlineManifest.single.record.genericError"),
    );
    expect(screen.queryByText(staff("manifest.deck.savedAshore"))).toBeNull();
    expect(screen.getByRole("button", { name: staff("manifest.deck.find") })).toBeEnabled();
  });

  it("holds the deck while the exception saves", async () => {
    let settle: (value: false) => void = () => {};
    const ctx = controls();
    ctx.record = vi.fn(() => new Promise<false>((resolve) => (settle = resolve)));
    deck(view(), ctx);
    open("Priya Shah");
    fireEvent.click(screen.getByRole("button", { name: staff("manifest.deck.exception") }));
    await act(async () =>
      fireEvent.click(
        screen.getByRole("button", { name: staff("shared.offlineManifest.single.markNotBoarded") }),
      ),
    );
    expect(screen.getByRole("button", { name: staff("manifest.deck.find") })).toBeDisabled();
    await act(async () => settle(false));
    expect(screen.getByRole("button", { name: staff("manifest.deck.find") })).toBeEnabled();
  });
});

describe("the home screen and More", () => {
  function withEvents(statuses: OfflineRollCallEvent["syncStatus"][]) {
    const current = view();
    return {
      ...current,
      envelope: {
        ...current.envelope,
        events: statuses.map(
          (syncStatus, index): OfflineRollCallEvent => ({
            clientEventId: `event-${index}`,
            tripId: "another-trip",
            bookingId: "b-elsewhere",
            checkpoint: "departure",
            status: "boarded",
            occurredAt: OBSERVED,
            snapshotId: "snap-trip-1",
            snapshotSavedAt: OBSERVED,
            syncStatus,
          }),
        ),
      },
    };
  }

  it.each([
    ["one waits among applied ones", ["applied", "pending"], true],
    ["every one waits", ["pending"], true],
    ["every one was applied", ["applied"], false],
    ["nothing was tapped", [], false],
  ] as const)("warns that a roll call still waits for signal when %s", (_, statuses, warns) => {
    const { ctx } = deck(withEvents([...statuses]));
    const warning = screen.queryByText(
      ctx.t("shared.offlineManifest.reconcile.pendingExpiryWarning"),
    );
    if (warns) expect(warning).toBeVisible();
    else expect(warning).toBeNull();
  });

  it.each([
    ["offline", "shared.offlineManifest.single.copyCaveatOffline"],
    ["unanswered", "shared.offlineManifest.single.copyCaveatUnanswered"],
    ["online", "shared.offlineManifest.single.copyCaveatOnline"],
  ] as const)("asks for the %s head count in More", (caveat, key) => {
    const current = view();
    const ctx = { ...controls(), copyCaveat: caveat };
    deck(current, ctx);
    fireEvent.click(screen.getByText("More", { selector: "summary" }));
    expect(
      screen.getByText(ctx.t(key, { when: current.savedAtZoned }).replace(/\s+/g, " ")),
    ).toBeVisible();
  });

  it("starts the Deck over when the meeting day changes", () => {
    const current = view();
    const ctx = controls();
    const { rerender } = deck(current, ctx);
    open("Priya Shah");
    rerender(
      <DeckRollCall view={current} controls={{ ...ctx, selectedMeetingDay: 1 }} details={null} />,
    );
    expect(screen.queryByRole("heading", { name: "Priya Shah" })).toBeNull();
    expect(screen.getByRole("button", { name: staff("manifest.deck.start") })).toBeVisible();
  });
});
