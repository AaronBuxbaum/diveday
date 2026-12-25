import { sql } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import "@/test/fake-next-server";
import { EmergencyReferenceCard } from "@/components/EmergencyReferenceCard";
import { nowDate } from "@/lib/time/clock";
import { fileScopedShopContext } from "@/test/db";
import { childElements, onlyDrawn } from "@/test/element-of";
import { elementsOf } from "@/test/server-tree";
import { BoatTabPaper } from "./_components/BoatTabPaper";
import { DeckDetails } from "./_components/DeckDetails";
import { DeckRollCall } from "./_components/DeckRollCall";
import { ManifestPaper } from "./_components/ManifestPaper";
import {
  PrintedBoatPaper,
  PrintedKitBlanks,
  PrintedMissingProcedure,
} from "./_components/PrintedBoatProcedure";
import { type Context, expand, manifestPage } from "./page.test-support";
import "@/test/harness";

const ctx = fileScopedShopContext();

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
  const deck = onlyDrawn(page, DeckRollCall);
  const paper = onlyDrawn(page, BoatTabPaper);
  return {
    page,
    view: deck.props.view,
    deck,
    sheet: expand(paper, new Set([BoatTabPaper, ManifestPaper])),
    drawn: expand(page, new Set([DeckDetails, BoatTabPaper, ManifestPaper, PrintedBoatPaper])),
  };
}

describe("the manifest's emergency reference", () => {
  it("is available in Deck Details and on paper", async () => {
    const { view, deck, sheet, drawn } = await drawnManifest();
    const onDeck = elementsOf(
      expand(deck.props.details, new Set([DeckDetails])),
      EmergencyReferenceCard,
    );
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
    const block = PrintedBoatPaper(onlyDrawn(sheet, PrintedBoatPaper).props);
    expect(block.props.className).toBe("break-inside-avoid");
    const children = childElements(block);
    expect(children.map((child) => child.type)).toEqual([
      PrintedMissingProcedure,
      EmergencyReferenceCard,
      PrintedKitBlanks,
    ]);
    expect(String(children[1]?.props.headingId)).toMatch(/emergency-reference-print-heading$/);
  });
});
