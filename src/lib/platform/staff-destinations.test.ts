import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { STAFF_DESTINATION_COVERAGE } from "@/lib/shop-setup/feature-coverage";
import {
  ALL_SWITCHES_ON,
  type ShopSwitch,
  type ShopSwitchesOn,
} from "@/lib/shop-setup/shop-features";
import {
  currentStaffDestination,
  currentStaffSection,
  isStaffDestinationPage,
  STAFF_DESTINATION_LABEL_KEYS,
  STAFF_DESTINATION_TITLE_KEYS,
  STAFF_DESTINATIONS,
  type StaffDestinationGates,
  type StaffDestinationId,
  type StaffNavOffers,
  staffDestination,
  staffDestinationHref,
  staffDestinationSuffix,
  staffNavSections,
  staffPaletteDestinations,
  staffSectionTabs,
  staffShopRoot,
  visibleStaffDestinations,
} from "./staff-destinations";

const owner: StaffDestinationGates = {
  waivers: true,
  reports: true,
  team: true,
  settings: true,
  boats: true,
  tripTags: true,
  safetyChecklist: true,
};
const crew: StaffDestinationGates = {
  waivers: false,
  reports: false,
  team: false,
  settings: false,
  boats: false,
  tripTags: false,
  safetyChecklist: false,
};
const everything: StaffNavOffers = { gearFleet: true, switches: ALL_SWITCHES_ON };
/** A brand-new shop: no course, no fleet, every switch at its default. */
const newShop: StaffNavOffers = { gearFleet: false, switches: ALL_SWITCHES_ON };
const switchedOff = (...off: ShopSwitch[]): ShopSwitchesOn => ({
  ...ALL_SWITCHES_ON,
  ...Object.fromEntries(off.map((feature) => [feature, false])),
});

describe("the staff destination registry", () => {
  it("gives every destination a unique id and a unique URL", () => {
    const ids = STAFF_DESTINATIONS.map((destination) => destination.id);
    const urls = STAFF_DESTINATIONS.map(staffDestinationSuffix);
    expect(new Set(ids).size).toBe(ids.length);
    expect(new Set(urls).size).toBe(urls.length);
  });

  /**
   * **No destination is a *view* of another page any more.** Exactly one ever
   * was — "Not ready", behind `?view=departures` on the shop home — and it went
   * when the home became one chronological spine (ADR
   * 20260827-clearwater-surface-language, decision 4). A registry entry whose
   * URL is a query string on somebody else's page is a second palette row
   * landing where the first one already goes.
   */
  it("declares no destination as a query on another destination's path", () => {
    // The one query a destination may carry opens a panel on its page, an act
    // rather than a view ("Add one" is one grammar, #2737): `?add=` on an
    // index, `?call=1` on the shop home. Any other query is a view of a page,
    // which is not a destination.
    for (const destination of STAFF_DESTINATIONS) {
      const query = destination.suffix.split("?")[1];
      if (query === undefined) continue;
      expect(query, destination.id).toMatch(/^(?:add=[\w-]+|call=1)$/);
    }
  });

  it("files every destination under a section of the nav", () => {
    const sections = [
      "today",
      "schedule",
      "divers",
      "inbox",
      "money",
      "safety",
      "courses",
      "diveSites",
      "gear",
      "settings",
    ];
    for (const destination of STAFF_DESTINATIONS) {
      expect(sections, destination.id).toContain(destination.section);
    }
  });

  it("builds a shop-scoped href, with Today at the shop root", () => {
    const root = staffShopRoot("blue-mantis");
    expect(root).toBe("/shop/blue-mantis");
    const today = STAFF_DESTINATIONS.find((destination) => destination.id === "today");
    const orders = STAFF_DESTINATIONS.find((destination) => destination.id === "orders");
    if (!today || !orders) throw new Error("registry lost a destination");
    expect(staffDestinationHref(root, today)).toBe("/shop/blue-mantis");
    expect(staffDestinationHref(root, orders)).toBe("/shop/blue-mantis/orders");
  });
});

