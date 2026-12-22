// @vitest-environment jsdom
import { cleanup, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import type { TripManifest } from "@/lib/boarding/manifest-types";
import type { RollCallCheckpoint } from "@/lib/boarding/manifests";
import {
  boardedAt,
  diver,
  notBackAt,
  renderList,
  type TestLocale,
} from "./diver-roll-call-test-fixtures";

afterEach(cleanup);

describe("the rail numbering is the roster's order and nothing else", () => {
  /**
   * **The coupling `getTripRoster` calls load-bearing, asserted from the
   * screen**.
   *
   * That query's docblock says "the index of this array **is** the rail
   * numbering", and three surfaces compute it positionally off the prop —
   * here, the offline dock copy, and the departure log. Nothing pinned it. A
   * future session adding a "blocked first" or an alphabetical sort to a
   * roll-call list would silently re-number the rail with every test still
   * green, and a crew would be counting down a list whose numbers no longer
   * match the sheet in the captain's hand.
   *
   * The prop order below is deliberately **not** alphabetical: a fixture that
   * is already sorted cannot fail if somebody adds a sort.
   */
  it("numbers rows by their position in the prop, never by name", () => {
    const { container } = renderList({
      divers: [
        diver({ bookingId: "00000000-0000-4000-8000-0000000000a1", fullName: "Zoe Adler" }),
        diver({ bookingId: "00000000-0000-4000-8000-0000000000a2", fullName: "Ana Ruiz" }),
        diver({ bookingId: "00000000-0000-4000-8000-0000000000a3", fullName: "Ángel Ferrer" }),
      ],
    });
    const rows = [...container.querySelectorAll("li")];
    const numbered = rows.map((row) => {
      const text = row.textContent ?? "";
      // The badge opens the row's text and runs straight into the name
      // ("01Zoe Adler"), so this anchors rather than looking for a boundary.
      return { line: text.match(/^(\d{2})/)?.[1] ?? null, text };
    });
    expect(numbered.map((row) => row.line)).toEqual(["01", "02", "03"]);
    expect(numbered[0]?.text).toContain("Zoe Adler");
    expect(numbered[1]?.text).toContain("Ana Ruiz");
    expect(numbered[2]?.text).toContain("Ángel Ferrer");
  });
});

describe("the printed list keeps the manifest's order", () => {
  const rowsOf = (container: HTMLElement) => [
    ...container.querySelectorAll<HTMLElement>("li[id^='diver-row-']"),
  ];

  it("leaves an alarmed row where its number says, with one top rule on the first row", () => {
    const { container } = renderList({
      divers: [
        diver({ bookingId: "b-1", fullName: "Ana Ruiz" }),
        diver({ bookingId: "b-2", fullName: "Priya Sharma", rollCall: notBackAt() }),
      ],
    });
    const rows = rowsOf(container);
    expect(rows.map((row) => row.id)).toEqual(["diver-row-b-1", "diver-row-b-2"]);
    expect(rows[1]).toHaveAttribute("data-print-critical");
    expect(rows[1]?.className).not.toContain("order-first");
    expect(rows[0]?.firstElementChild?.className).toContain("border-t-0");
    expect(rows[1]?.firstElementChild?.className).toMatch(/(^|\s)border-t(\s|$)/);
  });

  it("keeps each row whole across a page break", () => {
    const { container } = renderList({ divers: [diver()] });
    for (const row of rowsOf(container)) expect(row.className).toContain("break-inside-avoid");
  });
});

/**
 * **"Running late, said 7:42"**: the diver's own word on the dock row,
 * so the rail does not call missing someone who said they are on the way.
 * Quiet text under the name, never a capsule and never in the mark, and gone
 * the moment the crew board them.
 */
describe("a diver who said they are running late", () => {
  const saidAt = new Date("2026-09-11T11:42:00.000Z"); // 7:42 AM in New York
  const lateLine = (container: HTMLElement) =>
    [...container.querySelectorAll<HTMLElement>("span")].find((element) =>
      element.textContent?.startsWith("Running late"),
    );

  it("says so, in the shop's zone, on a dock row nobody has called", () => {
    const { container } = renderList({
      divers: [diver({ runningLateAt: saidAt })],
      checkpoint: "departure",
    });
    const line = lateLine(container);
    // `formatTime` keeps "7:42 AM" whole with a no-break space.
    expect(line?.textContent?.replace(/\s/g, " ")).toBe("Running late, said 7:42 AM");
    expect(line?.className).toContain("text-muted");
    expect(line?.className).not.toMatch(/rounded-full|border|text-danger|text-warning/);
  });

  it("is gone once the diver is boarded", () => {
    const { container } = renderList({
      divers: [diver({ runningLateAt: saidAt, rollCall: boardedAt() })],
      checkpoint: "departure",
    });
    expect(lateLine(container)).toBeUndefined();
  });

  it("is not said after a dive, or on a seat the desk released or checked in", () => {
    for (const [checkpoint, extra] of [
      ["after_dive_1", {}],
      ["departure", { notHere: true }],
      ["departure", { checkedIn: true }],
    ] as const) {
      const { container } = renderList({
        divers: [diver({ runningLateAt: saidAt, ...extra })],
        checkpoint,
      });
      expect(lateLine(container)).toBeUndefined();
      cleanup();
    }
  });

  it("speaks Spanish on a Spanish manifest", () => {
    const { container } = renderList({
      divers: [diver({ runningLateAt: saidAt })],
      checkpoint: "departure",
      locale: "es-ES",
    });
    expect(lateLine(container)).toBeUndefined();
    expect(container.textContent).toContain("Llega tarde, avisó a las 7:42");
  });
});

/**
 * **This heading is what makes the abbreviated checkpoint track safe**.
 * Below `sm` the manifest's checkpoint switch says only "Dock" / "Dive 2"
 * (*Muelle* / *Inm. 2*), and a short word is a handle for a choice only while
 * the choice is spelled out somewhere on the same screen. That somewhere is
 * this list's opening `<h2>`, rendered unconditionally under the track at every
 * width and in every state. The summary panel *above* the track is not it: it
 * swaps the checkpoint's name for "Roll call complete" the moment every result
 * is in, which is exactly when a phone would otherwise be showing a checkpoint
 * nobody has named.
 *
 * So: whoever conditionalizes, moves or restyles this heading fails here rather
 * than shipping an unnamed checkpoint to a crew at the rail.
 */
describe("the checkpoint is named in full under the abbreviated track (issue #1320)", () => {
  /** The section's opening heading, which is the guarantee's actual position. */
  function rollCallHeading(container: HTMLElement) {
    return container.querySelector("h2")?.textContent;
  }

  /** Nothing recorded, every result in, and the alarm — the three the list has. */
  const states: Record<string, () => TripManifest["divers"]> = {
    "nothing recorded": () => [diver({ bookingId: "b-1", fullName: "Ana Ruiz" })],
    "every result in": () => [
      diver({ bookingId: "b-1", fullName: "Ana Ruiz", rollCall: boardedAt() }),
    ],
    "an alarm standing": () => [
      diver({ bookingId: "b-1", fullName: "Ana Ruiz", rollCall: notBackAt() }),
    ],
  };

  const headings: ReadonlyArray<readonly [TestLocale, RollCallCheckpoint, string]> = [
    ["en-US", "departure", "Before departure roll call"],
    ["en-US", "after_dive_2", "After dive 2 roll call"],
    ["es-ES", "departure", "Pase de lista · Antes de zarpar"],
    ["es-ES", "after_dive_2", "Pase de lista · Después de la inmersión 2"],
  ];

  for (const [locale, checkpoint, heading] of headings) {
    it(`says "${heading}" in every state (${locale})`, () => {
      for (const [state, roster] of Object.entries(states)) {
        const { container } = renderList({ divers: roster(), checkpoint, locale });
        expect(rollCallHeading(container), state).toBe(heading);
      }
    });
  }
});

describe("mixed training depth warning", () => {
  it("shows the conditional depth check before the roll call rows", () => {
    renderList({
      divers: [
        diver({
          bookingId: "intro",
          trainingDive: { courseTitle: "Intro", instructorAboard: false, intro: true },
        }),
        diver({
          bookingId: "entry",
          trainingDive: { courseTitle: "Open Water", instructorAboard: false, intro: false },
        }),
      ],
    });
    expect(
      screen.getByText(
        /If intro participants dive with other students, check the intro program’s depth limit/,
      ),
    ).toBeVisible();
  });
});
