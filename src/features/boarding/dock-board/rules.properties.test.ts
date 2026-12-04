/**
 * The Dock Board never puts a whole surname on a lobby wall: one letter of the
 * last name, whatever the name. Example tests: rules.test.ts.
 */
import fc from "fast-check";
import { describe, expect } from "vitest";
import { property } from "@/test/property";
import { boardName } from "./rules";

describe("boardName", () => {
  property(
    "a name of two words keeps one letter of the last",
    [fc.stringMatching(/^[A-Z][a-z]{1,8}$/), fc.stringMatching(/^[A-Z][a-z]{2,10}$/)],
    (first, last) => {
      expect(boardName(`${first} ${last}`)).toBe(`${first} ${last[0]}.`);
    },
  );
});
