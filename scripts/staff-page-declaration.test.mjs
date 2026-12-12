import { describe, expect, it } from "vitest";
import { compareDeclarations, isStaffPageDeclaration } from "./check-page-length.mjs";
import { asksTheGate } from "./check-tenant-gates.mjs";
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

  it("is the gate for the tenant check, since staffPage calls requireShopSurface itself", () => {
    expect(asksTheGate(DECLARED)).toBe(true);
    expect(
      asksTheGate(
        `// export default staffPage(GearPageBody)\n${HAND_WRITTEN.replace("requireShopSurface", "readShop")}`,
      ),
    ).toBe(false);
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
  it("refuses a new hand-written staff page and names the declaration", () => {
    const [refusal] = compareDeclarations(new Map([["src/app/shop", 25]]), { "src/app/shop": 24 });
    expect(refusal).toContain("25 staff pages are not declarations, 24 allowed");
    expect(refusal).toContain("export default staffPage(Body");
  });

  it("asks for a conversion to be banked, and leaves an unchanged count alone", () => {
    expect(
      compareDeclarations(new Map([["src/app/shop", 23]]), { "src/app/shop": 24 })[0],
    ).toContain("bank it in this change");
    expect(compareDeclarations(new Map([["src/app/shop", 24]]), { "src/app/shop": 24 })).toEqual(
      [],
    );
  });
});
