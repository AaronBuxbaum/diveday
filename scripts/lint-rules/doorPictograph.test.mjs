import { describe, expect, it } from "vitest";

import { refusals } from "./lint-fixtures.mjs";

const lint = (body, file) => refusals({ [file]: `${body}\n` }, "doorPictograph");
const HOURGLASS = String.fromCodePoint(0x23f3);
const WAVE = String.fromCodePoint(0x1f30a);

describe("doorPictograph", () => {
  it.each([
    ["an account component", "src/components/account/EntryShell.tsx", HOURGLASS],
    ["a nested account component", "src/components/account/passkeys/PasskeyList.tsx", WAVE],
    ["the sign-in door", "src/app/sign-in/page.tsx", WAVE],
    ["a token door", "src/app/(token)/verify/[token]/page.tsx", HOURGLASS],
  ])("refuses a picture typed into %s", (_name, file, glyph) => {
    expect(lint(`export const Mark = () => <span>${glyph}</span>;`, file)).toHaveLength(1);
  });

  it("refuses a picture held in a string", () => {
    expect(lint(`export const MARK = "${WAVE}";`, "src/components/account/marks.ts")).toHaveLength(
      1,
    );
  });

  it.each([
    ["words and arrows", "export const Next = () => <span>Next {'\\u2192'}</span>;"],
    ["a drawn mark", 'export const Mark = () => <EntryDone mark="sent" />;'],
  ])("leaves %s alone", (_name, body) => {
    expect(lint(body, "src/components/account/EntryShell.tsx")).toEqual([]);
  });

  it("leaves pages that are not doors, and tests, alone", () => {
    const body = `export const Mark = () => <span>${WAVE}</span>;`;
    expect(lint(body, "src/app/(token)/ready/[token]/page.tsx")).toEqual([]);
    expect(lint(body, "src/components/account/EntryShell.test.tsx")).toEqual([]);
  });
});
