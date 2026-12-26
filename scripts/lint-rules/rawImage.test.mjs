import { describe, expect, it } from "vitest";

import { refusals } from "./lint-fixtures.mjs";

const FILE = "src/app/(marketing)/page.tsx";
const lint = (attributes) =>
  refusals({ [FILE]: `export const P = () => <RawImage ${attributes} />;\n` }, "rawImage");

describe("rawImage", () => {
  it.each([
    'src="/hero.jpg" alt="Reef"',
    'alt="Reef" src={"/hero.jpg"}',
    'alt="" src={`/hero.jpg`}',
  ])("refuses an address written in the code: %s", (attributes) => {
    expect(lint(attributes)).toEqual([`${FILE}:1`]);
  });

  it.each(['src={logoUrl} alt=""', 'src={`/api/photo/${token}`} alt=""'])(
    "leaves an address made at run time alone: %s",
    (attributes) => {
      expect(lint(attributes)).toEqual([]);
    },
  );
});
