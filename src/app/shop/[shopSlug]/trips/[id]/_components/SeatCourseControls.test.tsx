// @vitest-environment jsdom

import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { staffTranslator } from "@/i18n/staff-messages";
import { instance } from "@/test/narrow";
import { fixtures, renderRoster } from "./roster.test-support";
import { SeatCourseControls } from "./SeatCourseControls";

const staff = staffTranslator("en-US");

afterEach(cleanup);

describe("certifying a student from a course session's roster (issue #2059)", () => {
  /** The folio groups certification into one remedy for this student. */
  function awardSelect() {
    return instance(screen.getByRole("combobox", { name: /^Level/ }), HTMLSelectElement);
  }

  it("opens on the level the course issues", () => {
    renderRoster({ ...fixtures, certifyDefaultLevel: "advanced_open_water" });
    expect(awardSelect().value).toBe("advanced_open_water");
  });

  /** **No level is put in front of the instructor when the course issues none**. */
  it("opens on an empty, required choice when the course issues no level", () => {
    renderRoster({ ...fixtures, certifyDefaultLevel: null });
    const select = awardSelect();
    expect(select.value).toBe("");
    expect(select).toBeRequired();
    expect(select.options[0]?.value).toBe("");
    expect(select.options[0]?.disabled).toBe(true);
    expect([...(select.options ?? [])].map((option) => option.value)).toContain(
      "advanced_open_water",
    );
  });

  it("draws no Certify control where the session certifies nobody", () => {
    renderRoster({ ...fixtures });
    expect(screen.queryByText(staff("trips.roster.certifyDiver"))).toBeNull();
    expect(screen.queryAllByRole("combobox", { name: /^Level/ })).toHaveLength(0);
  });
});

// Loop 5, row 10: a referral student and the two papers the desk collects.
describe("a referral student on a course session's roster", () => {
  const t = staffTranslator("en-US");
  const action = async () => {};
  const base = { bookingId: "b1", personId: "p1", t, certifyDefaultLevel: null, nextStep: "" };

  it("offers one tap to mark the seat, and nothing without the action", () => {
    render(
      <SeatCourseControls {...base} materialsDoneLine={null} referralStudentAction={action} />,
    );
    expect(screen.getByRole("button", { name: t("trips.roster.referralMark") })).toBeTruthy();
    cleanup();
    render(<SeatCourseControls {...base} materialsDoneLine={null} />);
    expect(screen.queryByRole("button", { name: t("trips.roster.referralMark") })).toBeNull();
  });

  it("lists each paper, collected or still owed, and the way back", () => {
    render(
      <SeatCourseControls
        {...base}
        materialsDoneLine={null}
        referralStudentAction={action}
        referral={{
          markedLine: "Referral student, marked Nov 5",
          papers: [
            { paper: "form", label: "Referral form", doneLine: "Collected Nov 5" },
            { paper: "record", label: "eLearning record", doneLine: null },
          ],
        }}
      />,
    );
    const block = screen.getByTestId("referral-student");
    expect(block.textContent).toContain("Referral form");
    expect(block.textContent).toContain("Collected Nov 5");
    expect(screen.getAllByRole("button", { name: t("trips.roster.referralCollect") })).toHaveLength(
      1,
    );
    expect(screen.getByRole("button", { name: t("trips.roster.referralUncollect") })).toBeTruthy();
    expect(screen.getByRole("button", { name: t("trips.roster.referralUnmark") })).toBeTruthy();
  });
});

describe("the course session's other acts on a seat", () => {
  const t = staffTranslator("en-US");
  const action = async () => {};
  const base = {
    bookingId: "b1",
    personId: "p1",
    t,
    certifyDefaultLevel: null,
    nextStep: "",
    materialsDoneLine: null,
  };
  const formOf = (name: string) =>
    instance(screen.getByRole("button", { name, hidden: true }).closest("form"), HTMLFormElement);
  const posts = (form: HTMLFormElement) => Object.fromEntries(new FormData(form));

  it("ticks the materials done, and the same form takes it back", () => {
    const { rerender } = render(
      <SeatCourseControls {...base} setCourseMaterialsDoneAction={action} />,
    );
    expect(posts(formOf(t("trips.roster.materialsMarkDone")))).toEqual({
      bookingId: "b1",
      done: "true",
    });
    rerender(
      <SeatCourseControls
        {...base}
        setCourseMaterialsDoneAction={action}
        materialsDoneLine="Materials done, Oct 7"
      />,
    );
    expect(screen.getByText("Materials done, Oct 7")).toBeVisible();
    expect(posts(formOf(t("trips.roster.materialsMarkNotDone")))).toEqual({
      bookingId: "b1",
      done: "false",
    });
  });

  it("counts the outline steps done and ticks each one on its own form", () => {
    render(
      <SeatCourseControls
        {...base}
        setCourseStepDoneAction={action}
        progress={[
          { title: "Pool one", doneLine: "Nov 5 · Ana" },
          { title: "Open water one", doneLine: null },
        ]}
      />,
    );
    expect(
      screen.getByText(t("trips.roster.progressSummary", { done: 1, total: 2 })),
    ).toBeVisible();
    expect(screen.getByText("Nov 5 · Ana")).toBeInTheDocument();
    expect(posts(formOf(t("trips.roster.progressUndo")))).toEqual({
      bookingId: "b1",
      step: "Pool one",
      done: "false",
    });
    expect(posts(formOf(t("trips.roster.progressMark")))).toEqual({
      bookingId: "b1",
      step: "Open water one",
      done: "true",
    });
    cleanup();
    render(<SeatCourseControls {...base} setCourseStepDoneAction={action} />);
    expect(document.querySelector("details")).toBeNull();
  });

  it("marks the issued card processed with its agency, and takes it back", () => {
    const card = {
      kind: "level",
      certificationId: "c1",
      agency: "PADI",
      doneLine: null,
      processing: null,
    } as const;
    const { rerender } = render(
      <SeatCourseControls {...base} markCardProcessedAction={action} processedCard={card} />,
    );
    expect(posts(formOf(t("trips.roster.processedMark", { agency: "PADI" })))).toEqual({
      cardKind: "level",
      certificationId: "c1",
      done: "true",
    });
    rerender(
      <SeatCourseControls
        {...base}
        markCardProcessedAction={action}
        processedCard={{ ...card, doneLine: "Processed with PADI, Oct 25" }}
      />,
    );
    expect(screen.getByText("Processed with PADI, Oct 25")).toBeVisible();
    expect(posts(formOf(t("trips.roster.processedUndo")))).toMatchObject({ done: "false" });
  });

  it("saves the next step from what it already says", () => {
    render(
      <SeatCourseControls {...base} saveCourseNextStepAction={action} nextStep="Two more dives" />,
    );
    expect(posts(formOf(t("trips.roster.nextStepSave")))).toEqual({
      bookingId: "b1",
      note: "Two more dives",
    });
  });
});
