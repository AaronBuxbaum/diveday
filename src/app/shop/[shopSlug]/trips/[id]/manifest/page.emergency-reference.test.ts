import { sql } from "drizzle-orm";
import { describe, expect, it, vi } from "vitest";
import { EmergencyReferenceCard } from "@/components/EmergencyReferenceCard";
import { nowDate } from "@/lib/time/clock";
import { fileScopedShopContext } from "@/test/db";
import { nextHeadersStub } from "@/test/next-headers";
import { BoatTabPaper } from "./_components/BoatTabPaper";
import { DeckRollCall } from "./_components/DeckRollCall";
import { ManifestPaper } from "./_components/ManifestPaper";
import {
  PrintedBoatPaper,
  PrintedKitBlanks,
  PrintedMissingProcedure,
} from "./_components/PrintedBoatProcedure";
import { type Context, type Element, elementsOf, expand, manifestPage } from "./page.test-support";

const ctx = fileScopedShopContext();

vi.mock("next/headers", () => nextHeadersStub());
vi.mock("next/server", () => ({ after: vi.fn() }));

async function crewedTripDaysAway(ctx: Context): Promise<string> {
  const rows = await ctx.db.execute<{ id: string }>(sql`
    select t.id from trips t
    where t.shop_id = ${ctx.shop.id}
      and t.status = 'scheduled'
      and t.deleted_at is null
      and t.starts_at > ${new Date(nowDate().getTime() + 3 * 24 * 60 * 60 * 1000)}
      and exists (select 1 from trip_assignments a where a.trip_id = t.id)
      and (select count(*) from bookings b where b.trip_id = t.id and b.status <> 'cancelled') >= 2
    order by t.starts_at, t.id
    limit 1`);
  const id = rows.rows[0]?.id;
  if (!id) throw new Error("the seed has no crewed trip with two guests three days out");
  return id;
}

async function drawnManifest() {
  const page = await manifestPage(ctx, await crewedTripDaysAway(ctx));
  const view = elementsOf(page, DeckRollCall)[0]?.props.view as {
    emergencyReference: unknown;
  };
  expect(view).toBeDefined();
  const paper = elementsOf(page, BoatTabPaper);
  expect(paper).toHaveLength(1);
  const deck = elementsOf(page, DeckRollCall);
  expect(deck).toHaveLength(1);
  return {
    page,
    view,
    deck: deck[0] as Element,
    sheet: expand(paper[0], new Set([BoatTabPaper, ManifestPaper])),
    drawn: expand(page, new Set([BoatTabPaper, ManifestPaper, PrintedBoatPaper])),
  };
}

describe("the manifest's emergency reference", () => {
  it("is available in Deck Details and on paper", async () => {
    const { view, deck, sheet, drawn } = await drawnManifest();
    const onDeck = elementsOf(deck.props.details, EmergencyReferenceCard);
    expect(onDeck).toHaveLength(1);
    const printed = elementsOf(sheet, PrintedBoatPaper);
    expect(printed).toHaveLength(1);
    const cards = elementsOf(drawn, EmergencyReferenceCard);
    expect(cards).toHaveLength(2);
    for (const card of cards) expect(card.props.reference).toEqual(view.emergencyReference);
    expect(view.emergencyReference).toBeTruthy();
  });

  it("prints the missing-diver procedure above the numbers and the kit blanks below", async () => {
    const { page, sheet, drawn } = await drawnManifest();
    expect(elementsOf(page, PrintedMissingProcedure)).toHaveLength(0);
    expect(elementsOf(page, PrintedKitBlanks)).toHaveLength(0);
    expect(elementsOf(drawn, PrintedMissingProcedure)).toHaveLength(1);
    expect(elementsOf(drawn, PrintedKitBlanks)).toHaveLength(1);
    const [paper] = elementsOf(sheet, PrintedBoatPaper);
    const block = PrintedBoatPaper(paper?.props as Parameters<typeof PrintedBoatPaper>[0]);
    expect(block.props.className).toBe("break-inside-avoid");
    const order = (block.props.children as Element[]).map((child) => child.type);
    expect(order).toEqual([PrintedMissingProcedure, EmergencyReferenceCard, PrintedKitBlanks]);
    const card = (block.props.children as Element[])[1];
    expect(String(card?.props.headingId)).toMatch(/emergency-reference-print-heading$/);
  });
});
