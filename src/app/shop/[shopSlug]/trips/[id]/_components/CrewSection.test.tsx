// @vitest-environment jsdom

import { cleanup, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { INSET_NOTE_BOX, INSET_NOTE_CLASS } from "@/components/ui/card";
import { staffTranslator } from "@/i18n/staff-messages";
import { instance } from "@/test/narrow";
import { renderStaff } from "@/test/staff-intl";
import { aStaffMember } from "@/test/staff-member";
import { CrewSection } from "./CrewSection";
import type { CrewNotes } from "./trip-crew-notes";
import type { StaffList } from "./types";

afterEach(cleanup);

const NO_STAFF: StaffList = [];

/**
 * The shop's own target ratio (ADR 20260820-shop-divemaster-ratio) is advice, and advice that is
 * being met is not news.
 */
describe("the shop's divemaster target", () => {
  const props = {
    tripId: "trip-1",
    staff: NO_STAFF,
    crewIds: [],
    crewRoles: {},
    onShiftIds: null,
    shopSlug: "blue-mantis",
    updateCrewAction: async () => ({ ok: true }),
  };

  it("says how short the departure is, without refusing anything", () => {
    renderStaff(
      <CrewSection
        {...props}
        crewGapCode="none"
        crewSchedule
        notes={{
          ...NO_NOTES,
          underTargetNote: "9 divers with no divemaster. Your 6:1 target wants 2 divemasters.",
        }}
      />,
    );
    expect(screen.getByText(/Your 6:1 target wants 2 divemasters/)).toBeTruthy();
  });

  it("says nothing at all once the target is met", () => {
    renderStaff(<CrewSection {...props} crewGapCode="none" crewSchedule notes={NO_NOTES} />);
    expect(screen.queryByText(/target wants/)).toBeNull();
  });

  /** **Every note in the crew list sits at one inset**. */
  it("draws its notes as the departure's other notes are drawn", () => {
    renderStaff(
      <CrewSection
        {...props}
        crewGapCode="no_instructor"
        crewSchedule
        notes={{
          ...NO_NOTES,
          underTargetNote: "9 divers with no divemaster.",
          languageGapNote: "Nobody on this crew speaks German.",
        }}
      />,
    );
    for (const text of ["9 divers with no divemaster.", "Nobody on this crew speaks German."]) {
      expect(screen.getByText(text).className).toBe(INSET_NOTE_CLASS);
    }
    const warning = screen.getByText(t("trips.crew.courseNeedsInstructor"));
    expect(warning).toHaveClass(...INSET_NOTE_BOX.split(" "), "bg-warning-tint");
    expect(warning).not.toHaveClass("px-4", "py-3");
  });
});

describe("a rating that lapses before the departure", () => {
  const props = {
    tripId: "trip-1",
    staff: NO_STAFF,
    crewIds: [],
    crewRoles: {},
    onShiftIds: null,
    shopSlug: "blue-mantis",
    updateCrewAction: async () => ({ ok: true }),
  };

  it("names who beside the instructor gap it opened", () => {
    renderStaff(
      <CrewSection
        {...props}
        crewGapCode="no_instructor"
        crewSchedule
        notes={{
          ...NO_NOTES,
          ratingLapsedNote: "Keiko Tanaka has a rating that isn’t current for this departure.",
        }}
      />,
    );
    expect(screen.getByText(t("trips.crew.courseNeedsInstructor"))).toBeTruthy();
    expect(
      screen.getByText("Keiko Tanaka has a rating that isn’t current for this departure.")
        .className,
    ).toBe(INSET_NOTE_CLASS);
  });

  it("does not claim booking is blocked when the roster has an instructor", () => {
    renderStaff(
      <CrewSection
        {...props}
        crewGapCode="no_instructor"
        bookingInstructorPresent
        crewSchedule
        notes={{ ...NO_NOTES, ratingLapsedNote: "Check the rating." }}
      />,
    );
    expect(screen.getByText("Check the rating.")).toBeTruthy();
    expect(screen.queryByText(t("trips.crew.courseNeedsInstructor"))).toBeNull();
  });

  it("says nothing when no rating lapses", () => {
    renderStaff(<CrewSection {...props} crewGapCode="none" crewSchedule notes={NO_NOTES} />);
    expect(screen.queryByText(/isn’t current for this departure/)).toBeNull();
  });
});

const CLASH = /^Also scheduled on /;
const NO_NOTES: CrewNotes = {
  overRatioWarning: null,
  underTargetNote: null,
  languageGapNote: null,
  ratingLapsedNote: null,
};
const t = staffTranslator("en-US");
const unassign = (name: string) => t("trips.crew.unassignAria", { name });
const roleOf = (name: string) => t("trips.crew.roleAria", { name });

/**
 * Both of the Crew section's empty states sit inside the About card, on its white: a box that also
 * stands on the bed faded a 30px shadow onto the card.
 */
describe("CrewSection's empty states", () => {
  const props = {
    tripId: "trip-1",
    crewIds: [],
    crewRoles: {},
    onShiftIds: null,
    shopSlug: "blue-mantis",
    crewGapCode: "none" as const,
    crewSchedule: true,
    notes: NO_NOTES,
    updateCrewAction: async () => ({ ok: true }),
  };
  const box = (text: string) => screen.getByText(text).closest(".border-dashed");

  it("casts no shadow onto the card when the shop has no staff on file", () => {
    renderStaff(<CrewSection {...props} staff={[]} />);
    expect(box(t("trips.crew.noCrew"))).toHaveClass("bg-transparent");
    expect(box(t("trips.crew.noCrew"))).not.toHaveClass("shadow-bed");
  });

  it("casts no shadow onto the card when nobody is assigned yet", () => {
    renderStaff(<CrewSection {...props} staff={[staffMember("s-1", "Ana Diaz")]} />);
    expect(box(t("trips.crew.notAssignedYet"))).toHaveClass("bg-transparent");
    expect(box(t("trips.crew.notAssignedYet"))).not.toHaveClass("shadow-bed");
  });
});

function staffMember(id: string, fullName: string, roles: string[] = ["instructor"]) {
  return aStaffMember({ id, fullName }, roles);
}

it("shows the assigned crew portrait beside the name and keeps a name-only fallback", () => {
  const dana = staffMember("dana", "Dana Reyes");
  dana.person.staffPhotoPath = "/demo-staff/dana-reyes.webp";
  const { container } = renderStaff(
    <CrewSection
      tripId="trip-1"
      staff={[dana, staffMember("sal", "Sal Moretti")]}
      crewIds={["dana", "sal"]}
      crewRoles={{}}
      onShiftIds={null}
      shopSlug="blue-mantis"
      crewGapCode="none"
      crewSchedule
      notes={NO_NOTES}
      updateCrewAction={async () => ({ ok: true })}
    />,
  );
  expect(screen.getByText("Dana Reyes")).toBeTruthy();
  expect(screen.getByText("Sal Moretti")).toBeTruthy();
  const images = container.querySelectorAll("img");
  expect(images).toHaveLength(1);
  expect(images[0]).toHaveAttribute("alt", "");
  expect(images[0]?.getAttribute("src")).toContain("dana-reyes.webp");
});

describe("CrewSection confirm-then-render", () => {
  it("doesn't show a newly assigned crew member until the server confirms the write", async () => {
    let resolveAction: (result: { ok: boolean }) => void = () => {};
    const pending = vi.fn(
      () =>
        new Promise<{ ok: boolean }>((resolve) => {
          resolveAction = resolve;
        }),
    );
    const staff: StaffList = [
      staffMember("staff-1", "Dana Reyes"),
      staffMember("staff-2", "Marcus Webb"),
    ];

    const section = (crewIds: string[]) => (
      <CrewSection
        tripId="trip-a"
        staff={staff}
        crewRoles={{}}
        crewIds={crewIds}
        onShiftIds={["staff-1"]}
        crewGapCode="none"
        shopSlug="blue-mantis"
        updateCrewAction={pending}
        crewSchedule
        notes={NO_NOTES}
      />
    );
    const { rerender } = renderStaff(section(["staff-1"]));

    await userEvent.selectOptions(screen.getByLabelText(t("trips.crew.assignLabel")), "staff-2");

    // A real user (or an e2e spec) reading the DOM right after clicking must never see "assigned"
    // before the write that makes it true has actually landed — a caller relying on that signal
    // (e.g. switching to a page that re-checks the same requirement server-side) could otherwise
    // outrun the mutation.
    expect(screen.queryByRole("button", { name: unassign("Marcus Webb") })).toBeNull();
    expect(pending).toHaveBeenCalledWith({
      tripId: "trip-a",
      change: { personId: "staff-2", operation: "assign" },
    });

    resolveAction({ ok: true });
    await waitFor(() => expect(pending).toHaveBeenCalledTimes(1));
    expect(screen.queryByRole("button", { name: unassign("Marcus Webb") })).toBeNull();
    rerender(section(["staff-1", "staff-2"]));
    expect(screen.getByRole("button", { name: unassign("Marcus Webb") })).toBeInTheDocument();
  });
});

describe("CrewSection per-trip role picker", () => {
  it("posts the job on this sailing through the same assign mutation, and only renders it once the server agrees", async () => {
    const calls: unknown[] = [];
    let resolveAction: (result: { ok: boolean }) => void = () => {};
    const action = vi.fn(({ change }: { tripId: string; change: unknown }) => {
      calls.push(change);
      return new Promise<{ ok: boolean }>((resolve) => {
        resolveAction = resolve;
      });
    });
    const staff: StaffList = [staffMember("staff-1", "Keiko Tanaka", ["divemaster"])];

    const section = (role: "captain" | null) => (
      <CrewSection
        tripId="trip-a"
        staff={staff}
        crewRoles={{ "staff-1": role }}
        crewIds={["staff-1"]}
        onShiftIds={["staff-1"]}
        crewGapCode="none"
        shopSlug="blue-mantis"
        updateCrewAction={action}
        crewSchedule
        notes={NO_NOTES}
      />
    );
    const { rerender } = renderStaff(section(null));

    const picker = screen.getByLabelText(roleOf("Keiko Tanaka"));
    expect(instance(picker, HTMLSelectElement).value).toBe("");
    await userEvent.selectOptions(picker, "captain");
    expect(calls).toEqual([{ personId: "staff-1", operation: "assign", tripRole: "captain" }]);

    resolveAction({ ok: true });
    rerender(section("captain"));
    expect(instance(screen.getByLabelText(roleOf("Keiko Tanaka")), HTMLSelectElement).value).toBe(
      "captain",
    );
  });

  it("keeps the shown role at what the server holds when the write is refused", async () => {
    const refusing = vi.fn(async () => ({ ok: false }));
    const staff: StaffList = [staffMember("staff-1", "Keiko Tanaka", ["divemaster"])];

    renderStaff(
      <CrewSection
        tripId="trip-a"
        staff={staff}
        crewRoles={{ "staff-1": "captain" }}
        crewIds={["staff-1"]}
        onShiftIds={["staff-1"]}
        crewGapCode="none"
        shopSlug="blue-mantis"
        updateCrewAction={refusing}
        crewSchedule
        notes={NO_NOTES}
      />,
    );

    const picker = screen.getByLabelText(roleOf("Keiko Tanaka"));
    await userEvent.selectOptions(picker, "divemaster");
    // The supervision ratio reads this field, so a refused write must never
    // leave the screen claiming a job the server did not accept.
    await screen.findByRole("alert");
    expect(instance(screen.getByLabelText(roleOf("Keiko Tanaka")), HTMLSelectElement).value).toBe(
      "captain",
    );
  });
});

/**
 * **The role select stands level with the remove square beside it.** The select was the stacked
 * field's 44px at 14px type beside an `icon` square's 48px: a row with a text control in it is an
 * `md` row, and a control's type is 16px at every size.
 */
describe("CrewSection control sizes", () => {
  it("draws the role select at md beside its md remove square, and every select at 16px", () => {
    const staff: StaffList = [
      staffMember("staff-1", "Keiko Tanaka", ["divemaster"]),
      staffMember("staff-2", "Ana Souza", ["captain"]),
    ];
    renderStaff(
      <CrewSection
        tripId="trip-a"
        staff={staff}
        crewRoles={{ "staff-1": null }}
        crewIds={["staff-1"]}
        onShiftIds={["staff-1", "staff-2"]}
        crewGapCode="none"
        shopSlug="blue-mantis"
        updateCrewAction={vi.fn(async () => ({ ok: true }))}
        crewSchedule
        notes={NO_NOTES}
      />,
    );

    const role = screen.getByLabelText(roleOf("Keiko Tanaka"));
    const remove = role.closest("li")?.querySelector("button");
    expect(role).toHaveClass("min-h-12");
    expect(role).not.toHaveClass("min-h-11");
    expect(remove).toHaveClass("min-h-12");
    for (const select of screen.getAllByRole("combobox")) {
      expect(select).toHaveClass("text-base");
      expect(select).not.toHaveClass("text-sm");
    }
  });
});

describe("CrewSection shift coverage", () => {
  it("warns per uncovered crew member at a shop that schedules shifts", () => {
    renderStaff(
      <CrewSection
        tripId="trip-a"
        staff={[staffMember("staff-1", "Dana Reyes"), staffMember("staff-2", "Ana Cruz")]}
        crewRoles={{}}
        crewIds={["staff-1", "staff-2"]}
        onShiftIds={["staff-1"]}
        crewGapCode="none"
        shopSlug="blue-mantis"
        updateCrewAction={vi.fn(async () => ({ ok: true }))}
        crewSchedule
        notes={NO_NOTES}
      />,
    );
    // One badge for the uncovered member, the quiet sr-only fact for the covered one.
    expect(screen.getAllByText(t("trips.crew.notOnShift"))).toHaveLength(1);
    expect(screen.getByText(t("trips.crew.onShift"))).toBeInTheDocument();
  });

  it("renders no coverage state at all when the shop has never scheduled a shift", () => {
    // The regression this pins: `onShiftIds === null` (crewShiftCoverage's "the question does not
    // apply") used to be indistinguishable from "nobody is covered", so shops that never used the
    // staffing feature saw a permanent warning on every crew member of every trip.
    renderStaff(
      <CrewSection
        tripId="trip-a"
        staff={[staffMember("staff-1", "Dana Reyes")]}
        crewRoles={{}}
        crewIds={["staff-1"]}
        onShiftIds={null}
        crewGapCode="none"
        shopSlug="blue-mantis"
        updateCrewAction={vi.fn(async () => ({ ok: true }))}
        crewSchedule
        notes={NO_NOTES}
      />,
    );
    expect(screen.queryByText(t("trips.crew.notOnShift"))).not.toBeInTheDocument();
    expect(screen.queryByText(t("trips.crew.onShift"))).not.toBeInTheDocument();
  });
});

/**
 * **A standing crew clash, marked on the row**. Three writes manufacture it, each of which moves
 * the boat without reading the roster — `moveTrip`, the Details form two panels above this one, and
 * reinstating a called-off departure (`crewClashes` names all three).
 */
describe("CrewSection standing crew clash", () => {
  const props = {
    tripId: "trip-a",
    staff: [staffMember("staff-1", "Marisol Vega"), staffMember("staff-2", "Ana Cruz")],
    crewRoles: {},
    crewIds: ["staff-1", "staff-2"],
    onShiftIds: null,
    crewGapCode: "none" as const,
    shopSlug: "blue-mantis",
  };

  it("names the other departure, on the row of the person who is on both", () => {
    renderStaff(
      <CrewSection
        {...props}
        clashes={[
          { personId: "staff-1", otherTripId: "trip-b", otherTitle: "The 09:00 reef drift" },
        ]}
        updateCrewAction={vi.fn(async () => ({ ok: true }))}
        crewSchedule
        notes={NO_NOTES}
      />,
    );
    const marks = screen.getAllByRole("status");
    expect(marks).toHaveLength(1);
    expect(marks[0]).toHaveTextContent(
      t("trips.crew.clash", { departure: "The 09:00 reef drift" }),
    );
    // Never `alert`: a statically rendered live region announces on a soft navigation and stays
    // silent on a cold load, which is the wrong half of the time either way.
    expect(screen.queryByRole("alert")).toBeNull();
    // On her row, not the section's: the name is already the line above it, so
    // the sentence spends its words on the boat she is double-booked onto.
    expect(screen.getByText("Marisol Vega").closest("li")).toContainElement(marks[0]);
    expect(screen.getByText("Ana Cruz").closest("li")).not.toContainElement(marks[0]);
  });

  it("still lets the owner work the roster — it informs, it does not gate", async () => {
    const updateCrewAction = vi.fn(async () => ({ ok: true }));
    renderStaff(
      <CrewSection
        {...props}
        clashes={[
          { personId: "staff-1", otherTripId: "trip-b", otherTitle: "The 09:00 reef drift" },
        ]}
        updateCrewAction={updateCrewAction}
        crewSchedule
        notes={NO_NOTES}
      />,
    );
    await userEvent.click(screen.getByRole("button", { name: unassign("Marisol Vega") }));
    await waitFor(() =>
      expect(updateCrewAction).toHaveBeenCalledWith({
        tripId: "trip-a",
        change: { personId: "staff-1", operation: "unassign" },
      }),
    );
  });

  /**
   * The unassign mark is drawn, from the app's own icon family, at the size of the words beside it.
   */
  it("draws its remove control as a mark, named by the sentence", () => {
    renderStaff(
      <CrewSection
        {...props}
        updateCrewAction={vi.fn(async () => ({ ok: true }))}
        crewSchedule
        notes={NO_NOTES}
      />,
    );
    const remove = screen.getByRole("button", { name: unassign("Marisol Vega") });
    const mark = remove.querySelector("svg");
    expect(mark).not.toBeNull();
    expect(mark).toHaveAttribute("aria-hidden", "true");
    expect(mark).toHaveClass("size-4");
    expect(remove).not.toHaveTextContent("×");
  });

  /**
   * The silent case, which is every ordinary departure: a morning two-tank and
   * an afternoon single are how a divemaster works a Saturday, so a panel that
   * marked them would be the saturation failure #757 and #1203 paid for once.
   */
  it("says nothing at all when no crew member is on two boats", () => {
    renderStaff(
      <CrewSection
        {...props}
        updateCrewAction={vi.fn(async () => ({ ok: true }))}
        crewSchedule
        notes={NO_NOTES}
      />,
    );
    expect(screen.queryByRole("status")).toBeNull();
    expect(screen.queryByText(CLASH)).toBeNull();
    expect(screen.queryByText(/already scheduled on another departure/)).toBeNull();
  });

  /**
   * **Trying to create one is not a network failure**: a clash refusal is named, never answered
   * with `assignFailed`'s "Recheck your connection or try again".
   */
  it("says which refusal it was when an assignment would create a clash", async () => {
    const updateCrewAction = vi.fn(async () => ({
      ok: false as const,
      refusal: "crew_clash" as const,
    }));
    renderStaff(
      <CrewSection
        {...props}
        staff={[staffMember("staff-1", "Marisol Vega"), staffMember("staff-2", "Ana Cruz")]}
        crewIds={["staff-1"]}
        updateCrewAction={updateCrewAction}
        crewSchedule
        notes={NO_NOTES}
      />,
    );
    await screen.findByRole("combobox", { name: t("trips.crew.assignLabel") });
    await userEvent.selectOptions(
      screen.getByRole("combobox", { name: t("trips.crew.assignLabel") }),
      "staff-2",
    );

    expect(
      await screen.findByText(t("trips.crew.assignClash", { name: "Ana Cruz" })),
    ).toBeInTheDocument();
    expect(screen.queryByText(t("trips.crew.assignFailed"))).toBeNull();
    // Refused, so nothing was added to the roster on screen either.
    expect(screen.queryByLabelText(unassign("Ana Cruz"))).toBeNull();
  });

  /**
   * And every other refusal keeps the sentence it has always had — a refusal
   * code per branch would be a vocabulary to keep in step with a message
   * bundle, and none of the others has a different next move.
   */
  it("keeps the general sentence for a refusal with no reason to give", async () => {
    const updateCrewAction = vi.fn(async () => ({ ok: false as const }));
    renderStaff(
      <CrewSection
        {...props}
        staff={[staffMember("staff-1", "Marisol Vega"), staffMember("staff-2", "Ana Cruz")]}
        crewIds={["staff-1"]}
        updateCrewAction={updateCrewAction}
        crewSchedule
        notes={NO_NOTES}
      />,
    );
    await userEvent.selectOptions(
      screen.getByRole("combobox", { name: t("trips.crew.assignLabel") }),
      "staff-2",
    );

    expect(await screen.findByText(t("trips.crew.assignFailed"))).toBeInTheDocument();
    expect(screen.queryByText(CLASH)).toBeNull();
    expect(screen.queryByText(/already scheduled on another departure/)).toBeNull();
  });
});

/** **t("trips.crew.manageShifts") starts on the crew column's edge**. */
describe("the way out to the week's shifts", () => {
  it("keeps to its own words' width, on the column's start edge", () => {
    renderStaff(
      <CrewSection
        tripId="trip-1"
        staff={NO_STAFF}
        crewIds={[]}
        crewRoles={{}}
        onShiftIds={null}
        shopSlug="blue-mantis"
        updateCrewAction={async () => ({ ok: true })}
        crewGapCode="none"
        crewSchedule
        notes={NO_NOTES}
      />,
    );
    const link = screen.getByRole("link", { name: t("trips.crew.manageShifts") });
    expect(link).toHaveAttribute("href", "/shop/blue-mantis/staffing");
    expect(link).toHaveClass("self-start", "px-0");
  });

  it("is not offered at a shop that keeps no crew schedule", () => {
    renderStaff(
      <CrewSection
        tripId="trip-1"
        staff={NO_STAFF}
        crewIds={[]}
        crewRoles={{}}
        onShiftIds={null}
        shopSlug="blue-mantis"
        updateCrewAction={async () => ({ ok: true })}
        crewGapCode="none"
        crewSchedule={false}
        notes={NO_NOTES}
      />,
    );
    expect(screen.queryByRole("link")).toBeNull();
  });
});

it("warns about a day off before assignment and retains the warning on assigned crew", () => {
  const props = {
    tripId: "trip",
    shopSlug: "blue-mantis",
    staff: [staffMember("away", "Ana Cruz")],
    crewRoles: {},
    onShiftIds: null,
    awayPersonIds: ["away"],
    crewGapCode: "none" as const,
    updateCrewAction: vi.fn(async () => ({ ok: true })),
    crewSchedule: true,
    notes: NO_NOTES,
  };
  const view = renderStaff(<CrewSection {...props} crewIds={[]} />);
  expect(
    screen.getByRole("option", { name: `Ana Cruz — ${t("trips.crew.awayWarning")}` }),
  ).not.toBeDisabled();
  view.unmount();
  renderStaff(<CrewSection {...props} crewIds={["away"]} />);
  expect(screen.getByText(t("trips.crew.awayWarning"))).toBeVisible();
});

it("marks the crew member who asked to be covered, and nobody else", () => {
  renderStaff(
    <CrewSection
      tripId="trip"
      shopSlug="blue-mantis"
      staff={[staffMember("asked", "Ana Cruz"), staffMember("staying", "Sal Moretti")]}
      crewIds={["asked", "staying"]}
      crewRoles={{}}
      onShiftIds={null}
      coverPersonIds={["asked"]}
      crewGapCode="none"
      updateCrewAction={vi.fn(async () => ({ ok: true }))}
      crewSchedule
      notes={NO_NOTES}
    />,
  );
  const warning = screen.getByText(t("trips.crew.coverWarning"));
  expect(warning.closest("li")).toHaveTextContent("Ana Cruz");
});

it("says beside the person that the email about this trip never went out", () => {
  renderStaff(
    <CrewSection
      tripId="trip"
      shopSlug="blue-mantis"
      staff={[staffMember("untold", "Ana Cruz"), staffMember("told", "Sal Moretti")]}
      crewIds={["untold", "told"]}
      crewRoles={{}}
      onShiftIds={null}
      emailFailedPersonIds={["untold"]}
      crewGapCode="none"
      updateCrewAction={vi.fn(async () => ({ ok: true }))}
      crewSchedule
      notes={NO_NOTES}
    />,
  );
  const warning = screen.getByText(t("trips.crew.emailFailed"));
  expect(warning.closest("li")).toHaveTextContent("Ana Cruz");
});
