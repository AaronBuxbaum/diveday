// source-read-ok: one test reads the pending class's `opacity: 0` from globals.css, which jsdom never applies; the capture's guard is run.
// @vitest-environment jsdom

import { cleanup, render } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  aMediaQueryList,
  anIntersectionEntry,
  anIntersectionObserver,
} from "@/test/browser-doubles";
import { readGlobalsCss } from "@/test/stylesheet";
import { SCROLL_BUDGET_MS } from "../../e2e/visual-budgets";
import { paintWholeDocument } from "../../e2e/visual-settle";
import {
  MarketingHeroMotion,
  MarketingReveal,
  MarketingSectionMotion,
  REVEAL_MARKER_ATTRIBUTE,
  REVEAL_READY_ATTRIBUTE,
} from "./MarketingReveal";

afterEach(cleanup);

/**
 * **A reveal that never fires leaves the page blank, and that is the whole risk.**
 *
 * `.marketing-reveal-pending` holds `opacity: 0` in its *base* style
 * (`globals.css`) and becomes visible only through the fill of the `rise-in`
 * animation its IntersectionObserver starts. So the pending class is not a
 * decoration — it is content withheld, returned only if the observer fires.
 *
 * On 2026-09-20 it did not, in the one place nobody was watching: the visual
 * suite. `MarketingSectionMotion` marks its sections in a **layout effect**, so
 * nothing is marked until the page hydrates, and `paintWholeDocument`'s
 * scroll-through — the thing that would trip the observer — had already swept an
 * unmarked page. `product-dark-vw-390`'s baseline became a hero, nine thousand
 * blank pixels and a footer, and because a pending section owns no animation,
 * `waitForEntranceAnimations` had nothing to commit and nothing to warn about.
 *
 * jsdom runs no IntersectionObserver and lays nothing out, so both are stubbed
 * here: what is under test is the *contract* — which elements are withheld, and
 * what returns them — rather than any geometry a browser has to answer for.
 */

/** Every element the stub has been asked to watch, and the callback to feed. */
type Observed = {
  targets: Element[];
  fire: (entries: { target: Element; isIntersecting: boolean }[]) => void;
};

function stubIntersectionObserver(): Observed {
  const state: Observed = { targets: [], fire: () => {} };
  class Stub {
    constructor(callback: IntersectionObserverCallback) {
      state.fire = (entries) =>
        callback(
          entries.map((entry) => anIntersectionEntry(entry.target, entry.isIntersecting)),
          anIntersectionObserver(),
        );
    }
    observe(target: Element) {
      state.targets.push(target);
    }
    unobserve(target: Element) {
      state.targets = state.targets.filter((candidate) => candidate !== target);
    }
    disconnect() {
      state.targets = [];
    }
    takeRecords() {
      return [];
    }
  }
  vi.stubGlobal("IntersectionObserver", Stub);
  return state;
}

/** jsdom reports every rect as zeros, so "below the fold" has to be said out loud. */
function placeSections(tops: number[]) {
  const main = document.createElement("main");
  for (const top of tops) {
    const section = document.createElement("section");
    section.getBoundingClientRect = () => new DOMRect(0, top, 0, 100);
    main.append(section);
  }
  document.body.append(main);
  return [...main.querySelectorAll("section")];
}

