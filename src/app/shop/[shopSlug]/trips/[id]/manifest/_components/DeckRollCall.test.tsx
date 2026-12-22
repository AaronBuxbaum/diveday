// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeAll, expect, it } from "vitest";
import { staffTranslator } from "@/i18n/staff-messages";
import "@/test/client-navigation";
import { aDeckPayload, aDeckView } from "@/test/deck-view";
import { loadLiveDeckWords } from "@/test/live-deck-words";
import { aManifestCrewMember } from "@/test/manifest";
import { DeckRollCall } from "./DeckRollCall";
import { boardedAt, diver, notBackAt } from "./diver-roll-call-test-fixtures";

beforeAll(loadLiveDeckWords);
afterEach(cleanup);

const t = staffTranslator("en-US");
const click = (name: string) => fireEvent.click(screen.getByRole("button", { name }));

function draw({
  buddiesEnabled = true,
  ...facts
}: Parameters<typeof aDeckView>[0] & { buddiesEnabled?: boolean }) {
  const view = aDeckView(facts);
  render(
    DeckRollCall({
      view,
      payload: aDeckPayload(view),
      checkpoint: "Before departure",
      details: null,
      buddiesEnabled,
    }),
  );
}

function openPerson(name: string) {
  click(t("manifest.deck.find"));
  click(name);
  click(t("manifest.deck.exception"));
}

const divemaster = (overrides: Parameters<typeof aManifestCrewMember>[0]) =>
  aManifestCrewMember({ roles: ["divemaster"], standingRatings: [], ...overrides });

it("names the person with earlier unresolved evidence after a fresh count", () => {
  draw({
    divers: [
      diver({
        bookingId: "bea",
        fullName: "Bea Chen",
        rollCall: boardedAt(),
        historicalReviewRequired: true,
      }),
    ],
    crew: [
      divemaster({
        id: "crew-ari",
        fullName: "Ari Chen",
        rollCall: boardedAt(),
        historicalReviewRequired: true,
      }),
    ],
  });
  for (const name of ["Bea Chen", "Ari Chen"]) {
    openPerson(name);
    expect(
      screen.getAllByText(new RegExp(t("manifest.deck.historicalReviewRequired")))[0],
    ).toBeVisible();
  }
});

function drawBuddies(buddiesEnabled = true) {
  draw({
    buddiesEnabled,
    divers: [
      diver({
        bookingId: "bea",
        fullName: "Bea Chen",
        buddyTeam: {
          teamId: "team",
          others: [{ kind: "diver", bookingId: "ari", fullName: "Ari Chen" }],
        },
      }),
      diver({ bookingId: "ari", fullName: "Ari Chen", rollCall: notBackAt() }),
    ],
    crew: [
      divemaster({
        id: "crew-cal",
        fullName: "Cal Okoye",
        buddyTeams: [
          {
            teamId: "crew-team",
            others: [{ kind: "crew", personId: "crew-dee", fullName: "Dee Park" }],
          },
        ],
      }),
      divemaster({ id: "crew-dee", fullName: "Dee Park", rollCall: notBackAt() }),
    ],
  });
}

it.each([
  ["guest", "Bea Chen", "Ari Chen"],
  ["crew member", "Cal Okoye", "Dee Park"],
])(
  "shows a %s's buddy's recorded ashore status without the buddy's controls",
  (_role, name, other) => {
    drawBuddies();
    openPerson(name);
    const team = screen.getByRole("region", { name: t("manifest.personSheetBuddyTeam") });
    const buddy = within(team).getByText(other).closest("li");
    expect(buddy).toHaveTextContent("Not boarded");
    expect(buddy).not.toHaveTextContent("Awaiting");
    expect(within(team).queryByRole("button")).toBeNull();
  },
);

it.each(["Bea Chen", "Cal Okoye"])(
  "keeps %s's buddies hidden when buddy planning is off",
  (name) => {
    drawBuddies(false);
    openPerson(name);
    expect(screen.queryByRole("region", { name: t("manifest.personSheetBuddyTeam") })).toBeNull();
  },
);

it("says nobody on a closed cancelled departure is missing, and offers no mark", () => {
  draw({
    cancelled: "closed",
    divers: [diver({ bookingId: "bea", fullName: "Bea Chen" })],
    crew: [divemaster({ id: "crew-ari", fullName: "Ari Chen" })],
  });
  for (const name of ["Bea Chen", "Ari Chen"]) {
    openPerson(name);
    expect(screen.getByText(t("manifest.deck.notCounted"))).toBeVisible();
    expect(screen.queryByText(t("manifest.deck.missing"))).toBeNull();
    expect(screen.queryByRole("button", { name: /^(Record|Mark|Undo)/ })).toBeNull();
  }
});

it("offers the way to clear a diver blocked at the dock, on the server's words", () => {
  draw({
    divers: [
      diver({
        bookingId: "bea",
        fullName: "Bea Chen",
        readiness: { status: "blocked", blockers: [{ code: "certification_missing" }] },
      }),
    ],
  });
  click(t("manifest.deck.start"));
  expect(screen.getByRole("link", { name: t("manifest.deck.return") })).toHaveAttribute(
    "href",
    expect.stringMatching(/\?booking=bea#booking-bea$/),
  );
  expect(screen.queryByRole("button", { name: "Record Bea Chen aboard" })).toBeNull();
});