/**
 * **The eyebrow a page wears and the tab that led to it are one string.**
 *
 * Eight staff surfaces greeted a staffer with a name other than the one they
 * tapped, and four of them were doing the right thing through a *second copy*
 * of the word — `reviews.eyebrow` "Reviews" beside `shared.shopNavLinks.reviews`
 * "Reviews" (issue #824). These pin the join rather than the words: what
 * matters is that there is exactly one key per destination and that every page
 * reads it rather than a twin of it.
 */
describe("the one word per destination", () => {
  const bundle = (name: string) =>
    JSON.parse(
      readFileSync(
        path.join(
          import.meta.dirname,
          "..",
          "..",
          "i18n",
          "locales",
          "en-US",
          "staff",
          `${name}.json`,
        ),
        "utf8",
      ),
    ) as Record<string, unknown>;

  function resolve(key: string): unknown {
    const [namespace, ...rest] = key.split(".");
    if (!namespace) return undefined;
    let current: unknown = bundle(namespace);
    for (const step of rest) {
      if (typeof current !== "object" || current === null) return undefined;
      current = (current as Record<string, unknown>)[step];
    }
    return current;
  }

  it("has a label key for every destination, and no others", () => {
    expect(Object.keys(STAFF_DESTINATION_LABEL_KEYS).sort()).toEqual(
      STAFF_DESTINATIONS.map((destination) => destination.id).sort(),
    );
  });

  it("points every key at a real string in the staff bundle", () => {
    for (const key of Object.values(STAFF_DESTINATION_LABEL_KEYS)) {
      expect(typeof resolve(key), key).toBe("string");
    }
    for (const key of Object.values(STAFF_DESTINATION_TITLE_KEYS)) {
      expect(typeof resolve(key), key).toBe("string");
    }
  });

  /**
   * The whole point of the title record: a destination whose page calls itself
   * what the tab calls it does not belong in it, because the palette would
   * then match the same row twice for no gain.
   */
  it("only lists a title where the page genuinely calls itself something else", () => {
    for (const [id, titleKey] of Object.entries(STAFF_DESTINATION_TITLE_KEYS)) {
      const label = resolve(STAFF_DESTINATION_LABEL_KEYS[id as StaffDestinationId]);
      expect(resolve(titleKey), id).not.toBe(label);
    }
  });
});

describe("permission gating", () => {
  it("hides every gated destination from crew, in every consumer", () => {
    const gated = STAFF_DESTINATIONS.filter((destination) => destination.gate !== undefined).map(
      (destination) => destination.id,
    );
    // Neither the inbox nor Requests is on this list, and that pairing is the
    // point. The inbox's gate went on 2026-09-10 (issues #1505/#1518) and
    // Requests' on 2026-09-16 (issue #1679), both as H-20260724-staff-role-reach amendments and both
    // *deleted* rather than relaxed. The reason Requests carried one — a pile
    // of contact details for people who have not booked — stopped
    // distinguishing it the day the inbox began showing a stranger's address
    // and message to every live staff role.
    // The activity log (D5) takes the settings gate: owner and manager reading.
    expect(gated).toEqual([
      "signedWaivers",
      "reports",
      "promoCodes",
      "safety",
      "drills",
      "boats",
      "tripTags",
      "safetyChecklist",
      "team",
      "waivers",
      "activity",
      "settings",
    ]);

    const visible = visibleStaffDestinations(crew).map((destination) => destination.id);
    // The two consumers: the nav's sections and the search.
    const palette = staffPaletteDestinations(crew).map((destination) => destination.id);
    const nav = staffNavSections(crew, everything).map((entry) => entry.destination.id);

    for (const id of gated) {
      expect(visible).not.toContain(id);
      expect(palette).not.toContain(id);
      expect(nav).not.toContain(id);
    }
  });

  it("shows an owner everything", () => {
    expect(visibleStaffDestinations(owner)).toHaveLength(STAFF_DESTINATIONS.length);
  });

  it("gates promo codes on the same permission as reports", () => {
    const reportsOnly: StaffDestinationGates = {
      waivers: false,
      reports: true,
      team: false,
      settings: false,
      boats: false,
      tripTags: false,
      safetyChecklist: false,
    };
    const ids = visibleStaffDestinations(reportsOnly).map((destination) => destination.id);
    expect(ids).toContain("reports");
    expect(ids).toContain("promoCodes");
    expect(ids).not.toContain("waivers");
    expect(ids).not.toContain("team");
  });

  it("shows the crew every section it can open, and no Settings row", () => {
    // Money opens Orders, which is ungated; Settings' only door for the crew
    // is their own calendar feed, and a row called Settings opening that
    // would be a lie, so the row goes and the feed stays in the search.
    expect(staffNavSections(crew, everything).map((entry) => entry.section)).toEqual([
      "today",
      "schedule",
      "divers",
      "inbox",
      "money",
      "courses",
      "diveSites",
      "gear",
    ]);
  });
});

