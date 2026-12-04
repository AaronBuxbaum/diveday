import { describe, expect, it } from "vitest";
import { FEATURE_PAGE_SLUGS } from "@/lib/public-site/feature-pages";
import { MIGRATION_GUIDE_SLUGS } from "@/lib/public-site/migration-guides";
import {
  callHref,
  eventSource,
  featureSource,
  guideHref,
  guideOfSource,
  guideSource,
  scheduleAttributionHref,
  setUpHref,
  switchingHref,
} from "./funnel";

describe("eventSource", () => {
  it("keeps the tags the marketing pages actually emit", () => {
    expect(eventSource("pricing")).toBe("pricing");
    expect(eventSource("home-hero")).toBe("home-hero");
    expect(eventSource("switching-spreadsheet")).toBe("switching-spreadsheet");
  });

  it("keeps a tag for every registered switching guide", () => {
    // A new guide is a new funnel entry point the moment its page exists —
    // registering the guide is all that should be needed.
    for (const slug of MIGRATION_GUIDE_SLUGS) {
      expect(eventSource(guideSource(slug))).toBe(`switching-${slug}`);
    }
  });

  it("keeps a page's mid-page door distinct from the page itself", () => {
    // The whole reason a mid-page CTA gets its own tag: folded into the page's
    // one bucket, a door added to answer "one CTA at the bottom of ten
    // sections" can never be shown to have earned its place. `product-mid`
    // was retired with its card on 2026-10-05 and still reads as its own
    // bucket, so the history it collected holds.
    expect(eventSource("product-mid")).toBe("product-mid");
    expect(eventSource("product")).toBe("product");
    // The index door had its own bucket for the same reason, and kept it when
    // the door came out with the index band on 2026-10-05.
    expect(eventSource("product-index")).toBe("product-index");
    // Same split on the pricing page: its hero door and the door that closes
    // the objection layer answer different moments in the same visit.
    expect(eventSource("pricing-close")).toBe("pricing-close");
    // …and on `/about`, whose second position is the band where the page
    // manufactures its impulse: four rules, each ending in the demo action that
    // proves it. A reader who moved there is a different moment from one who
    // read the founder story, the concessions and the export terms first and
    // arrived at the closing band, so the two cannot share a bucket.
    expect(eventSource("about-rules")).toBe("about-rules");
    expect(eventSource("about-closing")).toBe("about-closing");
  });

  it("keeps each switching guide door distinct by position", () => {
    expect(guideSource("eve")).toBe("switching-eve");
    expect(guideSource("eve", "mid")).toBe("switching-eve-mid");
    expect(guideSource("eve", "close")).toBe("switching-eve-close");
    expect(eventSource("switching-eve-mid")).toBe("switching-eve-mid");
    expect(eventSource("switching-eve-close")).toBe("switching-eve-close");
    expect(eventSource("switching-spreadsheet-mid")).toBe("switching-spreadsheet-mid");
    expect(eventSource("switching-spreadsheet-close")).toBe("switching-spreadsheet-close");
  });

  // The concierge offer's door on every switching page became the set-up form
  // (2026-10-22); it sits a band above the closing pair, so it reads apart.
  it("keeps the concierge's set-up door distinct on every switching page", () => {
    expect(guideSource("eve", "concierge")).toBe("switching-eve-concierge");
    expect(eventSource("switching-eve-concierge")).toBe("switching-eve-concierge");
    expect(eventSource("switching-spreadsheet-concierge")).toBe("switching-spreadsheet-concierge");
  });

  it("keeps a tag for every feature page, its closing band apart", () => {
    // Which feature a shop owner opened the demo from is the question the
    // feature pages exist to answer, so each page is its own bucket, and its
    // hero and closing doors are two moments, as on every other page.
    for (const slug of FEATURE_PAGE_SLUGS) {
      expect(eventSource(featureSource(slug))).toBe(`feature-${slug}`);
      expect(eventSource(featureSource(slug, "close"))).toBe(`feature-${slug}-close`);
    }
    expect(featureSource("rental-gear", "close")).toBe("feature-rental-gear-close");
  });

  it("collapses a feature tag naming a page that does not exist", () => {
    expect(eventSource("feature-kiosk")).toBe("unknown");
    expect(eventSource("feature-waivers-mid")).toBe("unknown");
    expect(eventSource("feature-")).toBe("unknown");
  });

  it("collapses anything outside the vocabulary to unknown", () => {
    // The value reaches us from the visitor's own request, so free-form text
    // and markup collapse to one bucket rather than becoming event properties.
    expect(eventSource(undefined)).toBe("unknown");
    expect(eventSource(null)).toBe("unknown");
    expect(eventSource("")).toBe("unknown");
    expect(eventSource("Pricing Page")).toBe("unknown");
    expect(eventSource("<script>alert(1)</script>")).toBe("unknown");
    expect(eventSource(42)).toBe("unknown");
  });

  it("collapses a plausible near-miss rather than opening a second bucket", () => {
    // The failure this registry exists to prevent: a typo that reads like a
    // real page and quietly splits one page's numbers in two.
    expect(eventSource("prciing")).toBe("unknown");
    expect(eventSource("home-herp")).toBe("unknown");
    expect(eventSource("switching-eeve")).toBe("unknown");
  });
});

