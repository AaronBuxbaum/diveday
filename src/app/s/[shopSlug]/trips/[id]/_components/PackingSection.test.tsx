// @vitest-environment jsdom

import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { DEMO_SHOP_DESK } from "@/db/seed/shop-brand";
import { DEFAULT_DIVER_LOCALE } from "@/i18n/settings";
import { DRAFT_SYSTEM } from "@/lib/ai/assists/inbox";
import { PackingSection } from "./PackingSection";
import type { Shop, Trip } from "./types";

/** The Ready page has no conditions card, so suit advice belongs here when temperature is recorded. */

afterEach(cleanup);

const shop = {
  timezone: "America/New_York",
  packingList: ["Swimsuit and towel"],
  rentalItems: [],
  rentalPricing: { setCents: null, perItemCents: {}, nitroxCents: null },
  briefingMinutes: 15,
  temperatureUnit: "celsius",
  dockCallMinutes: 30,
  surfaceIntervalMinutes: 60,
  bottomTimeMinutes: 45,
} as unknown as Shop;

function renderPacking(overrides: { waterTemperatureC: number | null }) {
  const trip = {
    startsAt: new Date("2026-08-12T12:00:00Z"),
    endsAt: new Date("2026-08-12T16:00:00Z"),
    plannedDives: 2,
    waterTemperatureC: overrides.waterTemperatureC,
  } as Trip;
  return render(
    <PackingSection
      shop={shop}
      trip={trip}
      multiDay={false}
      holdsCertification={false}
      locale={DEFAULT_DIVER_LOCALE}
    />,
  );
}

describe("PackingSection — its place on the page", () => {
  it("brings no outer margin of its own", () => {
    // `/ready` sets its sections 40px apart once, with `space-y-10`; a
    // built-in `mt-10` here was one of five per-child margins that stepped the
    // column 32, 24 and 40 (K-233).
    const { container } = renderPacking({ waterTemperatureC: null });
    expect(container.querySelector("section")?.className ?? "").not.toMatch(/(^|\s)m[ty]?-/);
  });
});

describe("PackingSection — the exposure-suit line", () => {
  it("names the suit when water temperature is recorded", () => {
    // The `/ready/[token]` case: no card on the page, so this is the only
    // chance a diver gets to be told what to bring for 19°C water.
    renderPacking({ waterTemperatureC: 19 });
    expect(screen.getByText(/7 mm full suit/i)).toBeInTheDocument();
  });

  it("says nothing when nobody has recorded a temperature", () => {
    renderPacking({ waterTemperatureC: null });
    expect(screen.queryByText(/mm/)).not.toBeInTheDocument();
    // …but the rest of the packing list is untouched, so a silent suit line is
    // not a section that failed to render.
    expect(screen.getByText("Swimsuit and towel")).toBeInTheDocument();
  });
});

