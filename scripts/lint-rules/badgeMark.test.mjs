import { describe, expect, it } from "vitest";

import { lintFixtures, refusals } from "./lint-fixtures.mjs";

const FILE = "src/app/shop/[shopSlug]/_components/today/StageChip.tsx";
const lint = (body, file = FILE) => refusals({ [file]: `${body}\n` }, "badgeMark");

describe("badgeMark", () => {
  it.each([
    [
      "a site mark",
      'export const C = () => <Badge tone="primary"><SiteMark mark="reef" />Aboard</Badge>;',
    ],
    [
      "an icon",
      'export const C = () => <Badge tone="neutral"><BoatIcon className="size-4" />Out</Badge>;',
    ],
    ["a raw svg", 'export const C = () => <Badge><svg viewBox="0 0 4 4" />Late</Badge>;'],
    [
      "a status mark nested in a span",
      'export const C = () => <Badge tone="danger"><span><StatusMark variant="danger" /></span>Blocked</Badge>;',
    ],
  ])("refuses %s", (_name, body) => {
    expect(lint(body).length).toBe(1);
  });

  it("names self-center in its message", () => {
    const { diagnostics } = lintFixtures({
      [FILE]: 'export const C = () => <Badge><SiteMark mark="reef" />Aboard</Badge>;\n',
    });
    const [refusal] = diagnostics.filter((diagnostic) => diagnostic.rule === "badgeMark");
    expect(refusal?.message).toContain("self-center");
  });

  it.each([
    [
      "a centred mark",
      'export const C = () => <Badge tone="primary"><SiteMark mark="reef" className="self-center" />Aboard</Badge>;',
    ],
    ["a word alone", 'export const C = () => <Badge tone="primary">3 open</Badge>;'],
    ["a mark outside the pill", "export const C = () => <p><BoatIcon /><Badge>Out</Badge></p>;"],
  ])("leaves %s alone", (_name, body) => {
    expect(lint(body)).toEqual([]);
  });

  it("leaves tests alone", () => {
    expect(
      lint("export const C = () => <Badge><BoatIcon />Out</Badge>;", "src/x.test.tsx"),
    ).toEqual([]);
  });
});