beforeEach(() => {
  document.body.innerHTML = "";
  // A 800px viewport, and no reader asking for stillness. Both are read at
  // mount and both change which branch the effect takes.
  vi.stubGlobal("innerHeight", 800);
  vi.stubGlobal("matchMedia", (query: string) => aMediaQueryList(query, false));
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("the marketing section reveal", () => {
  it("withholds only the sections that start below the fold", () => {
    const observer = stubIntersectionObserver();
    const [above, below] = placeSections([200, 1400]);

    render(<MarketingSectionMotion />);

    expect(above.className).not.toContain("marketing-reveal-pending");
    expect(below.className).toContain("marketing-reveal-pending");
    // Only the withheld one is watched: an observer that fires for a section
    // nobody hid would be work with nothing to return.
    expect(observer.targets).toEqual([below]);
  });

  /**
   * The load-bearing one. A section is *withheld* by the pending class, so the
   * intersection is the only thing that gives it back — and the visual suite's
   * blank chapters were exactly this callback never running.
   */
  it("gives a section back when the reader reaches it", () => {
    const observer = stubIntersectionObserver();
    const [below] = placeSections([1400]);

    render(<MarketingSectionMotion />);
    expect(below.className).toContain("marketing-reveal-pending");

    observer.fire([{ target: below, isIntersecting: true }]);

    expect(below.className).not.toContain("marketing-reveal-pending");
    expect(below.className).toContain("marketing-reveal-visible");
  });

  it("keeps withholding a section the reader has not reached", () => {
    const observer = stubIntersectionObserver();
    const [below] = placeSections([1400]);

    render(<MarketingSectionMotion />);
    observer.fire([{ target: below, isIntersecting: false }]);

    expect(below.className).toContain("marketing-reveal-pending");
  });

  /**
   * A reader who has asked for stillness must never be shown less. The CSS
   * kill-switch would return the content anyway, but withholding it in the
   * first place would make the page depend on a stylesheet to be readable.
   */
  it("withholds nothing at all when the reader asked for no motion", () => {
    const observer = stubIntersectionObserver();
    vi.stubGlobal("matchMedia", (query: string) =>
      aMediaQueryList(query, query.includes("reduced-motion")),
    );
    const sections = placeSections([200, 1400]);

    render(<MarketingSectionMotion />);

    for (const section of sections) {
      expect(section.className).not.toContain("marketing-reveal-pending");
    }
    expect(observer.targets).toEqual([]);
  });
});

describe("the hero's motion, which is the other polarity", () => {
  /**
   * `MarketingHeroMotion` fails the opposite way round, and the difference is
   * why `PENDING_REVEAL_SELECTOR` in `e2e/visual-settle.ts` names one class and
   * not both. Its animations hang off `.marketing-hero-motion-active`, so the
   * *inactive* state is the visible one: a hero whose observer never fires
   * loses an arrival and keeps its content. It fails to animate; the sections
   * above fail to appear. Pinned because a future refactor that moved the hero
   * to an `opacity: 0` base style would hand it the blank-capture bug, silently,
   * and the visual suite would not be watching for it.
   */
  it("never withholds its content, whether or not its observer fires", () => {
    stubIntersectionObserver();
    const { container } = render(
      <MarketingHeroMotion>
        <p>Nine divers, one boat.</p>
      </MarketingHeroMotion>,
    );

    const wrapper = container.firstElementChild;
    expect(wrapper?.className).toContain("marketing-hero-motion");
    expect(wrapper?.className).not.toContain("pending");
    expect(wrapper?.textContent).toBe("Nine divers, one boat.");
  });
});

/**
 * A page the capture's own settle can be run against: its in-page code runs in
 * this document, whose scroll, fonts and animations jsdom does not have. Each
 * scroll past the first screen is one pass down the page.
 */
function captureStage(options: { onScroll?: (y: number) => void } = {}) {
  const scrolls: number[] = [];
  vi.stubGlobal("scrollTo", (_x: number, y: number) => {
    scrolls.push(y);
    options.onScroll?.(y);
  });
  // Two 800px screens, so one pass is 0, 800 and back to 0.
  vi.spyOn(document.documentElement, "scrollHeight", "get").mockReturnValue(1600);
  Object.assign(document, { fonts: { ready: Promise.resolve() }, getAnimations: () => [] });
  const page = {
    url: () => "http://localhost/product",
    evaluate: async (run: (arg: unknown) => unknown, arg: unknown) => run(arg),
  };
  return {
    scrolls,
    passes: () => scrolls.filter((y) => y === 800).length,
    // @ts-expect-error -- the two members of a Playwright page the settle uses.
    shoot: () => paintWholeDocument(page),
  };
}

/** A chapter still withheld, drawn at the given size. */
function pendingSection(width: number, height: number) {
  const section = document.createElement("section");
  section.className = "marketing-reveal-pending";
  section.getBoundingClientRect = () => new DOMRect(0, 0, width, height);
  document.body.append(section);
  return section;
}

describe("the capture's own guard against a blank chapter", () => {
  it("tries to reveal a withheld section by scrolling again, then refuses the shot", async () => {
    pendingSection(390, 900);
    const stage = captureStage();
    // A `console.warn` is what the other settles do, and it is what let this
    // reach a baseline in the first place. This one has to throw.
    await expect(stage.shoot()).rejects.toThrow(
      /1 marketing section\(s\).*`\.marketing-reveal-pending` after 3 scroll-through/,
    );
    expect(stage.passes()).toBe(3);
  });

  it("takes the shot when the second pass reveals the section", async () => {
    const section = pendingSection(390, 900);
    const stage = captureStage({
      onScroll: (y) => {
        if (y === 800 && stage.passes() === 2) section.className = "marketing-reveal-visible";
      },
    });
    await expect(stage.shoot()).resolves.toBeUndefined();
    expect(stage.passes()).toBe(2);
  });

  /**
   * A zero-area `<section>` can never satisfy the observer's `threshold: 0.01`,
   * so it wears the pending class for the page's whole life while hiding
   * nothing. Neither the sweep nor the refusal may count it.
   */
  it("counts what a pending element hides, not how many wear the class", async () => {
    pendingSection(390, 0);
    const stage = captureStage();
    await expect(stage.shoot()).resolves.toBeUndefined();
    expect(stage.passes()).toBe(1);
  });

  it("still holds the base style the whole risk rests on", () => {
    // If this ever stops being `opacity: 0`, the guard above is guarding
    // nothing, and would refuse captures for a class that hides nothing.
    expect(readGlobalsCss()).toMatch(/\.marketing-reveal-pending\s*\{[^}]*opacity:\s*0/);
  });
});

/**
 * **The camera's half of the contract** (sourcery-ai on #1950).
 *
 * The tripwire alone could not close the race it was built for: hydration can
 * land between the last check and the shutter, marking sections hidden after
 * the guard has passed. A check placed later only narrows that window — it
 * cannot shut it, because nothing in the capture knew when the page had
 * *finished deciding*.
 *
 * So the page says. The marker is server-rendered, so its absence is an answer
 * rather than a page that has not got there yet; the stamp lands in every
 * branch the effect returns through, so the camera is never left waiting by the
 * case that had nothing to hide. Same contract as `ScrollToHash`'s
 * `data-hash-landed`.
 */
describe("the signal the camera waits on", () => {
  /** The stamp lands on the component's own marker, never on `<html>`. */
  const stampOf = (container: HTMLElement) =>
    container.querySelector(`[${REVEAL_MARKER_ATTRIBUTE}]`)?.hasAttribute(REVEAL_READY_ATTRIBUTE);

  it("marks the page as one that runs a reveal, before any script does", () => {
    stubIntersectionObserver();
    const { container } = render(<MarketingSectionMotion />);

    // Rendered output, not an effect: a server render carries this too, which
    // is the entire point — a camera can tell "will decide" from "nothing to
    // decide" without waiting on a signal that is never coming.
    expect(container.querySelector(`[${REVEAL_MARKER_ATTRIBUTE}]`)).not.toBeNull();
  });

  it("says when it has finished deciding what to withhold", () => {
    stubIntersectionObserver();
    placeSections([1400]);

    const { container } = render(<MarketingSectionMotion />);

    expect(stampOf(container)).toBe(true);
  });

  /**
   * The branches that withhold nothing are the ones a duration-based wait gets
   * wrong, so they are the ones worth pinning: a camera waiting on this must
   * not hang on a page that simply had nothing to hide.
   */
  it("says so even when it withholds nothing at all", () => {
    stubIntersectionObserver();
    placeSections([200]); // every section already above the fold

    const { container } = render(<MarketingSectionMotion />);

    expect(stampOf(container)).toBe(true);
  });

  it("says so for a reader who asked for no motion", () => {
    stubIntersectionObserver();
    vi.stubGlobal("matchMedia", (query: string) =>
      aMediaQueryList(query, query.includes("reduced-motion")),
    );
    placeSections([1400]);

    const { container } = render(<MarketingSectionMotion />);

    expect(stampOf(container)).toBe(true);
  });

  /**
   * **The landing page's flake.** `/` and the feature pages
   * withhold their chapters through the `MarketingReveal` wrapper, not
   * `MarketingSectionMotion`, and the wrapper used to carry neither the marker
   * nor the stamp. So the camera read "nothing to decide" off a page that was
   * about to hide three chapters, swept it before hydration, and the tripwire
   * then found all three still pending. Every wrapper is its own decision,
   * stamped on itself, so one wrapper hydrating cannot speak for another.
   */
  it("marks a wrapped chapter as a reveal, before any script does", () => {
    stubIntersectionObserver();
    const { container } = render(
      <MarketingReveal>
        <section>Roll call</section>
      </MarketingReveal>,
    );

    expect(container.firstElementChild?.hasAttribute(REVEAL_MARKER_ATTRIBUTE)).toBe(true);
  });

  it("stamps a wrapped chapter once it has decided, withheld or not", () => {
    stubIntersectionObserver();
    const below = HTMLElement.prototype.getBoundingClientRect;
    vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (
      this: HTMLElement,
    ) {
      return this.textContent === "Below" ? new DOMRect(0, 1400, 0, 0) : below.call(this);
    });

    const { container } = render(
      <>
        <MarketingReveal>
          <section>Above</section>
        </MarketingReveal>
        <MarketingReveal>
          <section>Below</section>
        </MarketingReveal>
      </>,
    );

    const [above, withheld] = [...container.children];
    expect(withheld?.className).toContain("marketing-reveal-pending");
    expect(above?.hasAttribute(REVEAL_READY_ATTRIBUTE)).toBe(true);
    expect(withheld?.hasAttribute(REVEAL_READY_ATTRIBUTE)).toBe(true);
  });
});

describe("the capture waits for that signal, and bounds every pass", () => {
  /** A page carries one marker per wrapped chapter, so the wait is for every one. */
  it("waits for every chapter to decide before it scrolls past", async () => {
    const markers = [document.createElement("div"), document.createElement("div")];
    for (const marker of markers) marker.setAttribute(REVEAL_MARKER_ATTRIBUTE, "");
    document.body.append(...markers);
    markers[0].setAttribute(REVEAL_READY_ATTRIBUTE, "");
    const stage = captureStage();

    const shot = stage.shoot();
    await new Promise((resolve) => setTimeout(resolve, 150));
    expect(stage.scrolls).toEqual([]);

    markers[1].setAttribute(REVEAL_READY_ATTRIBUTE, "");
    await shot;
    expect(stage.passes()).toBe(1);
  });

  /**
   * Bounded by the same deadline as everything else in that pass: a page that
   * never stamps must reach the tripwire, not hold the capture open.
   */
  it("starts no pass once the budget is spent", async () => {
    const marker = document.createElement("div");
    marker.setAttribute(REVEAL_MARKER_ATTRIBUTE, "");
    document.body.append(marker);
    let clock = 0;
    vi.spyOn(performance, "now").mockImplementation(() => {
      clock += SCROLL_BUDGET_MS;
      return clock;
    });
    vi.spyOn(console, "warn").mockImplementation(() => {});
    const stage = captureStage();
    await stage.shoot();
    // Only the landing at the top, which every capture ends on.
    expect(stage.scrolls).toEqual([0]);
  });

  it("ends a pass the budget ran out in without its reset", async () => {
    let clock = 0;
    vi.spyOn(performance, "now").mockImplementation(() => clock);
    const stage = captureStage({
      onScroll: (y) => {
        if (y === 800) clock = SCROLL_BUDGET_MS + 1;
      },
    });
    await stage.shoot();
    expect(stage.scrolls).toEqual([0, 800, 0]);
  });
});
