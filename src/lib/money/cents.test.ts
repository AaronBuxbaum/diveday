import { expect, it } from "vitest";
import { centsOrZero } from "./cents";

it("reads an amount nobody stated as no money, and a stated one as itself", () => {
  expect(centsOrZero(null)).toBe(0);
  expect(centsOrZero(undefined)).toBe(0);
  expect(centsOrZero(0)).toBe(0);
  expect(centsOrZero(1_250)).toBe(1_250);
});