describe("what each consumer derives", () => {
  it("shows the sections in order, each opening its lead destination", () => {
    expect(
      staffNavSections(owner, everything).map((entry) => [entry.section, entry.destination.id]),
    ).toEqual([
      ["today", "today"],
      ["schedule", "board"],
      ["divers", "divers"],
      ["inbox", "inbox"],
      ["money", "orders"],
      ["safety", "safety"],
      ["courses", "courses"],
      ["diveSites", "diveSites"],
      ["gear", "gear"],
      ["settings", "settings"],
    ]);
    // And each row's destination is filed under the section it names.
    for (const { section, destination } of staffNavSections(owner, everything)) {
      expect(destination.section, destination.id).toBe(section);
    }
  });

  it("keeps Safety on the Reports gate: absent for crew, lit by its own path for the owner", () => {
    expect(staffNavSections(crew, everything).map((entry) => entry.section)).not.toContain(
      "safety",
    );
    expect(staffNavSections(owner, everything).map((entry) => entry.section)).toContain("safety");
    expect(
      currentStaffDestination("/shop/blue-mantis/safety", "/shop/blue-mantis", owner)?.id,
    ).toBe("safety");
  });

  // desk-ops-02 (#5069, Aaron 2026-12-03): the empty page is the door, so a new shop sees both.
  it("shows Courses and Gear to a new shop that has neither yet", () => {
    const sections = staffNavSections(owner, newShop).map((entry) => entry.section);
    expect(sections).toContain("courses");
    expect(sections).toContain("gear");
  });

  it("takes Courses and Gear away when the shop switches them off", () => {
    const off = { gearFleet: false, switches: switchedOff("courses", "workOrders") };
    const sections = staffNavSections(owner, off).map((entry) => entry.section);
    expect(sections).not.toContain("courses");
    expect(sections).not.toContain("gear");
    // A fleet of its own keeps Gear, whose register is core.
    const fleet = staffNavSections(owner, { ...off, gearFleet: true }).map((e) => e.section);
    expect(fleet).toContain("gear");
    // Both stay in the search.
    const palette = staffPaletteDestinations(owner).map((d) => d.id);
    expect(palette).toContain("courseFollowUp");
    expect(palette).toContain("gear");
  });

  it("files every destination under the section it lights", () => {
    const bySection = (section: string) =>
      visibleStaffDestinations(owner)
        .filter((destination) => destination.section === section)
        .map((destination) => destination.id);
    expect(bySection("today")).toEqual(["today"]);
    expect(bySection("schedule")).toEqual(["board", "addBooking", "staffing", "lostFound"]);
    expect(bySection("divers")).toEqual(["divers", "signedWaivers"]);
    expect(bySection("inbox")).toEqual(["inbox", "requests", "reviews"]);
    expect(bySection("money")).toEqual(["orders", "reports", "promoCodes"]);
    expect(bySection("safety")).toEqual(["safety", "drills"]);
    expect(bySection("courses")).toEqual(["courses", "courseFollowUp"]);
    expect(bySection("diveSites")).toEqual(["diveSites"]);
    expect(bySection("gear")).toEqual(["gear", "workOrders", "newWorkOrder", "rentOut"]);
    expect(bySection("settings")).toEqual([
      "boats",
      "tripTags",
      "safetyChecklist",
      "team",
      "waivers",
      "calendarFeed",
      "emailSettings",
      "security",
      "activity",
      "settings",
    ]);
  });

  /**
   * The widening of 2026-09-10 (issues #1505/#1518) read from the nav: Inbox
   * is a destination for the captain and the deckhand too, not only for the
   * desk. Asserted on its own rather than left to the gated-ids list
   * above, because that list would still pass if Inbox were dropped from the
   * registry outright.
   */
  it("gives the daily crew the Inbox too, not only owners", () => {
    expect(visibleStaffDestinations(crew).map((d) => d.id)).toContain("inbox");
    expect(staffPaletteDestinations(crew).map((d) => d.id)).toContain("inbox");
  });

  /**
   * And Requests beside it, since 2026-09-16 (issue #1679, the same H-20260724-staff-role-reach row).
   * Asserted on its own for the same reason Inbox is: the gated-ids list above
   * would still pass if Requests were dropped from the registry outright.
   *
   * The pairing is the whole argument. While Requests was gated and the inbox
   * was not, a captain was refused a page of people who asked for a Tuesday and
   * admitted, one tab across, to a page of strangers' addresses and messages
   * they could answer in the shop's name — so the privacy reason written on
   * this gate had stopped describing where DiveDay draws its lines.
   */
  it("gives the daily crew Requests beside the Inbox", () => {
    expect(visibleStaffDestinations(crew).map((d) => d.id)).toContain("requests");
    expect(staffPaletteDestinations(crew).map((d) => d.id)).toContain("requests");
  });

  it("offers the Crew view only to a shop that keeps a crew schedule", () => {
    // Off, `/staffing` redirects to the week, so a palette row would be a door
    // onto a page that is not there.
    expect(staffPaletteDestinations(owner, ALL_SWITCHES_ON).map((d) => d.id)).toContain("staffing");
    expect(
      staffPaletteDestinations(owner, switchedOff("crewSchedule")).map((d) => d.id),
    ).not.toContain("staffing");
  });

  it("puts Settings last in the whole registry, so no consumer can list it mid-menu", () => {
    expect(STAFF_DESTINATIONS.at(-1)?.id).toBe("settings");
    expect(staffPaletteDestinations(owner).at(-1)?.id).toBe("settings");
  });

  it("has no Close-out destination at all, and files Orders under Money", () => {
    // The evening is a state the shop home settles into, not a place to go
    // (H-20260827-close-out-remain-own). An entry pointing at the bare home would be a second row landing
    // on Today's own URL — the duplicate control principle 8 forbids — so this
    // registry holds nothing for it.
    expect(STAFF_DESTINATIONS.some((destination) => destination.suffix === "/close-out")).toBe(
      false,
    );
    const orders = STAFF_DESTINATIONS.find((destination) => destination.id === "orders");
    expect(orders?.section).toBe("money");
  });

  it("offers the search every destination the registry has", () => {
    const palette = staffPaletteDestinations(owner).map((d) => d.id);
    for (const destination of STAFF_DESTINATIONS) {
      expect(palette, destination.id).toContain(destination.id);
    }
  });

  it("declares the global Add-a-booking door here rather than in the palette", () => {
    // It used to be a hand-written item inside CommandPalette.tsx — a
    // destination living in one consumer and nowhere else, which is the drift
    // this registry exists to end. Palette-only on purpose: it is an action,
    // and the board keeps its own button for it.
    const addBooking = STAFF_DESTINATIONS.find((d) => d.id === "addBooking");
    if (!addBooking) throw new Error("registry lost the add-booking door");
    // No departure known yet: the shop home's panel and its picker (#2737).
    expect(addBooking.suffix).toBe("?call=1");
    expect(addBooking.section).toBe("schedule");
    expect(addBooking.gate).toBeUndefined();
    expect(staffDestinationHref(staffShopRoot("blue-mantis"), addBooking)).toBe(
      "/shop/blue-mantis?call=1",
    );
    // Seating a diver is front-desk work, not owner work, so the crew keeps it.
    expect(staffPaletteDestinations(crew).map((d) => d.id)).toContain("addBooking");
  });

  it("keeps a trip's detail page lit on Schedule, where the board is", () => {
    const board = STAFF_DESTINATIONS.find((destination) => destination.id === "board");
    expect(board?.suffix).toBe("/schedule/board");
    // `/trips` and a past day only: Staffing is its own destination, and a
    // page with a destination of its own lights that, never a borrowed claim.
    expect(board?.alsoMatch).toEqual(["/trips", "/schedule/day"]);
  });

  it("badges only the blocked count, on Today", () => {
    // The old Reviews badge became a row on Today's queue when Reviews left
    // the header — a queue's signal belongs on the page that ranks work, so
    // the nav carries exactly one number: divers who can't board.
    const badged = STAFF_DESTINATIONS.filter((destination) => destination.badge !== undefined);
    expect(badged.map((destination) => [destination.id, destination.badge])).toEqual([
      ["today", "blockers"],
    ]);
  });

  it("keeps the blocked-diver badge on exactly one destination", () => {
    // It moved from Not ready to Today when Not ready became Today's view.
    // Badging both would count the same divers twice in one header.
    const blocked = STAFF_DESTINATIONS.filter((d) => d.badge === "blockers");
    expect(blocked.map((d) => d.id)).toEqual(["today"]);
  });

  it("keeps no Not-ready entry now that the home is the day spine", () => {
    // It was a page, then a view of Today, and it is now neither: a diver who
    // cannot board is a row on the station of the boat waiting for them (ADR
    // 20260827-clearwater-surface-language, decision 4). Today carries the
    // blocked badge, and there is one row in the palette for one URL.
    expect(STAFF_DESTINATIONS.some((destination) => destination.id === ("blockers" as never))).toBe(
      false,
    );
    const today = STAFF_DESTINATIONS.find((destination) => destination.id === "today");
    expect(staffDestinationHref(staffShopRoot("blue-mantis"), today ?? ({} as never))).toBe(
      "/shop/blue-mantis",
    );
  });
});

