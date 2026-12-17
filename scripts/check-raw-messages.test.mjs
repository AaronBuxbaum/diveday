import { describe, expect, it } from "vitest";
import { flatten, namesAnArgument, rawMessageProblems } from "./check-raw-messages.mjs";

const english = {
  diver: flatten({
    trip: { title: "Your trip", seats: "{count, plural, one {# seat} other {# seats}}" },
    hint: { marker: "Type '{depth18}' where the depth goes" },
  }),
  staff: flatten({
    board: { crew: "{name} is on the boat", heading: "Crew" },
  }),
};
const spanish = {
  diver: flatten({ trip: { title: "{when, date, short}" } }),
  staff: flatten({ board: { heading: "Tripulación" } }),
};
const manyRawSites = Array.from({ length: 21 }, (_, index) => `t.raw("trip.n${index}");`).join(
  "\n",
);
const filler = Object.fromEntries(Array.from({ length: 21 }, (_, i) => [`n${i}`, "x"]));
const withFiller = {
  "en-US": { ...english, diver: { ...english.diver, ...flatten({ trip: filler }) } },
  "es-ES": spanish,
};
const problemsOf = (source, file = "src/components/Board.tsx", bundles = withFiller) =>
  rawMessageProblems({
    files: [
      ["src/components/Sites.tsx", manyRawSites],
      [file, source],
    ],
    messages: bundles,
  });

describe("rawMessageProblems", () => {
  it("leaves a plain raw template, a fed call and a formatted plain message alone", () => {
    expect(
      problemsOf(
        'st.raw("board.heading");\nst("board.crew", { name });\nt("trip.title");\nt.rich("board.crew", { name });',
      ),
    ).toEqual([]);
  });

  it("refuses a raw key no bundle holds, naming the line", () => {
    expect(problemsOf('const a = 1;\nt.raw("trip.gone")')).toEqual([
      'src/components/Board.tsx:2: .raw("trip.gone") resolves in no en-US bundle',
    ]);
  });

  it("refuses an ICU plural read raw, and a date skeleton in another locale only", () => {
    const [plural] = problemsOf('t.raw("trip.seats")');
    expect(plural).toContain("en-US diver.trip.seats is read raw but carries an ICU argument type");
    const [date] = problemsOf('t.raw(\n  "trip.title",\n)');
    expect(date).toContain("es-ES diver.trip.title");
  });

  it("refuses an ICU-escaped message read raw, in a test file too", () => {
    const found = problemsOf('t.raw("hint.marker")', "src/components/Board.test.tsx");
    expect(found).toEqual([
      'src/components/Board.test.tsx:1: .raw("hint.marker") skips ICU unescaping, so its quoted braces reach the screen; use t()',
    ]);
  });

  it("refuses a message that names an argument formatted with no values, whatever the receiver", () => {
    for (const call of ['staffT("board.crew")', 'st(long ? "board.crew" : "board.heading")']) {
      expect(problemsOf(call)[0]).toContain("staff.board.crew names an argument");
    }
  });

  it("leaves a test's needle alone for the app rules", () => {
    expect(problemsOf('expect(source).toContain(t("board.crew"));', "src/a.test.ts")).toEqual([]);
  });

  it("refuses a scan that finds too few raw sites or no escaped message", () => {
    const found = rawMessageProblems({
      files: [["src/a.ts", 't.raw("trip.title")']],
      messages: { "en-US": { diver: { "trip.title": "Hi" }, staff: {} } },
    });
    expect(found).toEqual([
      "found 1 .raw() keys, expected more than 20; the scan is broken",
      "found no ICU-escaped message; the scan is broken",
    ]);
  });
});

describe("namesAnArgument", () => {
  it("reads ICU quoting, not prose apostrophes", () => {
    expect(namesAnArgument("You're on {shopName}'s list")).toBe(true);
    expect(namesAnArgument("Type '{depth18}' here")).toBe(false);
    expect(namesAnArgument("No braces")).toBe(false);
  });
});
