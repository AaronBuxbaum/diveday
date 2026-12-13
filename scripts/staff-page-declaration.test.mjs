import { describe, expect, it } from "vitest";
import {
  compareDeclarations,
  declarationProblems,
  isStaffPageDeclaration,
} from "./check-page-length.mjs";
import { bodySpecifier, declaredBody, declaredUuids } from "./staff-page-declaration.mjs";

const DECLARED = `import { canPersonManageGear } from "@/features/gear";
import { staffPage } from "../../_components/declare-staff-page";
import { GearPageBody } from "./page-body";

export const instant = true;

export default staffPage(GearPageBody, {
  allow: canPersonManageGear,
  refusal: { notice: "gear-not-authorized" },
  uuids: ["id", "ticketId"],
});
`;

const HAND_WRITTEN = `export default async function GearPage({ params }) {
  const { shopSlug } = await params;
  const { shop } = await requireShopSurface(shopSlug);
  return <main>{shop.name}</main>;
}
`;

describe("a staff page declaration", () => {
  it("names its body, where the body lives, and the row segments it parses", () => {
    expect(declaredBody(DECLARED)).toBe("GearPageBody");
    expect(bodySpecifier(DECLARED)).toBe("./page-body");
    expect(declaredUuids(DECLARED)).toEqual(["id", "ticketId"]);
  });

  it("reads nothing from a hand-written page", () => {
    expect(declaredBody(HAND_WRITTEN)).toBeNull();
    expect(bodySpecifier(HAND_WRITTEN)).toBeNull();
    expect(declaredUuids(`${HAND_WRITTEN}\nconst uuids = ["id"];`)).toEqual([]);
  });

  it("does not take a declaration inside a comment for the declaration", () => {
    const commented = (declaration) => `${declaration}\n${HAND_WRITTEN}`;
    expect(isStaffPageDeclaration(commented(`/*\n${DECLARED}*/`))).toBe(false);
    expect(isStaffPageDeclaration(commented(`// export default staffPage(GearPageBody)`))).toBe(
      false,
    );
  });

  it("is only the declared shape when its body comes from ./page-body", () => {
    expect(isStaffPageDeclaration(DECLARED)).toBe(true);
    expect(isStaffPageDeclaration(DECLARED.replace('"./page-body"', '"./GearPageBody"'))).toBe(
      false,
    );
    expect(isStaffPageDeclaration(HAND_WRITTEN)).toBe(false);
  });
});

describe("compareDeclarations", () => {
  it("refuses a hand-written staff page by name and names the declaration", () => {
    const [refusal, ...rest] = compareDeclarations(
      new Map([
        ["src/app/shop/[shopSlug]/gear/page.tsx", 0],
        ["src/app/shop/[shopSlug]/orders/page.tsx", 1],
      ]),
    );
    expect(rest).toEqual([]);
    expect(refusal).toContain(
      "src/app/shop/[shopSlug]/orders/page.tsx: not a staffPage declaration",
    );
    expect(refusal).toContain("export default staffPage(Body");
  });

  it("leaves a tree of declarations alone", () => {
    expect(compareDeclarations(new Map([["src/app/shop/[shopSlug]/gear/page.tsx", 0]]))).toEqual(
      [],
    );
  });
});

describe("declarationProblems", () => {
  const declared = (count) =>
    new Map(Array.from({ length: count }, (_, index) => [`src/app/shop/p${index}/page.tsx`, 0]));

  it("refuses a walk that found almost nothing, so an empty tree is never green", () => {
    expect(declarationProblems(new Map())).toEqual([
      "found only 0 staff pages under src/app/shop; the walk is broken",
    ]);
  });

  it("refuses a hand-written page in a full tree", () => {
    const counts = declared(40).set("src/app/shop/x/page.tsx", 1);
    expect(declarationProblems(counts)).toEqual(compareDeclarations(counts));
    expect(declarationProblems(counts)).toHaveLength(1);
  });

  it("leaves a full tree of declarations alone", () => {
    expect(declarationProblems(declared(40))).toEqual([]);
  });
});