/**
 * Both forms of the nav answer "which row reads as current?" through this one
 * function, so at most one section lights, from the most specific claim on the
 * page being looked at.
 */
describe("currentStaffDestination and the section it lights", () => {
  const root = staffShopRoot("blue-mantis");
  const current = (pathname: string, gates: StaffDestinationGates = owner) =>
    currentStaffDestination(pathname, root, gates)?.id ?? null;
  const section = (pathname: string, gates: StaffDestinationGates = owner) =>
    currentStaffSection(pathname, root, gates);

  it("lights Today only at the shop root", () => {
    expect(current(root)).toBe("today");
    // Today's href is the root, which must never claim the whole subtree —
    // every staff page starts with it.
    expect(current(`${root}/orders`)).toBe("orders");
  });

  it("lights a destination for its own subtree", () => {
    expect(current(`${root}/reviews`)).toBe("reviews");
    expect(current(`${root}/requests`)).toBe("requests");
    expect(current(`${root}/reports`)).toBe("reports");
    expect(current(`${root}/staffing`)).toBe("staffing");
  });

  it("gives the most specific claim the light: Team over Settings", () => {
    expect(current(`${root}/settings`)).toBe("settings");
    expect(current(`${root}/settings/team`)).toBe("team");
    expect(current(`${root}/me/calendar`)).toBe("calendarFeed");
    // Any other settings sub-page still reads as Settings.
    expect(current(`${root}/settings/export`)).toBe("settings");
  });

  it("lights a borrowed claim for a page with no destination of its own", () => {
    // Trip details are the board's detail views (`alsoMatch`).
    expect(current(`${root}/trips/42`)).toBe("board");
    expect(section(`${root}/trips/42`)).toBe("schedule");
    // A past day sits beside the board (issue #2662).
    expect(section(`${root}/schedule/day/2026-10-10`)).toBe("schedule");
  });

  it("never lights a destination the viewer cannot see", () => {
    // A crew member on a gated page (deep link, say) gets no false light —
    // the gated row is absent, and nothing else may claim the page.
    expect(current(`${root}/settings/team`, crew)).toBeNull();
    // But their own calendar feed, ungated, still lights.
    expect(current(`${root}/me/calendar`, crew)).toBe("calendarFeed");
    expect(current(`${root}/me/email`, crew)).toBe("emailSettings");
  });

  it("answers null off the registry's map", () => {
    expect(current(`${root}/nowhere`)).toBeNull();
    expect(section(`${root}/nowhere`)).toBeNull();
  });

  it("lights Settings for what a shop sets up, and Money for what it earns", () => {
    // The release and course forms are setup (Aaron, 2026-11-13); who has
    // signed is read in Divers; drills are Safety's tab.
    for (const suffix of ["/settings", "/settings/team", "/settings/waivers"]) {
      expect(section(`${root}${suffix}`), suffix).toBe("settings");
    }
    expect(section(`${root}/divers/waivers`)).toBe("divers");
    expect(section(`${root}/safety/drills`)).toBe("safety");
    for (const suffix of ["/orders", "/reports", "/promos"]) {
      expect(section(`${root}${suffix}`), suffix).toBe("money");
    }
  });

  it("lights Inbox for everything a diver says to the shop", () => {
    for (const suffix of ["/inbox", "/requests", "/reviews"]) {
      expect(section(`${root}${suffix}`), suffix).toBe("inbox");
    }
  });

  it("lights Gear for the register and every unit in it", () => {
    expect(section(`${root}/gear`)).toBe("gear");
    expect(section(`${root}/gear/some-unit-id`)).toBe("gear");
  });
});

