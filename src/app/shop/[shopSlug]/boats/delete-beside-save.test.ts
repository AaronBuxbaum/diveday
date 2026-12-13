import type { ReactElement } from "react";
import { describe, expect, it, vi } from "vitest";
import { SubmitButton } from "@/components/SubmitButton";
import { InlineConfirm } from "@/components/ui/InlineConfirm";
import { boats } from "@/db/schema";
import { getShopById } from "@/db/shop-setup/shops";
import { getBoatsPage } from "@/features/crew-and-boats/boats-page";
import { shopClock } from "@/features/day/shop-clock";
import { fileScopedShopContext } from "@/test/db";
import { nextHeadersStub } from "@/test/next-headers";
import { SEEDED_OWNER_EMAIL, seededStaffPersonId, staffSession } from "@/test/staff-session";
import { deleteBoatAction, updateBoatAction } from "./actions";
import { BoatsSettingsPageBody } from "./page-body";

const ctx = fileScopedShopContext();

vi.mock("next/headers", () => nextHeadersStub());

type Props = { children?: unknown; action?: unknown; formAction?: unknown };

function elementsIn(node: unknown, found: ReactElement<Props>[] = []): ReactElement<Props>[] {
  if (node === null || typeof node !== "object") return found;
  if (Array.isArray(node)) {
    for (const child of node) elementsIn(child, found);
    return found;
  }
  if ("type" in node && "props" in node) {
    const element = node as ReactElement<Props>;
    found.push(element);
    elementsIn(element.props?.children, found);
  }
  return found;
}

async function boatsPage() {
  const { db } = ctx;
  await db.insert(boats).values({ shopId: ctx.shop.id, name: "Never Sailed", capacity: 6 });
  const shop = await getShopById(db, ctx.shop.id);
  if (!shop?.hasBoatDiving) throw new Error("the demo shop dives from boats");
  const owner = await seededStaffPersonId(db, shop.id, SEEDED_OWNER_EMAIL);
  const tree = await BoatsSettingsPageBody({
    surface: {
      db,
      shop,
      clock: shopClock(shop),
      session: staffSession({ shopId: shop.id, shopSlug: shop.slug, personId: owner }),
    },
    params: { shopSlug: shop.slug },
    searchParams: {},
  });
  const fleet = await getBoatsPage(db, shop.id);
  return { elements: elementsIn(tree), fleetSize: fleet.boats.length };
}

describe("the boats rows", () => {
  it("has no form of its own for Delete", async () => {
    const { elements } = await boatsPage();
    const deletes = elements.filter(
      (element) =>
        element.props.action === deleteBoatAction || element.props.formAction === deleteBoatAction,
    );
    expect(deletes.length).toBeGreaterThan(0);
    expect(deletes.map((element) => element.type)).toEqual(deletes.map(() => InlineConfirm));
  });

  it("posts every Delete confirm to the delete from inside the edit form, after Save", async () => {
    const { elements, fleetSize } = await boatsPage();
    const editForms = elements.filter(
      (element) => element.type === "form" && element.props.action === updateBoatAction,
    );
    expect(editForms).toHaveLength(fleetSize);
    let confirmsInEdits = 0;
    for (const form of editForms) {
      const controls = elementsIn(form.props.children).filter(
        (element) => element.type === SubmitButton || element.type === InlineConfirm,
      );
      expect(controls.map((element) => element.type)).toEqual([SubmitButton, InlineConfirm]);
      expect(controls.map((element) => element.props.formAction)).toEqual([
        updateBoatAction,
        deleteBoatAction,
      ]);
      confirmsInEdits += 1;
    }
    const everyConfirm = elements.filter((element) => element.type === InlineConfirm);
    expect(everyConfirm).toHaveLength(confirmsInEdits);
    const withHistory = everyConfirm.map((element) => "message" in element.props);
    expect(new Set(withHistory)).toEqual(new Set([true, false]));
  });
});
