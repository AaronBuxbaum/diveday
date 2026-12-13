import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";

import { describe, expect, it } from "vitest";

import { localReceipts, RECEIPTS_DIR, worktreeReceiptDirs } from "./review-receipt.mjs";

const HEAD = "c".repeat(40);

describe("receipts across worktrees", () => {
  it("looks in this checkout and in every worktree of the clone", () => {
    const listed =
      "worktree /clone\nHEAD abc\nbranch refs/heads/a\n\nworktree /wt-layer\nHEAD def\n";
    expect(worktreeReceiptDirs("/wt-layer", () => listed)).toEqual([
      path.join("/wt-layer", RECEIPTS_DIR),
      path.join("/clone", RECEIPTS_DIR),
    ]);
    expect(worktreeReceiptDirs("/alone", () => null)).toEqual([path.join("/alone", RECEIPTS_DIR)]);
  });

  it("finds a receipt the hook wrote under the project checkout from a worktree", () => {
    const clone = mkdtempSync(path.join(os.tmpdir(), "receipts-clone-"));
    const worktree = mkdtempSync(path.join(os.tmpdir(), "receipts-wt-"));
    mkdirSync(path.join(clone, RECEIPTS_DIR, HEAD), { recursive: true });
    writeFileSync(path.join(clone, RECEIPTS_DIR, HEAD, "referee-reviewer.md"), "x");
    const dirs = worktreeReceiptDirs(worktree, () => `worktree ${clone}\nworktree ${worktree}\n`);
    expect(localReceipts(dirs).map((receipt) => receipt.source)).toEqual([
      path.join(clone, RECEIPTS_DIR, HEAD, "referee-reviewer.md"),
    ]);
  });
});