describe("switchingHref", () => {
  it("keeps the records band's two doors apart", () => {
    // The question the second door was added to answer (2026-08-15) is which
    // one a spreadsheet shop takes: the hub, which forks, or the guide direct.
    // One tag across both would answer it with a number that cannot be split.
    expect(switchingHref("/switching", "home-records")).toBe("/switching?from=home-records");
    expect(switchingHref("/switching/spreadsheet", "home-records-arriving")).toBe(
      "/switching/spreadsheet?from=home-records-arriving",
    );
  });

  it("tags the other pages' in-page switching doors", () => {
    // Until 2026-08-15 these two were bare hrefs, so `/switching/spreadsheet`
    // had one measurable inbound door and one invisible one — and the page the
    // invisible one sits on is `/product`, where a reader lands *after* the
    // homepage convinced them.
    expect(switchingHref("/switching/spreadsheet", "product-spreadsheet")).toBe(
      "/switching/spreadsheet?from=product-spreadsheet",
    );
    expect(switchingHref("/switching", "about-switching")).toBe("/switching?from=about-switching");
  });

  it("puts the fragment after the query, so the tag survives it", () => {
    // A hash before the `?` would make the query part of the fragment, and the
    // page view would carry no tag at all — the failure this helper exists to
    // make unrepresentable.
    expect(switchingHref("/switching/spreadsheet", "home-records-arriving", "columns")).toBe(
      "/switching/spreadsheet?from=home-records-arriving#columns",
    );
  });

  it("round-trips: every href it builds survives eventSource", () => {
    const href = switchingHref("/switching/spreadsheet", "home-records-arriving");
    expect(eventSource(href.split("=")[1])).toBe("home-records-arriving");
    // …including through a fragment, which the query string precedes.
    const anchored = switchingHref("/switching/spreadsheet", "home-records-arriving", "columns");
    expect(eventSource(new URL(anchored, "https://dive.day").searchParams.get("from"))).toBe(
      "home-records-arriving",
    );
    for (const source of ["product-spreadsheet", "about-switching"] as const) {
      const tagged = switchingHref("/switching", source);
      expect(eventSource(new URL(tagged, "https://dive.day").searchParams.get("from"))).toBe(
        source,
      );
    }
  });
});

describe("scheduleAttributionHref", () => {
  it("tags the schedule preview link with the shop and the page that sent the visitor", () => {
    expect(scheduleAttributionHref("blue-mantis", "home-hero")).toBe(
      "/s/blue-mantis?from=home-hero",
    );
  });

  it("round-trips: every href it builds survives eventSource", () => {
    const href = scheduleAttributionHref("blue-mantis", "home-hero");
    expect(eventSource(href.split("=")[1])).toBe("home-hero");
  });
});

describe("setUpHref", () => {
  it("opens the set-up form carrying the door's own tag, which eventSource keeps", () => {
    expect(setUpHref("pricing-close")).toBe("/get-set-up?from=pricing-close");
    const tag = new URL(setUpHref("about-work"), "https://dive.day").searchParams.get("from");
    expect(eventSource(tag)).toBe("about-work");
  });
});

describe("guideOfSource", () => {
  it("names the guide whose door a tag came from, at any position", () => {
    for (const slug of MIGRATION_GUIDE_SLUGS) {
      expect(guideOfSource(guideSource(slug))).toBe(slug);
      expect(guideOfSource(guideSource(slug, "mid"))).toBe(slug);
      expect(guideOfSource(guideSource(slug, "close"))).toBe(slug);
      expect(guideOfSource(guideSource(slug, "concierge"))).toBe(slug);
    }
  });

  it("names nothing for a page that is not a guide, or a crafted tag", () => {
    expect(guideOfSource("switching-hub")).toBeNull();
    expect(guideOfSource("switching-spreadsheet-close")).toBeNull();
    expect(guideOfSource("pricing")).toBeNull();
    expect(guideOfSource("switching-fareharbor-elsewhere")).toBeNull();
    expect(guideOfSource("switching-constructor")).toBeNull();
    expect(guideOfSource(undefined)).toBeNull();
    expect(guideOfSource(["switching-eve"])).toBeNull();
  });
});

describe("guideHref", () => {
  it("opens one guide carrying the door's own tag", () => {
    expect(guideHref("fareharbor", "setup-sent")).toBe("/switching/fareharbor?from=setup-sent");
  });
});

describe("callHref", () => {
  it("opens the founder's scheduling page and carries the door's tag", () => {
    expect(callHref("about-closing")).toBe(
      "https://calendar.app.google/weoxPQBhbZDviHCp9?utm_source=dive.day&utm_content=about-closing",
    );
  });
});
