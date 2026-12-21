// Built from code points so no source line carries a raw control escape.
type Range = readonly [from: number, to: number];

function hex(code: number): string {
  return `\\u${code.toString(16).padStart(4, "0")}`;
}

function charClass(ranges: readonly Range[], flags?: string): RegExp {
  const body = ranges
    .map(([from, to]) => (from === to ? hex(from) : `${hex(from)}-${hex(to)}`))
    .join("");
  return new RegExp(`[${body}]`, flags);
}

const C0: Range = [0x00, 0x1f];
const DEL: Range = [0x7f, 0x7f];

export const HAS_C0_OR_DEL = charClass([C0, DEL]);

export const C0_OR_DEL_RUNS = new RegExp(`${HAS_C0_OR_DEL.source}+`, "g");

export const HAS_C0_SPACE_OR_DEL = charClass([[0x00, 0x20], DEL]);

export const CONTROLS_EXCEPT_WHITESPACE = charClass(
  [[0x00, 0x08], [0x0b, 0x0c], [0x0e, 0x1f], DEL],
  "g",
);

export const UNSAFE_IN_HEADER = charClass(
  [C0, [0x7f, 0x9f], [0x202a, 0x202e], [0x2066, 0x2069], [0x200e, 0x200e], [0x200f, 0x200f]],
  "g",
);
