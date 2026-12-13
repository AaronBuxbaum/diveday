import { eq } from "drizzle-orm";
import type { ReactElement } from "react";
import { describe, expect, it, vi } from "vitest";
import { cards, shops } from "@/db/schema";
import { getShopById } from "@/db/shop-setup/shops";
import { shopClock } from "@/features/day/shop-clock";
import { counterRentalWaiverStandings } from "@/features/gear/counter-rental-reads";
import { staffTranslator } from "@/i18n/staff-messages";
import { fileScopedShopContext } from "@/test/db";
import { findElements } from "@/test/jsx-inspect";
import { nextHeadersStub } from "@/test/next-headers";
import { SEEDED_OWNER_EMAIL, seededStaffPersonId, staffSession } from "@/test/staff-session";
import { CounterRentalWaiverLine } from "../../_components/CounterRentalWaiverLine";
import { RENT_OUT_PANEL } from "../rental-form";
import { CounterRentalCart } from "./CounterRentalCart";
import { RentalCardSeen } from "./RentalCardSeen";
import { RentalPersonStep } from "./RentalPersonStep";
import { RegisterRentOutPanel } from "./RentOutPanel";

const ctx = fileScopedShopContext();

vi.mock("next/headers", () => nextHeadersStub());

const forced = vi.hoisted(() => ({ signed: false }));

vi.mock("@/features/gear/counter-rental-reads", async (importOriginal) => {
  const real = await importOriginal<typeof import("@/features/gear/counter-rental-reads")>();
  return {
    ...real,
    counterRentalWaiverStandings: async (
      ...args: Parameters<typeof real.counterRentalWaiverStandings>
    ) => {
      const standings = await real.counterRentalWaiverStandings(...args);
      if (!forced.signed) return standings;
      return new Map(
        [...standings].map(([id, standing]) => [id, { ...standing, state: "signed" }]),
      );
    },
  };
});

type Props = Record<string, unknown>;

async function panelFor(personId: string): Promise<unknown> {
  const { db } = ctx;
  const shop = await getShopById(db, ctx.shop.id);
  if (!shop) throw new Error("demo shop missing");
  const owner = await seededStaffPersonId(db, shop.id, SEEDED_OWNER_EMAIL);
  const surface = {
    db,
    shop,
    clock: shopClock(shop),
    session: staffSession({ shopId: shop.id, shopSlug: shop.slug, personId: owner }),
  };
  const shell = RegisterRentOutPanel({
    surface,
    shopSlug: shop.slug,
    search: { add: RENT_OUT_PANEL, personId },
    t: staffTranslator("en-US"),
    locale: "en-US",
  }) as ReactElement<{ children: ReactElement<Props> }>;
  const panel = shell.props.children;
  return (panel.type as (props: Props) => Promise<unknown>)(panel.props);
}

async function cardHolderWithoutSignedWaiver() {
  const holders = await ctx.db
    .selectDistinct({ personId: cards.personId })
    .from(cards)
    .where(eq(cards.shopId, ctx.shop.id))
    .orderBy(cards.personId);
  const standings = await counterRentalWaiverStandings(ctx.db, {
    shopId: ctx.shop.id,
    timezone: ctx.shop.timezone,
    personIds: holders.map((holder) => holder.personId),
  });
  const personId = holders
    .map((holder) => holder.personId)
    .find((id) => standings.get(id)?.state !== "signed");
  if (!personId) throw new Error("the seed has no card holder without a signed waiver");
  return personId;
}

async function cardHolderWithWaiver() {
  const holders = await ctx.db
    .selectDistinct({ personId: cards.personId })
    .from(cards)
    .where(eq(cards.shopId, ctx.shop.id));
  const standings = await counterRentalWaiverStandings(ctx.db, {
    shopId: ctx.shop.id,
    timezone: ctx.shop.timezone,
    personIds: holders.map((holder) => holder.personId),
  });
  const personId = holders.map((holder) => holder.personId).find((id) => standings.has(id));
  if (!personId) throw new Error("the seed has no card holder with a waiver standing");
  return { personId, standing: standings.get(personId) };
}

