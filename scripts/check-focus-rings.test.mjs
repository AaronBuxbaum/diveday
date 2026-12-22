import { describe, expect, it } from "vitest";
import {
  CUT_RINGS,
  classStringsWith,
  FOCUS_SHOWN_ELSEWHERE,
  focusRingProblems,
  handDrawnRings,
  outlinesRemoved,
} from "./check-focus-rings.mjs";

const removed = (source, file = "app/example.tsx") =>
  outlinesRemoved(source, file).map((off) => `<${off.tag ?? "?"}> ${off.token}`);

/** The named exceptions and cut rings as they stand, so only the files under test differ. */
function exceptionsKept(file) {
  const shown = FOCUS_SHOWN_ELSEWHERE.filter(([where]) => where === file).map(
    ([, anchor, by]) => `<input className="${anchor} outline-none" /> <i className="${by}" />`,
  );
  const cut = CUT_RINGS.filter(([where]) => where === file).map(
    ([, anchor, needs]) => `<i className="${anchor} ${needs.join(" ")}" />`,
  );
  return [...shown, ...cut].join("\n");
}

describe("handDrawnRings", () => {
  it("recognizes every shape a hand-drawn ring has taken here", () => {
    expect(
      handDrawnRings(
        [
          "focus-visible:outline-2 focus-visible:outline-offset-[-2px]",
          "focus-within:outline-2 focus-within:outline-offset-2",
          "has-[:focus-visible]:outline-2 has-[:focus-visible]:ring-offset-2",
          "peer-focus-visible:ring-2 focus-visible:after:outline-2",
          "group-focus-visible/row:ring",
          "focus-visible:-outline-offset-2 has-focus-visible:outline-2",
          "group-has-[:focus-visible]:ring-2 group-has-focus-visible/row:outline-offset-1",
          "[&:focus-visible]:outline-2",
        ].join(" "),
      ),
    ).toEqual([
      "focus-visible:outline-2",
      "focus-visible:outline-offset-[-2px]",
      "focus-within:outline-2",
      "focus-within:outline-offset-2",
      "has-[:focus-visible]:outline-2",
      "has-[:focus-visible]:ring-offset-2",
      "peer-focus-visible:ring-2",
      "focus-visible:after:outline-2",
      "group-focus-visible/row:ring",
      "focus-visible:-outline-offset-2",
      "has-focus-visible:outline-2",
      "group-has-[:focus-visible]:ring-2",
      "group-has-focus-visible/row:outline-offset-1",
      "[&:focus-visible]:outline-2",
    ]);
  });

  it("leaves the two utilities, colour, an outline switched off, and rings that are not focus", () => {
    expect(
      handDrawnRings(
        "focus-visible:focus-ring-inset peer-focus-visible:focus-ring has-[:focus-visible]:focus-ring focus:ring-primary focus:outline-none outline-2 outline-offset-1 ring-2 has-[:checked]:ring-2 has-checked:ring-2",
      ),
    ).toEqual([]);
  });
});

describe("outlinesRemoved", () => {
  it("refuses it on an element the global ring reaches, on a component, and in a class string outside any tag", () => {
    expect(
      removed(
        [
          `<input className="w-full outline-none" />`,
          `<a href="/trips" className="focus:outline-none">`,
          `<button type="button" className={\`px-3 focus-visible:outline-hidden \${x}\`}>`,
          `<summary className="outline-0">`,
          `<Link href="/" className="outline-none">Home</Link>`,
          `const [n] = useState<number>(0);`,
          `const LOOSE = "rounded-lg outline-none";`,
        ].join("\n"),
      ),
    ).toEqual([
      "<input> outline-none",
      "<a> focus:outline-none",
      "<button> focus-visible:outline-hidden",
      "<summary> outline-0",
      "<Link> outline-none",
      "<?> outline-none",
    ]);
  });

  it("leaves a container a script focuses, prose in a comment, and a named element only while the class that shows its focus is beside it", () => {
    expect(
      removed(
        [
          `<div id="main-content" tabIndex={-1} className="flex-1 outline-none">`,
          `<section role="dialog" tabIndex={-1} className={\`rounded-t-[22px] outline-none \${c}\`}>`,
          "// an `outline-none` in a comment is prose",
          "{/* the dialog's `outline-none` */}",
        ].join("\n"),
      ),
    ).toEqual([]);
    const tip = "app/(token)/ready/[token]/_components/TipAmountPicker.tsx";
    expect(
      removed(
        `<label className="border has-[:focus-visible]:focus-ring"><input className="w-16 bg-transparent focus:outline-none" /></label>`,
        tip,
      ),
    ).toEqual([]);
    expect(removed(`<input className="w-16 bg-transparent focus:outline-none" />`, tip)).toEqual([
      "<input> focus:outline-none",
    ]);
  });
});

describe("classStringsWith", () => {
  it("finds a class string by its anchor only while it carries every token", () => {
    const source = `const a = "px-4 py-3 rounded-[inherit] focus-visible:focus-ring-inset";`;
    expect(classStringsWith(source, "px-4 py-3", ["focus-visible:focus-ring-inset"])).toHaveLength(
      1,
    );
    expect(classStringsWith(source, "px-4 py-3", ["rounded-panel"])).toEqual([]);
  });
});

describe("focusRingProblems", () => {
  const read = (file) => exceptionsKept(file);

  it("leaves a tree that keeps every exception and draws no ring of its own", () => {
    expect(
      focusRingProblems(
        [["app/ok.tsx", `<button className="focus-visible:focus-ring-inset">`]],
        read,
      ),
    ).toEqual([]);
  });

  it("refuses a hand-drawn ring and a removed outline, naming the file and line", () => {
    expect(
      focusRingProblems(
        [
          [
            "components/Row.tsx",
            `const x = 1;\n<a className="focus-visible:outline-2">\n<input className="outline-none" />`,
          ],
        ],
        read,
      ),
    ).toEqual([
      expect.stringMatching(
        /^src\/components\/Row\.tsx:2: `focus-visible:outline-2` draws a ring by hand/,
      ),
      expect.stringMatching(/^src\/components\/Row\.tsx:3: <input> `outline-none`/),
    ]);
  });

  it("refuses a named exception whose element no longer switches its outline off", () => {
    const [file, anchor] = FOCUS_SHOWN_ELSEWHERE[0];
    const found = focusRingProblems([], (asked) => (asked === file ? "" : read(asked)));
    expect(found).toEqual([expect.stringContaining(`src/${file}: no element with "${anchor}"`)]);
  });

  it("refuses a cut ring whose class string lost a token that frees it", () => {
    const [file, anchor] = CUT_RINGS.find(([path]) => path.endsWith("/RouteEditor.tsx"));
    const found = focusRingProblems([], (asked) =>
      asked === file ? `<i className="${anchor} focus-visible:focus-ring-inset" />` : read(asked),
    );
    expect(found).toEqual([
      expect.stringContaining(`src/${file}: no class string with "${anchor}"`),
    ]);
  });
});
