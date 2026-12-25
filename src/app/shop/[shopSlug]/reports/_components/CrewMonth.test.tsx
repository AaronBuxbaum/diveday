// @vitest-environment jsdom
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { assembleCrewSheet } from "@/features/crew-and-boats/crew-sheet/rules";
import { staffTranslator } from "@/i18n/staff-messages";
import { CrewMonth } from "./CrewMonth";

const staff = staffTranslator("en-US");

afterEach(cleanup);

const rows = assembleCrewSheet({
  assignments: [
    {
      tripId: "t1",
      personId: "p1",
      personName: "Ana Reyes",
      tripRole: "instructor",
      minutes: 240,
      days: ["2026-07-08", "2026-07-09"],
      taught: ["ow:s1", "ow:s2", "ow:s3"],
    },
  ],
  tips: [{ tripId: "t1", amountCents: 9900 }],
  certified: [{ personId: "p1", personName: "Ana Reyes", students: 4 }],
});

describe("CrewMonth", () => {
  it("counts each person's month and shows no money", () => {
    render(<CrewMonth rows={rows} t={staffTranslator("en-US")} />);
    expect(screen.getByRole("region", { name: staff("reports.crewMonth.heading") })).toBeTruthy();
    const cells = screen.getAllByRole("cell").map((cell) => cell.textContent);
    expect(cells).toEqual(["Ana Reyes", "1", "2", "3", "4"]);
  });

  it("speaks Spanish too", () => {
    render(<CrewMonth rows={rows} t={staffTranslator("es-ES")} />);
    expect(screen.getByRole("columnheader", { name: "Alumnos certificados" })).toBeTruthy();
  });

  it("renders nothing for a month nobody worked", () => {
    const { container } = render(<CrewMonth rows={[]} t={staffTranslator("en-US")} />);
    expect(container.innerHTML).toBe("");
  });
});
