// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { findSimilarDiversFor } from "@/features/people/divers/store";
import { AddDiverPanel, addDiverCloseHref } from "./AddDiverPanel";
import "@/test/harness";
import { createTranslator } from "next-intl";
import { shopClock } from "@/features/day/shop-clock";
import { type StaffTranslator, staffMessagesFor } from "@/i18n/staff-messages";
import type { SimilarDiver } from "@/lib/people/diver-choice-types";
import { EMPTY_DB } from "@/test/sentinel-db";
import { aShop } from "@/test/shop";
import { aSimilarDiver } from "@/test/similar-diver";
import { staffSession } from "@/test/staff-session";

vi.mock("@/components/FormDraft", () => ({ FormDraft: () => null }));
vi.mock("@/app/actions/form-drafts", () => ({
  discardFormDraftAction: vi.fn(),
  saveFormDraftAction: vi.fn(),
}));
vi.mock("@/app/actions/seat-diver", () => ({
  seatExistingDiverAction: vi.fn(),
  seatNewDiverAction: vi.fn(),
}));
vi.mock("@/app/shop/[shopSlug]/trips/[id]/roster-seating-actions", () => ({
  addToWaitlistAction: vi.fn(),
}));
vi.mock("@/features/people/divers/store", () => ({
  createDiver: vi.fn(),
  findSimilarDiversFor: vi.fn(),
}));
vi.mock("@/features/platform/form-drafts", () => ({
  discardFormDraft: vi.fn(),
  readFormDraft: vi.fn(async () => null),
}));

function echoKeys(messages: object, path = "") {
  for (const [key, value] of Object.entries(messages)) {
    if (typeof value === "string") Reflect.set(messages, key, `${path}${key}`);
    else echoKeys(value, `${path}${key}.`);
  }
}

const messages = structuredClone(staffMessagesFor("en-US"));
echoKeys(messages);
const t: StaffTranslator = createTranslator({ locale: "en-US", messages });

const SHOP_ID = "22222222-2222-4222-8222-222222222222";
const TRIP_ID = "33333333-3333-4333-8333-333333333333";

const MATCH = {
  ...aSimilarDiver({
    id: "11111111-1111-4111-8111-111111111111",
    fullName: "Nadia Ruiz",
    phone: "+529985550100",
  }),
  email: "nadia@example.com",
};

afterEach(cleanup);

const shop = aShop({ id: SHOP_ID, slug: "blue-mantis", timezone: "America/Cancun" });

function surfaceFor(personId: string) {
  return {
    session: staffSession({ shopId: SHOP_ID, shopSlug: "blue-mantis", personId }),
    db: EMPTY_DB,
    shop,
    clock: shopClock(shop),
  };
}

function panel(search: Record<string, string>, personId = "staff") {
  return AddDiverPanel({
    surface: surfaceFor(personId),
    shopSlug: "blue-mantis",
    search,
    t,
    locale: "en-US",
  });
}

async function renderPage(search: Record<string, string>, matches: SimilarDiver[] = [MATCH]) {
  vi.mocked(findSimilarDiversFor).mockImplementation(async (_db, _shop, names) =>
    names.map(() => matches),
  );
  return render(await panel(search));
}

const seatingArm = { surface: "departure", tripId: TRIP_ID, confirmName: "Nadia Ruis" };
const waitlistArm = { ...seatingArm, waitlist: "true" };

/**
 * The third door onto the counter prompt, and the only one where the flag is behind a ternary:
 * `isWaitlist` picks the arm, so one flipped character either stops marking a guessed seat or
 * starts marking every wait-list entry.
 */
