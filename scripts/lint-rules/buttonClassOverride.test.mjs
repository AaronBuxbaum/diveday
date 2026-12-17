import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

import { lintFixtures } from "./lint-fixtures.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const RULE = "buttonClassOverride";

function themeColours() {
  const css = readFileSync(path.join(ROOT, "src/app/globals.css"), "utf8");
  const theme = css.slice(css.indexOf("@theme inline"));
  return [...new Set([...theme.matchAll(/--color-([a-z0-9-]+):/g)].map((match) => match[1]))];
}

const call = (className, rest = 'variant: "secondary", ') =>
  `export const c = buttonClass({ ${rest}className: "${className}" });`;

function lintEach(cases) {
  const files = Object.fromEntries(
    cases.map(([name, body], index) => [
      `${name.startsWith("src/") ? name : `src/components/case${index}.tsx`}`,
      `${body}\n`,
    ]),
  );
  const { diagnostics, errored } = lintFixtures(files);
  expect(errored).toEqual([]);
  return Object.keys(files).map(
    (file) => diagnostics.filter((d) => d.file === file && d.rule === RULE).length,
  );
}

const refused = (cases) => {
  const counts = lintEach(cases);
  const missed = cases.filter((_, index) => counts[index] === 0).map(([name]) => name);
  expect(missed).toEqual([]);
};

const leftAlone = (cases) => {
  const counts = lintEach(cases);
  const hit = cases.filter((_, index) => counts[index] > 0).map(([name]) => name);
  expect(hit).toEqual([]);
};

describe("buttonClassOverride", () => {
  it("refuses every @theme colour as a label, border or fill, read off globals.css", () => {
    const colours = themeColours();
    expect(colours.length).toBeGreaterThan(5);
    refused(
      colours.flatMap((colour) => [
        [`text-${colour}`, call(`text-${colour}`)],
        [`bg-${colour}`, call(`flex bg-${colour}`)],
        [`border-${colour}`, call(`border-${colour} w-full`)],
        [`hover:bg-${colour}/10`, call(`not-disabled:hover:bg-${colour}/10`)],
      ]),
    );
  });

  it("refuses each utility the variant, size or shape decides", () => {
    refused(
      [
        "font-semibold",
        "sm:font-bold",
        "py-3",
        "pt-1",
        "pb-0.5",
        "p-2",
        "text-base",
        "text-sm/6",
        "md:text-lg",
        "text-2xl",
        "text-[1.25rem]",
        "text-[1.25rem]/7",
        "-mx-3",
        "-ml-2",
        "-me-2",
        "sm:-mr-[3px]",
        "px-0",
        "ps-0",
        "sm:pe-0",
        "w-11",
        "size-12",
        "min-w-11",
        "rounded-full",
        "rounded",
        "sm:rounded-lg",
        "hover:underline",
      ].map((token) => [token, call(`flex ${token} gap-2`)]),
    );
  });

  it("refuses the walk's colour match inside a longer word, as the walk did", () => {
    refused([["context-primary", call("context-primary")]]);
  });

  it("refuses an override however the call is written", () => {
    refused([
      [
        "a ternary",
        'export const c = (on) => buttonClass({ variant: "ghost", className: on ? "x" : "text-primary" });',
      ],
      [
        "a template",
        'export const c = (x) => buttonClass({ size: "sm", className: `${x} py-3` });',
      ],
      ["an owner prefix", 'export const c = ui.buttonClass({ className: "rounded-full" });'],
      [
        "another name ending in buttonClass",
        'export const c = mybuttonClass({ className: "rounded-full" });',
      ],
      [
        "a wrapper call around it",
        'export const c = cn(wrap(buttonClass({ className: "font-bold" })), "x");',
      ],
      [
        "a longer chain",
        'export const c = a.b.buttonClass({ className: "font-bold" }).trim().split(" ");',
      ],
      [
        "a comment inside the arguments",
        'export const c = buttonClass({ /* keep */ className: /* c */ "-mx-3" });',
      ],
      [
        "a comment between owner and name",
        'export const c = ui./* c */buttonClass({ className: "-mx-3" });',
      ],
      [
        "a function declaration body",
        'export function c() {\n  const x = 1;\n  return buttonClass({ className: "hover:bg-surface" });\n}',
      ],
      [
        "a class from a variable built in the call",
        'export const c = (x) => buttonClass({ className: [x, "size-11"].join(" ") });',
      ],
      [
        "JSX",
        'export const C = () => <a className={buttonClass({ variant: "link", className: "px-0" })} />;',
      ],
      ["src/lib/case.ts", call("text-muted")],
      ["src/app/shop/[shopSlug]/page-body.tsx", call("text-muted")],
    ]);
  });

  it("refuses a wrapper that bleeds sideways around a quiet button", () => {
    const roster = (margin) => `export function Foot() {
  return (
    <div className="mt-4 border-t border-border pt-4">
      <div className="${margin} flex flex-wrap items-center gap-x-1 gap-y-2">
        <form action={removeBookingAction}>
          <InlineConfirm
            triggerClassName={buttonClass({
              variant: "danger-ghost",
              size: "sm",
            })}
          />
        </form>
      </div>
    </div>
  );
}`;
    refused([
      ["the roster's foot row", roster("-mx-3")],
      ["one side", roster("-ml-2")],
      ["an inline-start side", roster("sm:-ms-4")],
      [
        "a template className, an arrow and a ghost",
        "export const F = (x) => <li className={`${x} -mr-3`}><a className={buttonClass({ variant: 'ghost' })} /></li>;",
      ],
      [
        "a ghost several levels down",
        'export const F = () => <section className="-mx-2"><ul><li><X c={buttonClass({ size: "sm", variant: "ghost" })} /></li></ul></section>;',
      ],
    ]);
  });

  it("refuses a fill's room handed back as padding too: the outdent is flush's", () => {
    refused([
      [
        "-mx-2 px-2",
        'export const F = () => <div className="-mx-2 px-2"><X c={buttonClass({ variant: "ghost" })} /></div>;',
      ],
    ]);
  });

  it("leaves alone what the variant, size and shape do not decide", () => {
    leftAlone([
      ["layout", call("w-full justify-between gap-2 sm:w-auto")],
      ["alignment and wrapping", call("text-center text-balance truncate")],
      ["a margin above", call("mt-4 self-start")],
      ["a wider square", call("min-w-12 w-14")],
      ["a colour not in @theme", call("text-foreground-x")],
      ["a group hover", call("group-hover:underline")],
      [
        "variant, size and flush",
        'export const c = buttonClass({ variant: "ghost", size: "sm", flush: true });',
      ],
      [
        "a class beside the call",
        'export const c = cn(buttonClass({ size: "sm" }), "text-primary");',
      ],
      ["another function", 'export const c = iconButtonClass({ className: "rounded-full" });'],
      [
        "a bleeding wrapper around a filled button",
        'export const F = () => <div className="-mx-3"><X c={buttonClass({ variant: "primary" })} /></div>;',
      ],
      [
        "a wrapper with a top margin around a ghost",
        'export const F = () => <div className="-mt-2"><X c={buttonClass({ variant: "ghost" })} /></div>;',
      ],
      ["src/components/ui/x.test.tsx", call("text-primary")],
    ]);
  });

  it("runs without erroring", () => {
    expect(lintFixtures({ "src/components/A.tsx": `${call("w-full")}\n` }).errored).toEqual([]);
  });
});
