import { describe, expect, it } from "vitest";

import { lintFixtures, refusals } from "./lint-fixtures.mjs";

const FILE = "src/app/shop/[shopSlug]/schedule/_components/Board.tsx";
const lint = (body, file = FILE) => refusals({ [file]: `${body}\n` }, "emptyStateActionGap");

describe("emptyStateActionGap", () => {
  it.each([
    [
      "a link with a gap of its own",
      'export const B = () => <EmptyState title="No trips" action={<a className="mt-4" href="/b">Open</a>} />;',
    ],
    [
      "a ternary over two whole elements, beside a string holding a >",
      'export const B = ({ x }) => <EmptyState title="a > b" action={x ? <A className="mt-4" /> : <B />} />;',
    ],
    [
      "a gap among other classes",
      'export const B = () => <EmptyState title="No trips" action={<a className="inline-flex mt-2" href="/b">Open</a>} />;',
    ],
    [
      "a gap in a template",
      'export const B = ({ s }) => <EmptyState title="No trips" action={<a className={`mt-${s}`} href="/b">Open</a>} />;',
    ],
    [
      "an EmptyState with children",
      'export const B = () => <EmptyState title="No trips" action={<a className="mt-4" href="/b">Open</a>}><p /></EmptyState>;',
    ],
  ])("refuses %s", (_name, body) => {
    expect(lint(body).length).toBe(1);
  });

  it("names the card's own spacing in its message", () => {
    const { diagnostics } = lintFixtures({
      [FILE]:
        'export const B = () => <EmptyState title="x" action={<a className="mt-4" href="/b">Open</a>} />;\n',
    });
    const [refusal] = diagnostics.filter((diagnostic) => diagnostic.rule === "emptyStateActionGap");
    expect(refusal?.message).toMatch(/Drop the margin/);
  });

  it.each([
    [
      "an action with no margin",
      'export const B = () => <EmptyState title="No trips" action={<a className="inline-flex" href="/b">Open</a>} />;',
    ],
    [
      "a margin on the card's body, not its action",
      'export const B = () => <EmptyState title="No trips" body={<p className="mt-4">x</p>} />;',
    ],
    [
      "a class that only ends in mt-",
      'export const B = () => <EmptyState title="No trips" action={<a className="smt-4" href="/b">Open</a>} />;',
    ],
    [
      "a margin elsewhere",
      'export const B = () => <div className="mt-4"><EmptyState title="x" /></div>;',
    ],
  ])("leaves %s alone", (_name, body) => {
    expect(lint(body)).toEqual([]);
  });

  it("leaves tests alone", () => {
    const body =
      'export const B = () => <EmptyState title="x" action={<a className="mt-4" href="/b">Open</a>} />;';
    expect(lint(body, "src/components/EmptyState.test.tsx")).toEqual([]);
  });
});
