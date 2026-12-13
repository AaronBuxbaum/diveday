// @vitest-environment jsdom
import { existsSync, readFileSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { EntryDone, EntryShell, entryMainClass } from "@/components/account/EntryShell";
import { ExpiredLinkCard } from "@/components/ExpiredLinkCard";
import { EYEBROW_CLASS } from "@/components/ShopPageHeader";
import { SHELL_TITLE_CLASS } from "@/components/ui/typography";
import { diverTranslator } from "@/i18n/messages";
import { sourceFiles } from "@/test/source";
import { THREAD_FOOT_SECTION_CLASS, THREAD_MEASURE_CLASS, ThreadShell } from "./ThreadShell";

afterEach(cleanup);

const HERE = dirname(fileURLToPath(import.meta.url));
const SRC_DIR = join(HERE, "..", "..");

function read(relativePath: string) {
  return readFileSync(join(SRC_DIR, relativePath), "utf8");
}

/**
 * The bearer pages the thread is made of (ADR 20260827-the-divers-thread,
 * decision 1), plus the course-forms door the readiness link opens onto
 * (ADR 20261008-course-forms) and the doctor's page a held waiver opens onto
 * (ADR 20261016-doctor-referral-page).
 */
const THREAD_PAGES = [
  "app/(token)/ready/[token]/page.tsx",
  "app/(token)/waivers/[token]/page.tsx",
  "app/(token)/recap/[token]/page.tsx",
  "app/(token)/claim/[token]/page.tsx",
  "app/(token)/claim/[token]/group/page.tsx",
  "app/(token)/ready/[token]/forms/page.tsx",
  "app/(token)/ready/[token]/waiver/doctor/page.tsx",
] as const;

// The group claim's loading file re-exports the claim's own skeleton.
const THREAD_LOADING = THREAD_PAGES.filter(
  (page) => page !== "app/(token)/claim/[token]/group/page.tsx",
).map((page) => page.replace("page.tsx", "loading.tsx"));

/**
 * The modules that mount `ThreadShell` directly: bearer pages or their masthead.
 *
 * `/recap/[token]` is a bearer page and part of the thread, but since slice 7d
 * it is a thin route that renders `AfterState`, and that component owns its own
 * `<main>` on purpose: the after-state's header *is* its moment, and on paper
 * the page is its logbook sheet alone. It is the same call the waiver's
 * completed state already made, and it does not escape the thread's one column
 * — `AfterState` takes the measure from this file's own exported
 * `THREAD_MEASURE_CLASS`, so the width cannot drift.
 */
/**
 * Pages whose shell lives in an extracted module: the readiness masthead, and
 * the waiver form the waiver link and the diver's own thread both draw, and
 * the doctor's page on the thread.
 */
const SHELL_OWNER: Record<string, string> = {
  "app/(token)/ready/[token]/page.tsx": "app/(token)/ready/[token]/_components/ReadyMasthead.tsx",
  "app/(token)/waivers/[token]/page.tsx": "app/(token)/waivers/[token]/WaiverSigningForm.tsx",
  "app/(token)/ready/[token]/waiver/doctor/page.tsx":
    "app/(token)/waivers/[token]/doctor/DoctorReferralBody.tsx",
};

const THREAD_SHELL_COMPONENTS = [
  ...THREAD_PAGES.filter((page) => page !== "app/(token)/recap/[token]/page.tsx").map(
    (page) => SHELL_OWNER[page] ?? page,
  ),
  // The expired organizer's ledger is a terminal state of the readiness bearer page.
  "app/(token)/ready/[token]/_components/ExpiredGroupHoldLedger.tsx",
];

describe("ThreadShell", () => {
  it("renders the shop's name as the eyebrow and exactly one h1", () => {
    render(
      <ThreadShell shopName="Blue Mantis Divers" title="Two-Tank — French Reef">
        <p>body</p>
      </ThreadShell>,
    );
    const headings = screen.getAllByRole("heading", { level: 1 });
    expect(headings).toHaveLength(1);
    expect(headings[0]).toHaveTextContent("Two-Tank — French Reef");
    // The eyebrow is a paragraph, not a second heading: it names the context,
    // and a screen-reader user tabbing headings should meet the page's own
    // name once.
    expect(screen.getByText("Blue Mantis Divers").tagName).toBe("P");
  });

  it("keeps a trip title's em dash off the start of a line", () => {
    // The h1 balances its wrap, and balancing broke at the space before the
    // dash: "— Benwood & Elbow" opened line two (K-117).
    render(<ThreadShell shopName="Blue Mantis Divers" title="Two-Tank Reef — Benwood & Elbow" />);
    const heading = screen.getByRole("heading", { level: 1 });
    expect(heading.textContent).toBe("Two-Tank Reef\u00A0— Benwood & Elbow");
  });

  it("puts the thread's column on its own <main> landmark", () => {
    const { container } = render(<ThreadShell shopName="Blue Mantis Divers" title="Waivers" />);
    const main = container.querySelector("main");
    expect(main?.className).toBe(THREAD_MEASURE_CLASS);
  });

  /**
   * The measure *is* the decision, so it is pinned as a string rather than as
   * "contains max-w-xl": the gutters and the vertical rhythm are the half that
   * drifted before this component existed.
   */
  it("holds the thread's measure at max-w-xl", () => {
    expect(THREAD_MEASURE_CLASS).toBe("mx-auto w-full max-w-xl flex-1 px-5 py-8 sm:px-6 sm:py-12");
  });

  it("spells the eyebrow and the title from the shared constants", () => {
    const source = readFileSync(join(HERE, "ThreadShell.tsx"), "utf8");
    expect(source).toContain("EYEBROW_CLASS");
    expect(source).toContain("SHELL_TITLE_CLASS");
    expect(SHELL_TITLE_CLASS).toBe("text-3xl font-bold tracking-tight");
    const { container } = render(<ThreadShell shopName="Blue Mantis Divers" title="Sign" />);
    expect(container.querySelector("p")?.className).toContain(EYEBROW_CLASS);
    expect(container.querySelector("h1")?.className).toContain(SHELL_TITLE_CLASS);
  });

  it("renders the meta slot exactly as the page hands it over", () => {
    render(
      <ThreadShell
        shopName="Blue Mantis Divers"
        title="Two-Tank"
        meta={<p className="mt-1">Sat, Aug 29 · 11:00 AM</p>}
      />,
    );
    expect(screen.getByText("Sat, Aug 29 · 11:00 AM")).toBeTruthy();
  });

  /**
   * 7a is chrome convergence and its coral budget is *none*
   * (20260827-clearwater-surface-language, decision 11). The shell carrying an
   * accent would spend the thread's three earned moments on furniture.
   */
  it("renders no accent ink", () => {
    const { container } = render(
      <ThreadShell shopName="Blue Mantis Divers" title="Two-Tank">
        <p>body</p>
      </ThreadShell>,
    );
    expect(container.innerHTML).not.toMatch(/accent/);
  });
});

/**
 * The type ramp is one spelling in one place. Both assertions are about the
 * *tree* rather than about a rendering: a closed ramp only holds if a second
 * copy cannot be pasted somewhere nobody is looking.
 */
describe("the shell's title spelling is single-sourced", () => {
  it("is declared in src/components/ui/typography.ts and nowhere else", () => {
    const declaring = join(SRC_DIR, "components", "ui", "typography.ts");
    const offenders = sourceFiles(SRC_DIR)
      .filter((file) => file !== declaring)
      .filter((file) => readFileSync(file, "utf8").includes(SHELL_TITLE_CLASS))
      .map((file) => relative(SRC_DIR, file));
    // Listed, not counted — nothing on screen will name the file.
    expect(offenders).toEqual([]);
  });

  it("is not spelled inline at any thread page", () => {
    for (const page of THREAD_PAGES) {
      expect(read(page)).not.toContain("text-3xl");
    }
  });
});

describe("TokenPageHeader is gone", () => {
  it("no longer exists", () => {
    expect(existsSync(join(SRC_DIR, "components", "TokenPageHeader.tsx"))).toBe(false);
  });

  it("is imported by no file under src/", () => {
    const offenders = sourceFiles(SRC_DIR)
      // The import path, not the word: this component's own doc comment names
      // the header it replaced, which is the point of the doc comment.
      .filter((file) => readFileSync(file, "utf8").includes("components/TokenPageHeader"))
      .map((file) => relative(SRC_DIR, file));
    expect(offenders).toEqual([]);
  });
});

describe("the thread's adopters", () => {
  it("are the bearer pages and their extracted masthead, and only those", () => {
    const adopters = sourceFiles(SRC_DIR)
      .filter((file) => !/\.test\.tsx?$/.test(file))
      .filter((file) => readFileSync(file, "utf8").includes("<ThreadShell"))
      .map((file) => relative(SRC_DIR, file).replaceAll("\\", "/"))
      .sort();
    // The set, not the count: this test's job is to stop the shell leaking onto
    // a page that is not a bearer page, which holds at three as well as four.
    expect(adopters).toEqual([...THREAD_SHELL_COMPONENTS].sort());
    expect(read("app/(token)/ready/[token]/_components/DiverReadinessPage.tsx")).toContain(
      "<ReadyThreadPage",
    );
  });

  it("no longer spell the thread's column themselves", () => {
    for (const page of [...THREAD_PAGES, ...THREAD_LOADING]) {
      expect(read(page)).not.toContain("mx-auto w-full max-w-xl");
    }
  });

  /**
   * A skeleton at a different measure from the page it stands in for is a
   * sideways layout jump on every navigation into the segment — which is the
   * one thing a `loading.tsx` exists to prevent.
   */
  it("hand their loading skeletons the same column", () => {
    for (const loading of THREAD_LOADING) {
      expect(read(loading)).toContain("THREAD_MEASURE_CLASS");
    }
  });

  /**
   * The migration moved `FlashParams` and the notice blocks inside the shell.
   * Which query params each page consumes is its `?notice=`/`?saved=`/`?error=`
   * contract, and 7a changes no route's behavior — so the lists are pinned
   * where the move could have dropped one.
   */
  it("keep their one-shot query-param contracts", () => {
    expect(read("app/(token)/ready/[token]/_components/DiverReadinessPage.tsx")).toContain(
      'params={["saved", "error", "pay", "booked"]}',
    );
    expect(read("app/(token)/waivers/[token]/WaiverSigningForm.tsx")).toContain(
      'params={["saved", "error", "field", "at"]}',
    );
    expect(read("app/(token)/claim/[token]/page.tsx")).toContain('params={["error"]}');
  });
});

describe("the doors keep max-w-md", () => {
  it("is what entryMainClass('sm') still returns", () => {
    expect(entryMainClass("sm")).toContain("max-w-md");
    expect(entryMainClass("sm")).not.toContain("max-w-xl");
    // `lg` (onboarding's two-section form) is the one door at the thread's
    // width, and that predates this slice.
    expect(entryMainClass("lg")).toContain("max-w-xl");
  });

  /**
   * `/verify` and `/reset-password` are deliberately **not** thread pages: they
   * are account lifecycle, not a booking, and the thread's measure does not
   * reach them.
   */
  it("still hold /verify and /reset-password", () => {
    for (const page of [
      "app/(token)/verify/[token]/page.tsx",
      "app/(token)/reset-password/[token]/page.tsx",
    ]) {
      const source = read(page);
      expect(source).toContain("EntryShell");
      expect(source).not.toContain("ThreadShell");
    }
  });

  it("renders one h1 at the shell's title size at either width", () => {
    for (const width of ["sm", "lg"] as const) {
      const { container, unmount } = render(
        <EntryShell width={width} title="Sign in">
          <p>form</p>
        </EntryShell>,
      );
      const headings = screen.getAllByRole("heading", { level: 1 });
      expect(headings).toHaveLength(1);
      expect(container.querySelector("h1")?.className).toContain(SHELL_TITLE_CLASS);
      unmount();
    }
  });

  it("spells the eyebrow from the shared constant", () => {
    const { container } = render(
      <EntryShell eyebrow="Founding shop" title="Onboard">
        <p>form</p>
      </EntryShell>,
    );
    expect(container.querySelector("header p")?.className).toContain(EYEBROW_CLASS);
  });

  /**
   * A skeleton wider or narrower than the shell that replaces it is a sideways
   * jump on every navigation into the door, and two width-mismatched loading
   * files were found exactly that way. The frame is shared constants, so the
   * drift is structurally impossible — this holds the wiring.
   */
  it("hands the pending EntryShell the identical frame", () => {
    for (const width of ["sm", "lg"] as const) {
      const shell = render(
        <EntryShell width={width} title="Sign in">
          <p>form</p>
        </EntryShell>,
      );
      const shellMain = shell.container.querySelector("main")?.className;
      shell.unmount();
      const skeleton = render(<EntryShell pending width={width} fields={["email"]} />);
      expect(skeleton.container.querySelector("main")?.className).toBe(shellMain);
      skeleton.unmount();
    }
  });
});

/**
 * Flat at rest (20260827-clearwater-surface-language, decision 1): a shadow
 * means "this floats above the page", and a terminal outcome is the page.
 */
describe("the terminal outcomes are flat", () => {
  it("EntryDone renders no shadow", () => {
    const { container } = render(
      <EntryDone
        glyph="expired"
        title="This link has expired"
        text="Ask the shop for a fresh one."
      />,
    );
    expect(container.innerHTML).not.toMatch(/shadow-/);
  });

  it("ExpiredLinkCard renders no shadow", () => {
    const { container } = render(
      <ExpiredLinkCard title="This link isn’t available" text="Ask the shop for a fresh one." />,
    );
    expect(container.innerHTML).not.toMatch(/shadow-/);
  });

  it("neither gains accent ink", () => {
    const done = render(<EntryDone glyph="expired" title="Expired" text="Ask the shop." />);
    expect(done.container.innerHTML).not.toMatch(/accent/);
    done.unmount();
    const expired = render(<ExpiredLinkCard title="Expired" text="Ask the shop." />);
    // The one coral on a shopless dead link is the brand's own stop in the
    // DiveDay lockup above it, the same lockup the sign-in door
    // wears: identity, not a moment spent on furniture. Nothing else carries it.
    const main = expired.container.querySelector("main");
    const lockup = main?.firstElementChild;
    expect(lockup?.textContent).toBe("DiveDay.");
    lockup?.remove();
    expect(expired.container.innerHTML).not.toMatch(/accent/);
  });

  /**
   * D6, the rescue: the expired-link family keeps the way onward a caller
   * hands it (the email-me-a-fresh-link button) above the shop's contact line.
   */
  it("ExpiredLinkCard still carries a caller's way forward", () => {
    render(
      <ExpiredLinkCard title="Expired" text="Ask the shop.">
        <button type="button">Email me a fresh link</button>
      </ExpiredLinkCard>,
    );
    expect(screen.getByRole("button", { name: "Email me a fresh link" })).toBeTruthy();
  });

  /**
   * UX audit #28: a dead link that resolves no shop was a blank page with a
   * clock on it. DiveDay's wordmark says whose page it is; a link that names
   * its shop is the shop's page, and wears no DiveDay lockup over it.
   */
  it("ExpiredLinkCard wears DiveDay's wordmark only when it has no shop to name", () => {
    const { container, unmount } = render(
      <ExpiredLinkCard
        title="This link isn’t available"
        text="Ask your dive shop for a fresh link."
      />,
    );
    expect(container.textContent).toMatch(/^DiveDay\./);
    unmount();
    const named = render(
      <ExpiredLinkCard
        title="Expired"
        text="Ask the shop."
        shop={{ name: "Blue Mantis Divers", contactEmail: null, contactPhone: null }}
        t={diverTranslator("en-US")}
      />,
    );
    expect(named.container.textContent).not.toContain("DiveDay.");
    expect(named.container.textContent).toContain("Blue Mantis Divers");
  });

  /**
   * UX review 2026-10-10, item 11: the shopless card ended on "Ask your dive
   * shop for a fresh link" with nothing to tap. It now has DiveDay's door; a
   * card that names its shop offers the shop's contact and never DiveDay's.
   */
  it("ExpiredLinkCard gives a shopless dead link a door, and a shop's never DiveDay's", () => {
    const t = diverTranslator("en-US");
    const { unmount } = render(
      <ExpiredLinkCard
        title="This link isn’t available"
        text="Ask your dive shop for a fresh link."
        t={t}
      />,
    );
    expect(screen.getByRole("link", { name: "Go to DiveDay" }).getAttribute("href")).toBe("/");
    unmount();
    render(
      <ExpiredLinkCard
        title="Expired"
        text="Ask the shop."
        shop={{ name: "Blue Mantis Divers", contactEmail: "desk@example.com", contactPhone: null }}
        t={t}
      />,
    );
    expect(screen.queryByRole("link", { name: "Go to DiveDay" })).toBeNull();
    expect(screen.getByRole("link", { name: "Contact Blue Mantis Divers" })).toBeTruthy();
  });
});

/**
 * The 404s and the error boundaries join the ramp and nothing else: measure and
 * type only, the same words from the same keys.
 */
describe("the backstops ramp without changing a word", () => {
  it("say the page's name at the shell's size", () => {
    for (const file of [
      "app/not-found.tsx",
      "app/s/[shopSlug]/not-found.tsx",
      "components/ErrorPage.tsx",
    ]) {
      expect(read(file)).toContain("SHELL_TITLE_CLASS");
    }
  });

  it("still resolve the same message keys", () => {
    const root = read("app/not-found.tsx");
    for (const key of ["notFound.heading", "notFound.body", "notFound.backHome"]) {
      expect(root).toContain(key);
    }
    const shop = read("app/s/[shopSlug]/not-found.tsx");
    for (const key of ["notFound.shop.heading", "notFound.shop.action"]) {
      expect(shop).toContain(key);
    }
  });
});

/**
 * The foot of a thread page — the cancel door on `/ready`, the forget form on
 * `/shelf` — opens under its rule at one inset. It sat 20px under its rule
 * (`pt-5`) in one place and 24 in another (K-156). One spelling now.
 */
describe("the thread's foot section", () => {
  it("opens under its rule at the thread's one hairline-section inset", () => {
    expect(THREAD_FOOT_SECTION_CLASS).toBe("border-t border-border pt-6");
  });
});
