import { describe, expect, it } from "vitest";
import {
  C0_OR_DEL_RUNS,
  CONTROLS_EXCEPT_WHITESPACE,
  HAS_C0_OR_DEL,
  HAS_C0_SPACE_OR_DEL,
  UNSAFE_IN_HEADER,
} from "./control-characters";

const ch = (code: number) => String.fromCharCode(code);

const written = (pattern: string, flags = "") => new RegExp(pattern, flags);

const ORIGINALS: Record<string, RegExp> = {
  HAS_C0_OR_DEL: written("[\\u0000-\\u001f\\u007f]"),
  C0_OR_DEL_RUNS: written("[\\u0000-\\u001f\\u007f]+", "g"),
  HAS_C0_SPACE_OR_DEL: written("[\\u0000-\\u0020\\u007f]"),
  CONTROLS_EXCEPT_WHITESPACE: written("[\\u0000-\\u0008\\u000B\\u000C\\u000E-\\u001F\\u007F]", "g"),
  UNSAFE_IN_HEADER: written(
    "[\\u0000-\\u001f\\u007f-\\u009f\\u202a-\\u202e\\u2066-\\u2069\\u200e\\u200f]",
    "g",
  ),
};
const SHARED: Record<string, RegExp> = {
  HAS_C0_OR_DEL,
  C0_OR_DEL_RUNS,
  HAS_C0_SPACE_OR_DEL,
  CONTROLS_EXCEPT_WHITESPACE,
  UNSAFE_IN_HEADER,
};

const codes = [
  0x00, 0x08, 0x09, 0x0a, 0x0b, 0x0c, 0x0d, 0x0e, 0x1f, 0x20, 0x21, 0x41, 0x7e, 0x7f, 0x80, 0x9f,
  0xa0, 0x200d, 0x200e, 0x200f, 0x2010, 0x2029, 0x202a, 0x202e, 0x202f, 0x2065, 0x2066, 0x2069,
  0x206a, 0xffff,
];

describe("shared control-character patterns", () => {
  it("keeps each pattern's source and flags", () => {
    for (const name of Object.keys(SHARED)) {
      expect(SHARED[name].flags, name).toBe(ORIGINALS[name].flags);
      expect(new RegExp(SHARED[name].source, "u").source, name).toBeTruthy();
    }
  });

  it.each(Object.keys(SHARED))("%s matches the same characters as before", (name) => {
    for (const code of codes) {
      const text = `a${ch(code)}b`;
      const before = text.replace(ORIGINALS[name], "#");
      const after = text.replace(SHARED[name], "#");
      expect(after, `${name} U+${code.toString(16)}`).toBe(before);
    }
  });

  it("matches every code point alike over the whole BMP", () => {
    const differences = Object.keys(SHARED).flatMap((name) => {
      for (let code = 0; code <= 0xffff; code++) {
        const text = ch(code);
        if (text.replace(SHARED[name], "#") !== text.replace(ORIGINALS[name], "#")) {
          return [`${name} differs at U+${code.toString(16)}`];
        }
      }
      return [];
    });
    expect(differences).toEqual([]);
  });

  it("tests whole strings the way the call sites do", () => {
    expect(HAS_C0_OR_DEL.test("plain text")).toBe(false);
    expect(HAS_C0_OR_DEL.test(`line${ch(10)}break`)).toBe(true);
    expect(HAS_C0_OR_DEL.test(`del${ch(0x7f)}`)).toBe(true);
    expect(HAS_C0_SPACE_OR_DEL.test("token")).toBe(false);
    expect(HAS_C0_SPACE_OR_DEL.test("to ken")).toBe(true);
    expect("a\r\n\tb".replace(C0_OR_DEL_RUNS, " ")).toBe("a b");
    expect(`a${ch(9)}${ch(10)}${ch(13)}b${ch(0)}`.replace(CONTROLS_EXCEPT_WHITESPACE, "")).toBe(
      `a${ch(9)}${ch(10)}${ch(13)}b`,
    );
    expect(`Shop${ch(0x202e)}${ch(0x85)}`.replace(UNSAFE_IN_HEADER, "")).toBe("Shop");
  });
});
