import { describe, expect, it } from "vitest";

import { catchUpBlock, catchUpProblems } from "./owner-catch-up.mjs";
import { catchUpReason } from "./unfinished-promises.mjs";

const GOOD = [
  "**Waiting on Aaron**",
  "- Should a diver with a lapsed card see the booking page? Pick: show it with a warning. Evidence: three shops asked for it last month. Risk: a diver books and is turned away at the dock.",
  "",
  "Done tonight: four tickets, all green.",
].join("\n");

describe("owner catch-up", () => {
  it("accepts a first block with each call's pick, evidence and risk in plain words", () => {
    expect(catchUpProblems(GOOD)).toEqual([]);
    expect(catchUpBlock(GOOD)).toHaveLength(2);
  });

  it("accepts nothing waiting", () => {
    expect(catchUpProblems("Waiting on Aaron: nothing.\n\nFour tickets merged.")).toEqual([]);
  });

  it("asks for the block first, and for a call or nothing", () => {
    expect(catchUpProblems("All done.")).toEqual([
      expect.stringContaining('open with a "Waiting on Aaron" block'),
    ]);
    expect(catchUpProblems(`Summary first.\n\n${GOOD}`)).toEqual([
      '"Waiting on Aaron" is the first block of the message',
    ]);
    expect(catchUpProblems("Waiting on Aaron\nsome thoughts")).toEqual([
      'say "nothing", or give one bullet per call',
    ]);
  });

  it("asks each call for its pick, evidence and risk", () => {
    expect(catchUpProblems("Waiting on Aaron\n- Merge the stack? Pick: yes.")).toEqual([
      expect.stringContaining("names its Evidence, Risk"),
    ]);
  });

  it("refuses a commit hash, a file path or code in the block, and leaves the rest of the message alone", () => {
    const call = "Pick: merge. Evidence: green. Risk: none";
    expect(catchUpProblems(`Waiting on Aaron\n- Merge 5ae3ff0e? ${call}`)[0]).toMatch(
      /commit hash/,
    );
    expect(
      catchUpProblems(`Waiting on Aaron\n- Change src/lib/money/deposits.ts? ${call}`)[0],
    ).toMatch(/file path/);
    expect(catchUpProblems(`Waiting on Aaron\n- Edit deposits.ts? ${call}`)[0]).toMatch(
      /file path/,
    );
    expect(catchUpProblems(`Waiting on Aaron\n- Run \`pnpm verify\`? ${call}`)[0]).toMatch(/code/);
    expect(catchUpProblems(`Waiting on Aaron\n- Pay 1234567 yen, and/or wait? ${call}`)).toEqual(
      [],
    );
    expect(catchUpProblems(`${GOOD}\n\nCommits: 5ae3ff0e in scripts/x.mjs`)).toEqual([]);
  });

  it("hands the Stop hook a reason that lists each problem", () => {
    expect(catchUpReason(["a", "b"])).toBe(
      'The "Waiting on Aaron" block is for a reader who reads no code:\n- a\n- b',
    );
  });
});
