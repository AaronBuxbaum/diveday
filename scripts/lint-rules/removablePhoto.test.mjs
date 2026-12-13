import { describe, expect, it } from "vitest";

import { lintFixtures, refusals } from "./lint-fixtures.mjs";

const FILE = "src/app/shop/[shopSlug]/sites/_components/SiteFields.tsx";
const lint = (body, file = FILE) => refusals({ [file]: `${body}\n` }, "removablePhoto");

describe("removablePhoto", () => {
  it.each([
    [
      "a raw image beside a checkbox",
      'export const P = ({ url }) => <label><img src={url} alt="" /><input type="checkbox" name="removeLogo" /></label>;',
    ],
    [
      "a stored photo beside a checkbox",
      'export const P = ({ url }) => <label><StoredPhoto src={url} /><input type="checkbox" name="remove" /></label>;',
    ],
    [
      "the two apart in one file",
      'export const A = ({ url }) => <img src={url} alt="" />;\nexport const B = () => <input type="checkbox" name="x" />;',
    ],
  ])("refuses %s", (_name, body) => {
    expect(lint(body).length).toBe(1);
  });

  it("names RemovablePhoto in its message", () => {
    const { diagnostics } = lintFixtures({
      [FILE]:
        'export const P = ({ u }) => <label><img src={u} alt="" /><input type="checkbox" /></label>;\n',
    });
    const [refusal] = diagnostics.filter((diagnostic) => diagnostic.rule === "removablePhoto");
    expect(refusal?.message).toContain("RemovablePhoto");
  });

  it.each([
    [
      "the component",
      'export const P = ({ url }) => <RemovablePhoto src={url} name="removeLogo" />;',
    ],
    ["an image alone", 'export const P = ({ url }) => <img src={url} alt="" />;'],
    ["a checkbox alone", 'export const P = () => <input type="checkbox" name="x" />;'],
    [
      "an image beside a radio",
      'export const P = ({ url }) => <label><img src={url} alt="" /><input type="radio" /></label>;',
    ],
  ])("leaves %s alone", (_name, body) => {
    expect(lint(body)).toEqual([]);
  });

  it("leaves RemovablePhoto.tsx and tests alone", () => {
    const body =
      'export const P = ({ u }) => <label><img src={u} alt="" /><input type="checkbox" /></label>;';
    expect(lint(body, "src/components/RemovablePhoto.tsx")).toEqual([]);
    expect(lint(body, "src/components/RemovablePhoto.test.tsx")).toEqual([]);
  });
});