describe("AddDiverPanel name-match prompt", () => {
  it("marks a seating tap as the guess it is, and marks nothing else on the page", async () => {
    const { container } = await renderPage(seatingArm);

    const candidateForm = screen.getByRole("button", { name: MATCH.fullName }).closest("form");
    expect(candidateForm?.querySelector('input[name="fromNameMatch"]')).toHaveValue("true");
    // ...along with the name it was guessing from, which is what the booking compares.
    expect(candidateForm?.querySelector('input[name="nameMatchQuery"]')).toHaveValue("Nadia Ruis");
    // Not on "create a new diver anyway", which invents nobody's history, and not on the hand-entry
    // form below it: a flag on either would block every seat and teach the counter to tap past it.
    expect(container.querySelectorAll('input[name="fromNameMatch"]')).toHaveLength(1);
  });

  it("leaves the wait-list arm unmarked, because nobody boards from an entry", async () => {
    const { container } = await renderPage(waitlistArm);

    expect(screen.getByRole("button", { name: MATCH.fullName })).toBeInTheDocument();
    expect(container.querySelectorAll('input[name="fromNameMatch"]')).toHaveLength(0);
    expect(container.querySelectorAll('input[name="nameMatchQuery"]')).toHaveLength(0);
  });

  it("wait-lists the matched diver's own record, not the name that was typed", async () => {
    // The tap *means* "this is the same diver", and `addToWaitlistAction` ignores `personId`:
    // `askForDeparture` resolves the person from the name and email it is handed.
    await renderPage(waitlistArm);

    const form = screen.getByRole("button", { name: MATCH.fullName }).closest("form");
    expect(form?.querySelector('input[name="fullName"]')).toHaveValue(MATCH.fullName);
    expect(form?.querySelector('input[name="email"]')).toHaveValue(MATCH.email);
    expect(form?.querySelector('input[name="phone"]')).toHaveValue(MATCH.phone);
    expect(form?.querySelector('input[name="personId"]')).toHaveValue(MATCH.id);
  });

  /** The stored column is E.164. */
  it("groups the candidate's stored number without changing what the form posts", async () => {
    await renderPage(seatingArm);

    expect(screen.getByText(`(${MATCH.email}, +52 9985550100)`)).toBeInTheDocument();
    const form = screen.getByRole("button", { name: MATCH.fullName }).closest("form");
    expect(form?.querySelector('input[name="phone"]')).toHaveValue("+529985550100");
  });

  it("names the candidate with no dive day once a sibling has one", async () => {
    // The third door renders its own dive-day line, so it gets its own pin: a blank beside a dated
    // sibling reads as "the one with the date is the real diver" and biases the tap toward the
    // record that already has cards.
    await renderPage(seatingArm, [
      { ...MATCH, lastDiveDayAt: new Date("2026-08-27T00:30:00Z") },
      { ...MATCH, id: "44444444-4444-4444-8444-444444444444", fullName: "Nadia Ruiseco" },
    ]);

    // The translator is mocked to echo keys here, so these are the two message
    // keys; the sentences themselves are pinned in `i18n/name-match-prompt`.
    expect(screen.getByText("divers.page.confirmMatchesLastDive")).toBeInTheDocument();
    expect(screen.getByText("divers.page.confirmMatchesNoDiveDay")).toBeInTheDocument();
  });

  it("prints a candidate's date of birth, and nothing where none is on file", async () => {
    // H-20260916-unconfirmed-identity-withhold-cost.
    await renderPage(seatingArm, [
      { ...MATCH, dateOfBirth: "1984-03-09" },
      { ...MATCH, id: "44444444-4444-4444-8444-444444444444", fullName: "Nadia Ruiseco" },
    ]);

    expect(screen.getAllByText("divers.page.confirmMatchesBorn")).toHaveLength(1);
    expect(screen.getByText("divers.page.confirmMatchesBorn").closest("li")).toHaveTextContent(
      MATCH.email,
    );
  });

  it("says nothing about dive days when this shop has one for nobody on the list", async () => {
    await renderPage(seatingArm);

    expect(screen.queryByText("divers.page.confirmMatchesLastDive")).toBeNull();
    expect(screen.queryByText("divers.page.confirmMatchesNoDiveDay")).toBeNull();
  });

  it("links the match instead of seating them when there is no trip to seat onto", async () => {
    const { container } = await renderPage({ confirmName: "Nadia Ruis" });

    expect(screen.getByRole("link", { name: MATCH.fullName })).toHaveAttribute(
      "href",
      `/shop/blue-mantis/divers/${MATCH.id}`,
    );
    expect(container.querySelectorAll('input[name="fromNameMatch"]')).toHaveLength(0);
  });
});

/** **The action row stands one field gap under the last field**. */
describe("AddDiverPanel action row", () => {
  it("rides the trio's grid and adds no margin of its own", async () => {
    await renderPage({}, []);

    const row = screen.getByRole("link", { name: "divers.page.cancel" }).parentElement;
    expect(row).toHaveClass("col-span-full");
    expect(row?.parentElement).toHaveClass("grid", "gap-y-4");
    expect(row?.className).not.toMatch(/(^|\s)m[ty]-/);
  });
});

describe("new-diver form ownership", () => {
  it("clears the old account's uncontrolled inputs when a refresh changes the account", async () => {
    const { rerender } = await renderPage({});
    fireEvent.input(screen.getByLabelText(/divers.page.fullNameLabel/), {
      target: { value: "Old account's private input" },
    });
    rerender(await panel({}, "replacement-staff"));
    expect(screen.getByLabelText(/divers.page.fullNameLabel/)).toHaveValue("");
  });
});

describe("closing the add-diver panel", () => {
  it("goes back to the departure that sent the staffer here", () => {
    expect(addDiverCloseHref("blue-mantis", { surface: "departure", tripId: TRIP_ID })).toBe(
      `/shop/blue-mantis/trips/${TRIP_ID}#add-diver`,
    );
  });

  it("leaves the roster as it was read, without the panel's own keys", () => {
    expect(
      addDiverCloseHref("blue-mantis", {
        q: "nadia",
        confirmName: "Nadia Ruis",
        notice: "duplicate",
        "onFile-1": "Ana",
      }),
    ).toBe("/shop/blue-mantis/divers?q=nadia");
  });

  it("cancels onto the same place the close link goes", async () => {
    await renderPage({ surface: "departure", tripId: TRIP_ID }, []);
    expect(screen.getByRole("link", { name: "divers.page.cancel" })).toHaveAttribute(
      "href",
      `/shop/blue-mantis/trips/${TRIP_ID}#add-diver`,
    );
  });
});