function waiverSaid(tree: unknown): string | undefined {
  const said = propsOf(tree)
    .filter(([type]) => type === CounterRentalWaiverLine)
    .map(([, props]) => (props.status as { state: string } | undefined)?.state);
  expect(said).toHaveLength(1);
  return said[0];
}

function propsOf(node: unknown, found: Array<[unknown, Props]> = []): Array<[unknown, Props]> {
  if (node === null || typeof node !== "object") return found;
  if (Array.isArray(node)) {
    for (const child of node) propsOf(child, found);
    return found;
  }
  if ("type" in node && "props" in node) {
    const element = node as ReactElement<Props>;
    found.push([element.type, element.props]);
    for (const value of Object.values(element.props ?? {})) propsOf(value, found);
  }
  return found;
}

describe("the new-rental form", () => {
  it("says the picked person's waiver beside their cards, and never gates on it", async () => {
    const { personId, standing } = await cardHolderWithWaiver();
    const tree = await panelFor(personId);
    const [step] = findElements<{ cards: unknown }>(tree, RentalPersonStep);
    expect(step).toBeDefined();
    const cardsProp = step?.props.cards;
    expect(findElements(cardsProp, RentalCardSeen)).toHaveLength(1);
    const lines = findElements<Props>(cardsProp, CounterRentalWaiverLine);
    expect(lines).toHaveLength(1);
    expect(lines[0]?.props.personId).toBe(personId);
    expect(lines[0]?.props.status).toEqual(standing);
    expect(lines[0]?.props).not.toHaveProperty("ticketId");
    const everyLine = propsOf(tree).filter(([type]) => type === CounterRentalWaiverLine);
    expect(everyLine).toHaveLength(1);
    const elsewhere = propsOf(tree)
      .filter(([type]) => type !== CounterRentalWaiverLine)
      .flatMap(([, props]) => Object.keys(props).filter((key) => /waiver/i.test(key)));
    expect(elsewhere).toEqual([]);
  });

  it("still offers the rental to a person whose waiver is not signed", async () => {
    const personId = await cardHolderWithoutSignedWaiver();
    const tree = await panelFor(personId);
    expect(waiverSaid(tree)).not.toBe("signed");
    const forms = propsOf(tree).filter(([type]) => type === "form");
    expect(forms).toHaveLength(1);
    expect(findElements(tree, CounterRentalCart)).toHaveLength(1);
    const disabled = propsOf(forms[0]?.[1]).filter(([, props]) => props.disabled === true);
    expect(disabled).toEqual([]);
  });

  it("hands the cart the same gear, payments and nitrox answer whatever the waiver says", async () => {
    const personId = await cardHolderWithoutSignedWaiver();
    const offered = async () => {
      const tree = await panelFor(personId);
      const [cart] = findElements<Props>(tree, CounterRentalCart);
      const { groups, payments, canUseNitrox, coreKinds, step } = cart?.props ?? {};
      return { said: waiverSaid(tree), groups, payments, canUseNitrox, coreKinds, step };
    };
    const unsigned = await offered();
    forced.signed = true;
    const signed = await offered().finally(() => {
      forced.signed = false;
    });
    expect(unsigned.groups).toBeDefined();
    expect(unsigned.said).not.toBe("signed");
    expect(signed.said).toBe("signed");
    expect({ ...unsigned, said: null }).toEqual({ ...signed, said: null });
  });

  it("hands the cart the shop's own nitrox fill method", async () => {
    await ctx.db
      .update(shops)
      .set({ nitroxFillMethod: "membrane_premix" })
      .where(eq(shops.id, ctx.shop.id));
    const { personId } = await cardHolderWithWaiver();
    const [cart] = findElements<Props>(await panelFor(personId), CounterRentalCart);
    expect(cart?.props.nitroxFillMethod).toBe("membrane_premix");
  });
});