/**
 * Settings became owner/manager work, which put the one page under it that is
 * *not* shop configuration at risk of disappearing with it: a staffer's own
 * calendar subscription is a personal feed of their own shifts, filed under
 * `/settings` by URL only.
 */
describe("the calendar subscription survives the settings gate", () => {
  it("stays reachable for a role that cannot open settings at all", () => {
    const ids = visibleStaffDestinations(crew).map((destination) => destination.id);
    expect(ids).not.toContain("settings");
    expect(ids).toContain("calendarFeed");
  });

  it("keeps its door in the search for that role", () => {
    expect(staffPaletteDestinations(crew).map((d) => d.id)).toContain("calendarFeed");
    // The staffer's own email settings, for the same reason: anyone may ask
    // for the Monday email.
    expect(staffPaletteDestinations(crew).map((d) => d.id)).toContain("emailSettings");
    expect(staffDestination("calendarFeed").section).toBe("settings");
  });

  it("hides settings and everything filed beneath it from the daily crew", () => {
    const ids = visibleStaffDestinations(crew).map((destination) => destination.id);
    expect(ids).not.toContain("settings");
    expect(ids).not.toContain("team");
  });
});

describe("one destination by id", () => {
  it("resolves, and throws on an id the registry lost", () => {
    expect(staffDestination("inbox").suffix).toBe("/inbox");
    expect(() => staffDestination("gone" as StaffDestinationId)).toThrow(/unregistered/);
  });
});

