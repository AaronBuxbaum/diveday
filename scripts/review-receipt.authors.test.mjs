import { describe, expect, it } from "vitest";
import { postedReceipts, RECEIPT_MARKER, receiptsFor } from "./review-receipt.mjs";
import { toComment } from "./tracker.mjs";

const head = "a".repeat(40);
const body = `${RECEIPT_MARKER}\nagent: security-reviewer\nhead: ${head}\nverdict: PASS\n\nVerdict: PASS\n## Findings\n## Dropped\nnone\n`;
const comment = (login, association) =>
  toComment({ body, created_at: "", user: { login }, author_association: association });

describe("who may post an accepted receipt", () => {
  it("keeps the comment's author and their standing on the repository", () => {
    expect(comment("a-stranger", "NONE")).toMatchObject({
      author: "a-stranger",
      authorAssociation: "NONE",
    });
  });

  it("refuses a receipt posted by an account outside the repository", () => {
    for (const association of ["NONE", "CONTRIBUTOR", "FIRST_TIME_CONTRIBUTOR", undefined]) {
      const posted = postedReceipts(1, {
        listComments: () => [comment("a-stranger", association)],
      });
      expect(receiptsFor("security-reviewer", posted, () => true).accepted).toEqual([]);
    }
  });

  it("accepts a receipt posted by the owner, a member or a collaborator", () => {
    for (const association of ["OWNER", "MEMBER", "COLLABORATOR"]) {
      const posted = postedReceipts(1, { listComments: () => [comment("agent", association)] });
      expect(receiptsFor("security-reviewer", posted, () => true).accepted).toHaveLength(1);
    }
  });
});
