import { describe, expect, it } from "vitest";
import {
  flatten,
  namesAnArgument,
  RAW_CALL,
  RAW_TEMPLATE,
  rawMessageProblems,
} from "./check-raw-messages.mjs";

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
const bundled = { "en-US": english, "es-ES": spanish };
const problemsOf = (source, file = "src/components/Board.tsx", bundles = bundled) =>
  rawMessageProblems({ files: [[file, source]], messages: bundles });

describe("the patterns still match the shapes the tree writes", () => {
  it("finds a planted literal key and a planted template's static head", () => {
    const planted = [
      't.raw("a.one");',
      'st.raw(\n  "a.two",\n);',
      "t.raw(`a.form.depth${unit}One`);",
      "sql.raw(`drop view ${name}`);",
    ].join("\n");
    expect([...planted.matchAll(RAW_CALL)].map((match) => match[1])).toEqual(["a.one", "a.two"]);
    expect([...planted.matchAll(RAW_TEMPLATE)].map((match) => match[1])).toEqual(["a.form.depth"]);
  });
});

describe("rawMessageProblems", () => {
  it("refuses to pass when it was handed no file", () => {
    expect(rawMessageProblems({ files: [], messages: bundled })).toEqual([
      "no source file was read, so nothing was checked",
    ]);
  });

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

  it("passes a tree with one raw site, or none", () => {
    const plain = { "en-US": { diver: { "trip.title": "Hi" }, staff: {} } };
    for (const source of ['t.raw("trip.title")', "const a = 1;"])
      expect(problemsOf(source, "src/a.ts", plain)).toEqual([]);
  });

  it("judges every key under a template's static head", () => {
    const [plural] = problemsOf("t.raw(`trip.se${unit}`)");
    expect(plural).toContain("en-US diver.trip.seats is read raw but carries an ICU argument type");
    const [escaped] = problemsOf("t.raw(`hint.mark${unit}`)", "src/a.test.ts");
    expect(escaped).toContain('.raw("hint.marker") skips ICU unescaping');
  });

  it("refuses a template head no key starts with", () => {
    expect(problemsOf("t.raw(`trip.gone${unit}One`)")).toEqual([
      "src/components/Board.tsx:1: .raw(`trip.gone${…}`) matches no key in any en-US bundle",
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