/**
 * **A section a reader is *in* versus a page a link *opens*.** The nav needs
 * both answers and they are not the same question — `currentStaffDestination`
 * resolves a subtree, so many staff URLs light a section whose link goes
 * somewhere else (#1938).
 */
describe("whether a destination's own link opens the page being read", () => {
  const root = staffShopRoot("blue-mantis");
  const owner: StaffDestinationGates = {
    waivers: true,
    reports: true,
    team: true,
    settings: true,
    boats: true,
    tripTags: true,
    safetyChecklist: true,
  };

  it("says yes on the destination's own href, for a root and a suffix alike", () => {
    // Today is the shop root, whose claim is exact; the board is a suffix below it.
    expect(isStaffDestinationPage(root, root, staffDestination("today"))).toBe(true);
    expect(isStaffDestinationPage(`${root}/schedule/board`, root, staffDestination("board"))).toBe(
      true,
    );
  });

  it("says no on a page the destination claims but does not open", () => {
    // The pair that decides the whole design. A departure *resolves* to the
    // board — `alsoMatch: ["/trips"]` — so Schedule is the right section to
    // light, and the board's link still opens somewhere else entirely.
    const departure = `${root}/trips/7f3a`;
    expect(currentStaffDestination(departure, root, owner)?.id).toBe("board");
    expect(isStaffDestinationPage(departure, root, staffDestination("board"))).toBe(false);

    // And the flat version of the same shape: the requests page lights Inbox,
    // whose link is the inbox.
    const requests = `${root}/requests`;
    expect(currentStaffSection(requests, root, owner)).toBe("inbox");
    expect(isStaffDestinationPage(requests, root, staffDestination("inbox"))).toBe(false);
  });

  it("says no one path segment past the destination's own", () => {
    // `/settings/team` is Team's page, not Settings' — the prefix claim that
    // makes `currentStaffDestination` work is exactly what this must not
    // inherit.
    expect(
      isStaffDestinationPage(`${root}/settings/team`, root, staffDestination("settings")),
    ).toBe(false);
    expect(isStaffDestinationPage(`${root}/settings/team`, root, staffDestination("team"))).toBe(
      true,
    );
  });
});