/** Issue #704 slice 2: show the departure's meeting point alongside its dock-day rhythm. */
describe("PackingSection — the dock-day rhythm's meeting point", () => {
  function renderRhythm(overrides: {
    meetingPointLabel: string | null;
    meetingPointAddress: string | null;
  }) {
    const trip = {
      startsAt: new Date("2026-08-12T12:00:00Z"),
      endsAt: new Date("2026-08-12T16:00:00Z"),
      plannedDives: 2,
      waterTemperatureC: null,
      course: null,
      diveMode: "boat",
      meetingPointLabel: overrides.meetingPointLabel,
      meetingPointAddress: overrides.meetingPointAddress,
    } as unknown as Trip;
    return render(
      <PackingSection
        shop={shop}
        trip={trip}
        multiDay={false}
        holdsCertification={false}
        locale={DEFAULT_DIVER_LOCALE}
      />,
    );
  }

  it("names the meeting point beside the arrival line, with its address", () => {
    renderRhythm({ meetingPointLabel: "North Jetty Marina", meetingPointAddress: "12 Dock Rd" });
    expect(screen.getByText(/North Jetty Marina/)).toBeInTheDocument();
    expect(screen.getByText(/12 Dock Rd/)).toBeInTheDocument();
  });

  it("names the meeting point alone when no address is on file", () => {
    renderRhythm({ meetingPointLabel: "North Jetty Marina", meetingPointAddress: null });
    expect(screen.getByText("North Jetty Marina")).toBeInTheDocument();
  });

  it("centers each step's circle on its time's line", () => {
    // The 24px circle sat `top-0.5` beside a 20px `text-sm` line, so its
    // centre fell 14px down the row against the time's 10: the circles hung
    // 3–4px below their times on every row (K-160). One 24px line box for the
    // time and its label, and the circle at the row's top, share a centre at
    // 12 — with no nudge left to compensate for.
    const { container } = renderRhythm({ meetingPointLabel: null, meetingPointAddress: null });
    const rows = container.querySelectorAll("ol > li");
    expect(rows.length).toBeGreaterThan(0);
    for (const row of rows) {
      const circle = row.querySelector(".rounded-full");
      expect(circle).toHaveClass("size-6", "top-0");
      expect(circle).not.toHaveClass("top-0.5");
      const [time, label] = row.querySelectorAll(":scope > div:not(.absolute) > span");
      expect(time).toHaveClass("leading-6");
      expect(label).toHaveClass("leading-6");
    }
  });

  it("says nothing extra when the departure has no meeting point of its own", () => {
    renderRhythm({ meetingPointLabel: null, meetingPointAddress: null });
    expect(screen.queryByText(/North Jetty/)).not.toBeInTheDocument();
  });
});

/**
 * **No logbook for a student with nothing to log** (issue #2795). The shop's
 * own flag decides whether a logbook is suggested at all; on a try-dive session
 * it is left off for a student holding no certification. An Open Water student
 * keeps it: training dives are logged. Never decided by finding "Logbook" in
 * the shop's free-text list.
 */
describe("PackingSection — the logbook line", () => {
  function renderBring(options: {
    packingLogbook: boolean;
    course: boolean;
    intro?: boolean;
    holdsCertification: boolean;
  }) {
    const trip = {
      startsAt: new Date("2026-08-12T12:00:00Z"),
      endsAt: new Date("2026-08-12T16:00:00Z"),
      plannedDives: 2,
      waterTemperatureC: null,
      course: options.course
        ? {
            includedRentalKinds: ["bcd", "regulator", "weights"],
            isIntroCourse: options.intro ?? true,
          }
        : null,
    } as unknown as Trip;
    return render(
      <PackingSection
        shop={{ ...shop, packingLogbook: options.packingLogbook } as Shop}
        trip={trip}
        multiDay={false}
        holdsCertification={options.holdsCertification}
        locale={DEFAULT_DIVER_LOCALE}
      />,
    );
  }

  it("suggests a logbook on an ordinary departure", () => {
    renderBring({ packingLogbook: true, course: false, holdsCertification: false });
    expect(screen.getByText("Logbook")).toBeInTheDocument();
    expect(screen.getByText("Swimsuit and towel")).toBeInTheDocument();
  });

  it("leaves it off for an uncertified student on a try-dive session", () => {
    renderBring({ packingLogbook: true, course: true, holdsCertification: false });
    expect(screen.queryByText("Logbook")).not.toBeInTheDocument();
  });

  // #4896: the shop's own list stays on a course (a boat day needs its
  // seasickness supplies); only the boat name goes.
  it("keeps the shop's bring list on a course as on a charter", () => {
    renderBring({ packingLogbook: true, course: true, holdsCertification: false });
    expect(screen.getByText("Swimsuit and towel")).toBeInTheDocument();
  });

  it("keeps it for a certified diver on a try-dive", () => {
    renderBring({ packingLogbook: true, course: true, holdsCertification: true });
    expect(screen.getByText("Logbook")).toBeInTheDocument();
  });

  it("leaves it off for an uncertified Open Water student too", () => {
    renderBring({ packingLogbook: true, course: true, intro: false, holdsCertification: false });
    expect(screen.queryByText("Logbook")).not.toBeInTheDocument();
  });

  it("keeps it for a certified diver on an Open Water course", () => {
    renderBring({ packingLogbook: true, course: true, intro: false, holdsCertification: true });
    expect(screen.getByText("Logbook")).toBeInTheDocument();
  });

  it("never suggests one the shop has switched off", () => {
    renderBring({ packingLogbook: false, course: false, holdsCertification: true });
    expect(screen.queryByText("Logbook")).not.toBeInTheDocument();
  });
});

