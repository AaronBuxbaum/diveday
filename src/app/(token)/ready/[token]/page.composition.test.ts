import { describe, expect, it } from "vitest";
import { routeSource } from "@/test/route-source";

const SOURCE = ["page.tsx", "DiverReadinessPage.tsx", "ready-thread-body.tsx"]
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

/** Where a marker first appears in the route's source, or -1. */
function positionOf(marker: string): number {
  return SOURCE.indexOf(marker);
}

/** How many times it appears. */
function countOf(marker: string): number {
  return SOURCE.split(marker).length - 1;
}

const MASTHEAD = component("ReadyMasthead.tsx");
const READY_LAYOUT = component("layout.tsx");
const BOOKED_SHELL = component("ReadyBookedShell.tsx");

/**
 * The sections under the spine, composed by the page as one `<ThreadSections>`
 * and spelled in their own file. The order and spacing rules below read them
 * there, with the same markers they read in the page before the split.
 */
const SECTIONS = component("ThreadSections.tsx");

/** How many times it appears across the page and its sections. */
function threadCountOf(marker: string): number {
  return countOf(marker) + SECTIONS.split(marker).length - 1;
}

/**
 * **A held seat is greeted as booked**. The matched person's
 * name would tell the booker whose record their email reached. Readiness may
 * retry only the explicit shop-scoped opt-in receipt; it never creates global
 * remembered identity from the greeting.
 */
describe("a held seat's greeting", () => {
  it("greets the booked-as name without automatically saving identity", () => {
    // The booked card greets `getBookedCard`'s name, which applies the held
    // rule itself (src/features/boarding/ready.test.ts holds it to the full loader's).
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

  it("keeps the sensitive record out of the confirm-at-a-glance panel", () => {
    // The crew note is the diver's own words — it stays inside Day-of details
    // (#1179's privacy call). A door here bound to it would be restating it in
    // a panel built for skimming.
    const panel = SOURCE.slice(positionOf("<ChangedFacts"), positionOf('case "dayof"'));
    expect(panel).not.toContain("saveDiveRecencyFromReady");
    expect(panel).not.toContain("saveNoteFromReady");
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

/**
 * **Every "action" blocker on the sign step has something to tap** — ADR
 * 20260907-guardian-co-signature.
 *
 * `BLOCKER_CATEGORY` (src/lib/boarding/readiness-summary.ts) files a code as `"action"`
 * to say the reader can fix it *here*; the sign step then renders a button
 * only for codes it names. `guardian_signature_missing` was filed as "action"
 * and left out of that list, so a parent read "grab a fresh link and sign it
 * together" above no control at all — and the link they hold is their only way
 * in. Found by a security review of #1455; pinned here because nothing else
 * ties the two lists together.
 */
describe("the sign step's actions", () => {
  // The step's controls live in their own component since course forms joined
  // the release there (ADR 20261008-course-forms); the page hands it the step.
  const SIGN_STEP = component("SignStepActions.tsx");

  it("offers a control for every waiver blocker it calls the reader's to fix", () => {
    expect(SOURCE).toMatch(/<SignStepActions\s+token=\{token\}\s+item=\{step\.item\}/);
    for (const code of ["waiver_pending", "waiver_lapsed", "guardian_signature_missing"]) {
      expect(SIGN_STEP).toContain(`code === "${code}"`);
    }
  });

  it("offers the course forms' door when a form is owed", () => {
    expect(SIGN_STEP).toContain('blocker.code === "course_form_unsigned"');
    expect(SIGN_STEP).toContain("href={`/ready/${token}/forms`}");
  });

  it("asks what is owed whatever the boarding switch says (issue #2266)", () => {
    expect(SOURCE).toContain("courseFormsOwed={courseFormsOwed}");
    expect(component("_components/thread-reads.ts")).toContain(
      "getCourseFormsForBooking(db, shop.id, bookingId)",
    );
  });
});

/** UX review 2026-10-11, item 13: "Add a seat" lives with the group's seats, and only when allowed. */
describe("adding a seat from the diver's page", () => {
  it("hands the party section the action only when the booking may lead a seat", () => {
    // The party section is one of the sections under the spine (ThreadSections).
    expect(SECTIONS).toMatch(
      /<PartySection[^>]*addSeatAction=\{data\.canAddSeat \? addSeatFromReady\.bind\(null, token\) : null\}/,
    );
    expect(threadCountOf("<AddSeat")).toBe(0);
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