describe("a switched-off feature leaves every list", () => {
  // Every destination tied to a switch, by that switch (`feature-coverage.ts`).
  const tied = Object.entries(STAFF_DESTINATION_COVERAGE).flatMap(([id, coverage]) =>
    typeof coverage === "string" && coverage !== "divingOptions"
      ? [[id as StaffDestinationId, coverage] as const]
      : [],
  );

  it.each(tied)("drops %s from the palette when %s is off", (id, feature) => {
    expect(staffPaletteDestinations(owner, ALL_SWITCHES_ON).map((d) => d.id)).toContain(id);
    expect(staffPaletteDestinations(owner, switchedOff(feature)).map((d) => d.id)).not.toContain(
      id,
    );
  });

  it("drops Reviews and Requests from the Inbox tabs when they are off", () => {
    const tabs = (switches: ShopSwitchesOn) =>
      staffSectionTabs("inbox", owner, switches).map((d) => d.id);
    expect(tabs(ALL_SWITCHES_ON)).toEqual(["inbox", "requests", "reviews"]);
    expect(tabs(switchedOff("reviews"))).toEqual(["inbox", "requests"]);
    expect(tabs(switchedOff("dateRequests"))).toEqual(["inbox", "reviews"]);
  });

  it("drops Discounts from the Money tabs only when codes, deals and packages are all off, and Work orders from the Gear tabs", () => {
    const money = (switches: ShopSwitchesOn) =>
      staffSectionTabs("money", owner, switches).map((d) => d.id);
    expect(money(switchedOff("promoCodes"))).toEqual(["orders", "promoCodes", "reports"]);
    expect(money(switchedOff("promoCodes", "lastMinuteList"))).toContain("promoCodes");
    expect(money(switchedOff("promoCodes", "lastMinuteList", "divePackages"))).toEqual([
      "orders",
      "reports",
    ]);
    expect(
      staffPaletteDestinations(
        owner,
        switchedOff("promoCodes", "lastMinuteList", "divePackages"),
      ).map((d) => d.id),
    ).not.toContain("promoCodes");
    expect(staffSectionTabs("gear", owner, switchedOff("workOrders")).map((d) => d.id)).toEqual([
      "gear",
    ]);
  });

  it("keeps the nav's sections but never leads one with a switched-off page", () => {
    const offers = { ...everything, switches: switchedOff("lostFound", "workOrders") };
    const ids = staffNavSections(owner, offers).map((entry) => entry.destination.id);
    expect(ids).toContain("gear");
    expect(ids).not.toContain("lostFound");
    expect(ids).not.toContain("workOrders");
  });
});

// desk-ops-09: one name for the section, Courses, led by the catalog.
it("leads Courses with the catalog and keeps follow-up as its second tab", () => {
  expect(staffNavSections(owner, everything).map((item) => item.destination.id)).toContain(
    "courses",
  );
  expect(currentStaffSection("/shop/blue/courses/follow-up", "/shop/blue", owner)).toBe("courses");
  expect(currentStaffSection("/shop/blue/dive-sites", "/shop/blue", owner)).toBe("diveSites");
  expect(staffSectionTabs("courses", owner, ALL_SWITCHES_ON).map((item) => item.id)).toEqual([
    "courses",
    "courseFollowUp",
  ]);
});