/** **"Bring" and "Provided" follow what the course fee includes** (issue #2796). */
describe("PackingSection — a course's included gear", () => {
  function renderCourse(includedRentalKinds: string[], includedPersonalGear: string[] = []) {
    const trip = {
      startsAt: new Date("2026-08-12T12:00:00Z"),
      endsAt: new Date("2026-08-12T16:00:00Z"),
      plannedDives: 2,
      waterTemperatureC: null,
      course: { includedRentalKinds, includedPersonalGear, isIntroCourse: false },
    } as unknown as Trip;
    return render(
      <PackingSection
        shop={{ ...shop, packingLogbook: false } as Shop}
        trip={trip}
        multiDay={false}
        holdsCertification={false}
        locale={DEFAULT_DIVER_LOCALE}
      />,
    );
  }

  const column = (heading: string) =>
    screen.getByRole("heading", { name: heading }).parentElement?.textContent ?? "";

  it("asks the student to bring mask and fins when the fee is the scuba unit", () => {
    renderCourse(["bcd", "regulator", "weights"]);
    expect(column("Bring")).toContain("Mask");
    expect(column("Bring")).toContain("Fins");
    expect(column("We provide")).toContain("Scuba unit (BCD, regulator, tank, weights)");
  });

  it("puts supplied personal kit under Provided instead of Bring", () => {
    renderCourse(["mask", "fins"], ["snorkel", "boots"]);
    expect(column("We provide")).toContain("Snorkel");
    expect(column("We provide")).toContain("Boots");
    expect(column("Bring")).toContain("Swimsuit and towel");
    expect(column("Bring")).not.toMatch(/Snorkel|Boots/);
  });

  it("moves mask, fins and the wetsuit under Provided when the fee includes them", () => {
    renderCourse(["bcd", "regulator", "wetsuit", "mask", "fins", "weights"]);
    expect(column("We provide")).toContain("Wetsuit");
    expect(column("We provide")).toContain("Mask");
    expect(column("We provide")).toContain("Fins");
    expect(column("Bring")).not.toContain("Mask");
    expect(column("Bring")).toContain("Snorkel");
    expect(column("Bring")).toContain("Boots");
  });
});

/** Demo defaults must use the same course-aware bag on phone and paper. */
describe("PackingSection — demo course context", () => {
  function renderDemo(intro: boolean) {
    const trip = {
      startsAt: new Date("2026-08-12T12:00:00Z"),
      endsAt: new Date("2026-08-12T16:00:00Z"),
      plannedDives: 2,
      waterTemperatureC: null,
      course: intro ? { includedRentalKinds: [], isIntroCourse: true } : null,
    } as unknown as Trip;
    return render(
      <PackingSection
        shop={{ ...shop, ...DEMO_SHOP_DESK, packingLogbook: true } as Shop}
        trip={trip}
        multiDay={false}
        holdsCertification={false}
        locale={DEFAULT_DIVER_LOCALE}
      />,
    );
  }
  it("suggests the logbook once on an ordinary demo departure", () => {
    renderDemo(false);
    expect(
      screen.getAllByRole("listitem").filter((item) => /logbook/i.test(item.textContent ?? "")),
    ).toHaveLength(1);
  });
  it("asks an uncertified try-diver for neither a certification card nor a logbook", () => {
    renderDemo(true);
    expect(screen.queryByText(/certification card|logbook/i)).not.toBeInTheDocument();
    expect(screen.getByText("Swimsuit and towel")).toBeInTheDocument();
  });
  it("gives no blanket medicine timing advice on the packing list or in reply notes", () => {
    renderDemo(false);
    expect(screen.queryByText(/tablets.*night before/i)).not.toBeInTheDocument();
    expect(DEMO_SHOP_DESK.replyNotes).not.toMatch(/medicine.*night before/i);
    expect(DRAFT_SYSTEM).toContain("do not give any medical opinion");
  });
});
