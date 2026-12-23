// source-read-ok: there when the rule was set
import { describe, expect, it } from "vitest";
import { routeSource } from "@/test/route-source";

const SOURCE = [
  "page.tsx",
  "DiverReadinessPage.tsx",
  "ready-thread-body.tsx",
  "live-thread-spine.tsx",
]
  .map(component)
  .join("\n");
/** The afterglow, asked before the thread's loader once the boat is home. */
const AFTER_THE_DIVE = component("AfterTheDive.tsx");
/** The after-state's doors, bound (security review r5-4, F3). */
const AFTER_STATE_ACTIONS = component("after-state-actions.ts");

/**
 * The source of a file the page composes, read by name: under the route's
 * `_components/`, or under `src/components/`. A section that moves out of the
 * page moves its pins with it by changing only the name passed here.
 */
/** The route's source, wherever a split put it (`src/test/route-source.ts`). */
function component(file: string): string {
  return routeSource(import.meta.dirname, file);
}

/** How many times it appears. */
function countOf(marker: string): number {
  return SOURCE.split(marker).length - 1;
}

const MASTHEAD = component("ReadyMasthead.tsx");
const READY_LAYOUT = component("layout.tsx");
const BOOKED_SHELL = component("ReadyBookedShell.tsx");

/**
 * **A held seat is greeted as booked**. The matched person's
 * name would tell the booker whose record their email reached. Readiness may
 * retry only the explicit shop-scoped opt-in receipt; it never creates global
 * remembered identity from the greeting.
 */
describe("a held seat's greeting", () => {
  it("greets the booked-as name without automatically saving identity", () => {
    // The booked card greets `getBookedCard`'s name, which applies the held
    // rule itself (src/features/boarding/ready.test.ts pins it).
    expect(MASTHEAD).toContain("greetingName={card.greetingName}");
    expect(MASTHEAD).toContain("firstNameOf(greetingName,");
    expect(SOURCE).not.toContain("RememberBooker");
    expect(SOURCE).not.toContain("saveReturningDiver");
    expect(BOOKED_SHELL).not.toContain("RememberBooker");
    expect(BOOKED_SHELL).not.toContain("saveReturningDiver");
    expect(READY_LAYOUT).toContain("<RetryReturningDiverMemory />");
    expect(countOf("detail.person.fullName")).toBe(0);
  });
});

/**
 * **"Anything changed?"** — ADR 20260904-reef-all-the-way-down, D15 with D19
 * folded in, and Budget rule 5 for the provenance chip.
 *
 * The panel's own behaviour is pinned in `_components/ChangedFacts.test.tsx`
 * and the step's switch in `src/lib/boarding/thread-steps.test.ts`. What only the route
 * can say is *where it sits*, *which actions its doors are bound to*, and what
 * it deliberately did not bring with it.
 */
describe("anything changed", () => {
  it("binds each door to its own token-scoped action", () => {
    for (const action of [
      "confirmCarriedFactsFromReady.bind(null, token)",
      "saveTanksFromReady.bind(null, token)",
      "saveEmergencyContactFromReady.bind(null, token)",
    ]) {
      expect(SOURCE).toContain(action);
    }
  });
});

/**
 * **The thread's third state** — ADR 20260827-the-divers-thread, decision 4
 * (slice 7d). The behavioural rules are pinned where they can be rendered
 * (`_components/AfterState.test.tsx`) and where the switch itself lives
 * (`src/lib/boarding/thread-steps.test.ts`); what only the route can say is *where the
 * branch sits* and *which token the recap actions are handed*.
 */
describe("after the dive", () => {
  it("binds the recap actions to a recap token, never to this page's own", () => {
    // `/ready`'s token is a bearer capability that can cancel the booking and
    // move its refund; the recap actions verify a *recap* token, and the two
    // are domain-separated on purpose (src/lib/after-the-dive/recap-links.ts). Widening
    // either side would hand a review form the power to release a seat.
    expect(AFTER_THE_DIVE).toContain("readyAfterStateProps({");
    expect(AFTER_STATE_ACTIONS).toContain("actions: afterStateActions(token, recapToken)");
    expect(AFTER_STATE_ACTIONS).toContain("bookingId: input.bookingId,");
    for (const action of ["submitReviewAction", "uploadRecapPhotoAction", "startTipAction"]) {
      expect(AFTER_STATE_ACTIONS).not.toContain(`${action}.bind(null, token)`);
    }
  });

  it("uploads a recap photo through this page's own token, the one door that may share it", () => {
    // Security review of layer r5-4, F3: the forwardable recap link never
    // publishes to the boat; the readiness link's upload verifies its token.
    expect(AFTER_STATE_ACTIONS).toContain(
      "uploadPhoto: uploadRecapPhotoFromReadyAction.bind(null, token)",
    );
    expect(AFTER_STATE_ACTIONS).not.toContain("uploadRecapPhotoAction");
  });
});

describe("the native departure pass is optional", () => {
  it("derives the thread link through the credential and shop gates and preserves the calendar", () => {
    expect(SOURCE).toContain("ReadyCards.withWalletPass(data, token)");
    expect(MASTHEAD).toContain("facts.walletUrl");
    expect(MASTHEAD).toContain('label: t("wallet.addToWallet")');
    expect(MASTHEAD).toContain("publicTripCalendarPath");
  });
});
