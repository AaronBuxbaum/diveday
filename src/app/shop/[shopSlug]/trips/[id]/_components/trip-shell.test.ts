import type { ReactElement } from "react";
import { describe, expect, it } from "vitest";
import TripLayout from "../layout";
import { TRIP_SHELL_CLASS } from "./trip-shell";

/**
 * **The shell every trip surface is worked in.** The packets used to print
 * inside it too (the day's packet wore it as its own `<main>`); since every
 * packet is a run of sheets a sheet keeps its own margin, and
 * the shell only has to hold the tabs.
 */
const WEARERS = [["trips/[id]/layout.tsx", TripLayout]] as const;

describe("the trip shell", () => {
  it("is a full-width staff page, with no face for paper", () => {
    const classes = TRIP_SHELL_CLASS.split(/\s+/);
    expect(classes.filter((token) => token.startsWith("print:"))).toEqual([]);
    for (const token of ["max-w-6xl", "px-4", "sm:px-6"]) {
      expect(classes, token).toContain(token);
    }
  });

  it.each(WEARERS)("is the <main> %s renders", async (_file, Layout) => {
    const shell = (await Layout({
      children: null,
      params: Promise.resolve({ shopSlug: "blue-mantis", id: crypto.randomUUID() }),
    })) as ReactElement<{ className?: string }>;
    expect(shell.type).toBe("main");
    expect(shell.props.className).toBe(TRIP_SHELL_CLASS);
  });
});
