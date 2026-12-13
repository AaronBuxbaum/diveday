// @vitest-environment jsdom
import { cleanup, render, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { LostItemRow } from "@/components/lost-found/LostItemRow";
import { lostItemRowCopy } from "@/components/lost-found/lost-found-copy";
import { staffTranslator } from "@/i18n/staff-messages";
import type { TripManifest } from "@/lib/boarding/manifest-types";
import type { RollCallRecord } from "@/lib/boarding/manifests";
import { CrewRollCall } from "./CrewRollCall";
import { DiverRollCall } from "./DiverRollCall";
import { diver, diverContext } from "./diver-roll-call-test-fixtures";
import { PreDepartureCheckList, type PreDepartureCheckListCopy } from "./PreDepartureCheckList";
import { PrintedStage } from "./PrintedStage";

/**
 * **The packet's paper**: the trip
 * packet composes the manifest as paper, and its screen view is then the
 * sheet. Adversarial on the three things a safety sheet must never do when it
 * is reorganized: lose a soul, lose a recorded mark or who made it, or lose a
 * medical alert's words on the print that carries them. And it renders no
 * control at all, so nothing on the packet's screen can be tapped into a
 * roll call.
 */

afterEach(cleanup);

const t = staffTranslator("en-US");
const ALERT = "Bee-sting allergy. EpiPen in the blue dry bag.";

function controls(container: HTMLElement) {
  return container.querySelectorAll("button, select, textarea, input, form, a, details, dialog");
}

function boarded(name: string): RollCallRecord {
  return {
    state: "boarded",
    occurredAt: new Date("2026-07-21T11:02:00.000Z"),
    recordedByName: name,
  } as RollCallRecord;
}

describe("the manifest's divers on the packet's paper", () => {
  function renderPaper(divers: TripManifest["divers"]) {
    return render(
      <DiverRollCall
        context={diverContext({
          checkpoint: "departure",
          isDeparture: true,
          timezone: "America/New_York",
          divers,
          paper: true,
          printedMedicalAlerts: {
            texts: new Map([["b-1", ALERT]]),
            printedBy: "Dana Owner",
            printedAt: new Date("2026-07-21T11:15:00.000Z"),
          },
        })}
      />,
    );
  }

  it("keeps every soul, a soul with no name included, in manifest order", () => {
    const { container } = renderPaper([
      diver({ bookingId: "b-1", fullName: "Sana Malik", medicalAlert: true }),
      diver({ bookingId: "b-2", fullName: "" }),
      diver({ bookingId: "b-3", fullName: "Ana Ruiz", rollCall: boarded("Sal Moretti") }),
    ]);
    const rows = within(container).getAllByRole("listitem");
    expect(rows).toHaveLength(3);
    expect(rows[0]).toHaveTextContent(/^01\s*Sana Malik/);
    expect(rows[1]).toHaveTextContent(/^02/);
    expect(rows[2]).toHaveTextContent(/^03\s*Ana Ruiz/);
  });

  it("keeps a recorded mark, its recorder and its time on the row", () => {
    const { container } = renderPaper([
      diver({ bookingId: "b-3", fullName: "Ana Ruiz", rollCall: boarded("Sal Moretti") }),
    ]);
    const [row] = within(container).getAllByRole("listitem");
    expect(row).toHaveTextContent("Boarded");
    expect(row).toHaveTextContent("Sal Moretti");
    expect(row).toHaveTextContent(/7:02/);
  });

  it("keeps a blocked diver visibly blocked", () => {
    const { container } = renderPaper([
      diver({
        bookingId: "b-4",
        fullName: "Priya Sharma",
        readiness: { status: "blocked", blockers: [{ code: "certification_missing" }] },
      } as Partial<TripManifest["divers"][number]>),
    ]);
    const row = container.querySelector("#diver-row-b-4");
    expect(row).toHaveTextContent(/Blocked/);
    expect(row).toHaveClass("border-danger");
  });

  /**
   * **One quiet sheet** (visual review polish, B55): a boarded row says
   * "Boarded" with who and when, so it wears no green wash; twelve boarded
   * rows were the same fill twelve times. The alarms keep theirs.
   */
  it("paints no fill on a boarded or uncalled row, and keeps the alarm's on a blocked one", () => {
    const { container } = renderPaper([
      diver({ bookingId: "b-3", fullName: "Ana Ruiz", rollCall: boarded("Sal Moretti") }),
      diver({ bookingId: "b-5", fullName: "Theo Lind" }),
      diver({
        bookingId: "b-4",
        fullName: "Priya Sharma",
        readiness: { status: "blocked", blockers: [{ code: "certification_missing" }] },
      } as Partial<TripManifest["divers"][number]>),
      diver({
        bookingId: "b-6",
        fullName: "Mia Chen",
        rollCall: boarded("Sal Moretti"),
        readiness: { status: "blocked", blockers: [{ code: "certification_missing" }] },
      } as Partial<TripManifest["divers"][number]>),
    ]);
    for (const id of ["b-3", "b-5"]) {
      const row = container.querySelector(`#diver-row-${id}`);
      expect(row?.className).not.toMatch(/\bbg-[a-z-]+-tint\b|\bbg-surface-sunken\b/);
      expect(row).toHaveClass("border-border-strong");
    }
    expect(container.querySelector("#diver-row-b-3")).toHaveTextContent("Boarded");
    for (const id of ["b-4", "b-6"]) {
      expect(container.querySelector(`#diver-row-${id}`)).toHaveClass(
        "border-danger",
        "bg-danger-tint",
      );
    }
  });

  /**
   * **The chip row holds states only** (visual review polish, B03): an
   * adult's age and a birthday are one muted line of words; a minor's age
   * stays a warning chip.
   */
  it("says an adult's age and a birthday as one quiet line, and keeps a minor's chip", () => {
    const { container } = renderPaper([
      diver({
        bookingId: "b-7",
        fullName: "Sana Malik",
        age: 27,
        minor: false,
        birthday: { status: "soon", inDays: 7 },
        readiness: { status: "blocked", blockers: [{ code: "certification_missing" }] },
      } as Partial<TripManifest["divers"][number]>),
      diver({
        bookingId: "b-8",
        fullName: "Leo Park",
        age: 15,
        minor: true,
        readiness: { status: "blocked", blockers: [{ code: "certification_missing" }] },
      } as Partial<TripManifest["divers"][number]>),
    ]);
    const adult = container.querySelector("#diver-row-b-7");
    const line = within(adult as HTMLElement).getByText(/^Age 27 · /);
    expect(line.tagName).toBe("P");
    expect(line).toHaveClass("text-muted");
    expect(line.textContent).toMatch(/7 days/);
    const minor = container.querySelector("#diver-row-b-8") as HTMLElement;
    expect(within(minor).getAllByText(t("manifest.minorAge", { age: 15 })).length).toBeGreaterThan(
      0,
    );
    expect(within(minor).queryByText(t("manifest.age", { age: 15 }))).toBeNull();
  });

  it("carries the printed medical alert's words under the diver, and the note once", () => {
    const { container } = renderPaper([
      diver({ bookingId: "b-1", fullName: "Sana Malik", medicalAlert: true }),
      diver({ bookingId: "b-2", fullName: "Ana Ruiz" }),
    ]);
    const rows = within(container).getAllByRole("listitem");
    expect(rows[0]).toHaveTextContent(ALERT);
    expect(rows[1]).not.toHaveTextContent(ALERT);
    expect(within(container).getAllByText(t("manifest.medicalAlertsPrintedKeep"))).toHaveLength(1);
  });

  it("renders no control: no sheet behind a name, no mark to tap", () => {
    const { container } = renderPaper([
      diver({ bookingId: "b-1", fullName: "Sana Malik", medicalAlert: true }),
      diver({ bookingId: "b-3", fullName: "Ana Ruiz", rollCall: boarded("Sal Moretti") }),
    ]);
    expect(controls(container)).toHaveLength(0);
  });

  it("is one face: the facts it prints are the facts on its screen, in manifest order", () => {
    // Issue #2745: nothing on the sheet is hidden until print, and nothing on
    // it reorders. A blocked row stays where the manifest puts it; the list
    // is block layout, so the DOM order is the paper's order by construction.
    const { container } = renderPaper([
      diver({ bookingId: "b-1", fullName: "Sana Malik" }),
      diver({
        bookingId: "b-2",
        fullName: "Ana Ruiz",
        readiness: { status: "blocked", blockers: [{ code: "certification_missing" }] },
      }),
    ]);
    expect(container.querySelector("ul")?.className).not.toMatch(/(^|\s)(flex|grid)(\s|$)/);
    for (const element of container.querySelectorAll("*")) {
      const classes = element.getAttribute("class") ?? "";
      expect(classes, element.tagName).not.toMatch(/(^|\s)(hidden|order-first|print:\S+)(\s|$)/);
    }
    expect([...container.querySelectorAll("li[id^='diver-row-']")].map((row) => row.id)).toEqual([
      "diver-row-b-1",
      "diver-row-b-2",
    ]);
  });
});

describe("the crew on the packet's paper", () => {
  const member = (overrides: Partial<TripManifest["crew"][number]>) =>
    ({
      id: "00000000-0000-4000-8000-0000000000c1",
      fullName: "Keiko Tanaka",
      roles: ["divemaster"],
      standingRatings: [],
      emergencyContactName: "Haru Tanaka",
      emergencyContactPhone: "+81-3-555-0103",
      buddyTeams: [],
      buddyAlert: null,
      ...overrides,
    }) as TripManifest["crew"][number];

  function renderCrew(crew: TripManifest["crew"]) {
    return render(
      <CrewRollCall
        crew={crew}
        checkpoint="departure"
        isDeparture
        shopSlug="blue-mantis"
        tripId="00000000-0000-4000-8000-0000000000ff"
        locale="en-US"
        timezone="America/New_York"
        crewRollCallAction={vi.fn(async () => ({ ok: true }) as const)}
        crewRollCallButtonCopy={{ errorRefusal: "Try again", blockedMessage: "Blocked" }}
        buddyTeamLabel={() => null}
        paper
        t={t}
      />,
    );
  }

  it("keeps every crew member with the recorded mark and who made it, and no control or link", () => {
    const { container } = renderCrew([
      member({}),
      member({
        id: "00000000-0000-4000-8000-0000000000c2",
        fullName: "Sal Moretti",
        roles: ["captain"],
        rollCall: boarded("Yusra Idrissi"),
      }),
    ]);
    const rows = within(container).getAllByRole("listitem");
    expect(rows).toHaveLength(2);
    expect(rows[0]).toHaveTextContent("Keiko Tanaka");
    expect(rows[1]).toHaveTextContent("Sal Moretti");
    expect(rows[1]).toHaveTextContent(/Boarded.*Yusra Idrissi/);
    expect(container).not.toHaveTextContent(t("manifest.manageCrewOnTrip"));
    expect(controls(container)).toHaveLength(0);
  });

  it("still says the crew is unnamed on a boat with none, without the link to add them", () => {
    const { container } = renderCrew([]);
    expect(container).toHaveTextContent(t("manifest.noCrew"));
    expect(controls(container)).toHaveLength(0);
  });
});

describe("the boat check on the packet's paper", () => {
  const copy = {
    heading: "Before you leave the dock",
    summary: "Before you leave the dock — 1 of 2 checked",
    errorRefusal: "That check did not save.",
    checkedLabel: "Checked",
    uncheckedLabel: "Not checked",
    confirmClear: "Tap again to clear",
    snagsHeading: "Open on this boat",
    snagFixed: "Fixed",
    snagStillThere: "Still there",
    snagSaving: "Saving…",
    noteProblem: "Note a problem",
    noteItemLabel: "Which item?",
    noteItemPlaceholder: "Pick an item",
    noteLabel: "What’s wrong?",
    noteSave: "Save note",
    noteRefused: "Write what’s wrong, up to 280 characters.",
  } satisfies PreDepartureCheckListCopy;

  it("prints every item with its state and every open snag, and no check to tap", () => {
    const { container } = render(
      <PreDepartureCheckList
        action={vi.fn()}
        atDeparture
        copy={copy}
        paper
        items={[
          {
            id: "oxygen",
            label: "Emergency oxygen kit aboard",
            checkedByLine: "Checked by the recorder · 7:12 AM",
            printLine: "Emergency oxygen kit aboard — Checked by the recorder · 7:12 AM",
          },
          {
            id: "radio",
            label: "Radio check done",
            printLine: "Radio check done — Not checked",
            snags: [
              {
                id: "s-1",
                line: "VHF radio: Mic cuts out",
                note: "Mic cuts out",
                notedBy: "Sal",
                printLine: "Open: Mic cuts out",
              },
            ],
          },
        ]}
        carried={[
          {
            id: "s-2",
            line: "Bilge alarm",
            note: "Bilge alarm",
            notedBy: "Keiko",
            printLine: "Open: Bilge alarm",
          },
        ]}
      />,
    );
    expect(container).toHaveTextContent("Emergency oxygen kit aboard — Checked by the recorder");
    expect(container).toHaveTextContent("Radio check done — Not checked");
    expect(container).toHaveTextContent("Open: Mic cuts out");
    expect(container).toHaveTextContent("Open: Bilge alarm");
    expect(controls(container)).toHaveLength(0);
  });
});

describe("where the boat is, on the packet's paper (review dde-b 4)", () => {
  const copy = {
    legend: "Where the boat is",
    errorRefusal: "That didn’t save.",
    taps: [
      { stage: "boarding", label: "Boarding", shortLabel: "Board" },
      { stage: "underway", label: "Underway", shortLabel: "Out" },
      { stage: "surface", label: "Surface interval", shortLabel: "Surface" },
    ],
    recordedLine: "Keiko Tanaka · 9:12 AM",
  } as Parameters<typeof PrintedStage>[0]["copy"];

  it("prints the crew's word and who said it when, with no control", () => {
    const { container } = render(<PrintedStage copy={copy} current="underway" />);
    expect(container).toHaveTextContent("Where the boat is");
    expect(container).toHaveTextContent("Underway");
    expect(container).toHaveTextContent("Keiko Tanaka · 9:12 AM");
    // One word: the pressed tap's, never the list of taps.
    expect(container).not.toHaveTextContent("Boarding");
    expect(controls(container)).toHaveLength(0);
  });

  it("prints nothing while nobody has said a stage", () => {
    const { container } = render(<PrintedStage copy={copy} current={null} />);
    expect(container).toBeEmptyDOMElement();
  });
});

describe("what was found aboard, on the packet's paper (review dde-a N1)", () => {
  it("keeps the item, whose seat and what was done, with no control", () => {
    const { container } = render(
      <ul>
        <LostItemRow
          item={{
            id: "item-1",
            description: "Blue mask, left on the dive deck",
            status: "open",
            ownerName: "Priya Sharma",
            toldChannel: "sms",
          }}
          action={vi.fn()}
          copy={lostItemRowCopy(t)}
          paper
        />
      </ul>,
    );
    expect(container).toHaveTextContent("Blue mask, left on the dive deck");
    expect(container).toHaveTextContent("Priya Sharma");
    expect(controls(container)).toHaveLength(0);
  });
});
