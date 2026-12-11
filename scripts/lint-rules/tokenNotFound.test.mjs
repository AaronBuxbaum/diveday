import { describe, expect, it } from "vitest";

import { refusals } from "./lint-fixtures.mjs";

const FILE = "src/app/(token)/waiver/[token]/page.tsx";
const lint = (body, file = FILE) => refusals({ [file]: `${body}\n` }, "tokenNotFound");

describe("tokenNotFound", () => {
  it("refuses notFound called through a namespace import", () => {
    const body =
      'import * as nav from "next/navigation";\nexport default function Page() {\n  nav.notFound();\n}';
    expect(lint(body)).toEqual([`${FILE}:3`]);
  });

  it("accepts a redirect through the namespace", () => {
    const body =
      'import * as nav from "next/navigation";\nexport default function Page() {\n  nav.redirect("/");\n}';
    expect(lint(body)).toEqual([]);
  });

  it("leaves pages outside the token folder alone", () => {
    const body =
      'import * as nav from "next/navigation";\nexport default function Page() {\n  nav.notFound();\n}';
    expect(lint(body, "src/app/shop/[shopSlug]/page.tsx")).toEqual([]);
  });
});
