import { describe, expect, it } from "vitest";
import { findHandOrderedMarks, rollCallNames } from "./check-roll-call-order.mjs";

const ordered = (source) => findHandOrderedMarks(source).map((finding) => finding.line);

describe("the order of roll-call marks", () => {
  it("is refused when written by hand, the copy that once forgot seq", () => {
    expect(
      ordered(`
        .orderBy(desc(seatMarks.occurredAt), desc(seatMarks.createdAt))
        .orderBy(asc(crewMarks.occurredAt), asc(crewMarks.seq));
        sql\`order by \${rollCallEventsBothSubjects.seq} desc\`;
      `),
    ).toEqual([2, 3, 4]);
  });

  it("is refused on an alias of a view in a newer-mark comparison", () => {
    const source = `
        const newer = alias(seatMarks, "newer");
        or(gt(newer.occurredAt, seatMarks.occurredAt), gt(newer.seq, seatMarks.seq));
      `;
    expect(rollCallNames(source)).toEqual([
      "seatMarks",
      "crewMarks",
      "rollCallEventsBothSubjects",
      "newer",
    ]);
    expect(ordered(source)).toEqual([3]);
  });

  it("is refused for the anti-join that leaves seq out, a bare orderBy and raw sql", () => {
    expect(
      ordered(`
        const newer = alias(crewMarks, "newer");
        or(gt(newer.occurredAt, crewMarks.occurredAt), gt(newer.createdAt, crewMarks.createdAt));
        .orderBy(seatMarks.occurredAt)
        sql\`order by \${rollCallEventsBothSubjects.createdAt} DESC\`;
        and(gte(seatMarks.occurredAt, from), lt(seatMarks.occurredAt, to));
      `),
    ).toEqual([3, 4, 5]);
  });

  it("passes the helpers and a projection of seq for an in-memory sort", () => {
    expect(
      ordered(`
        .orderBy(...newestMarkFirst(seatMarks))
        .select({ seq: seatMarks.seq })
        // desc(seatMarks.seq) in a comment
      `),
    ).toEqual([]);
  });
});
