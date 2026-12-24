import { and, eq } from "drizzle-orm";
import { beforeEach, describe, expect, it } from "vitest";
import { recordSelfDeclaredCards } from "@/db/certifications/self-declared-cards";
import { cards, peopleWithRemoved } from "@/db/schema";
import { fileScopedShopContext } from "@/test/db";
import { instance } from "@/test/narrow";
import { SEEDED_OWNER_EMAIL, seededStaffPersonId } from "@/test/staff-session";
import { wholeCard } from "@/test/whole-card";
import { reverseCardReview, reviewCard } from "./card-review";

const ctx = fileScopedShopContext();
const MATCH = { agency: "padi", level: "open_water", number: " P-9 " } as const;
const SEEN = { agency: "ssi", level: "rescue", identifier: " S-4 " } as const;

let owner: string;
let personId: string;

beforeEach(async () => {
  owner = await seededStaffPersonId(ctx.db, ctx.shop.id, SEEDED_OWNER_EMAIL);
  const [diver] = await ctx.db
    .insert(peopleWithRemoved)
    .values({ shopId: ctx.shop.id, fullName: "Clara Claims" })
    .returning();
  if (!diver) throw new Error("diver insert failed");
  personId = diver.id;
});

async function level() {
  const [card] = await ctx.db
    .select()
    .from(cards)
    .where(and(eq(cards.personId, personId), eq(cards.kind, "level")));
  if (!card) throw new Error("no level card");
  return card;
}

async function claimed() {
  await recordSelfDeclaredCards(ctx.db, {
    shopId: ctx.shop.id,
    personId,
    level: "open_water",
    agency: "padi",
    identifier: "P-CLAIMED",
  });
  return (await level()).id;
}

type Answer = Partial<Parameters<typeof reviewCard>[1]>;
const review = (certificationId: string, answer: Answer) =>
  reviewCard(ctx.db, {
    kind: "level",
    shopId: ctx.shop.id,
    certificationId,
    status: "verified",
    reviewedByPersonId: owner,
    ...answer,
  });

describe("a diver's own claim", () => {
  it.each<[string, Answer]>([
    ["with nothing behind it", {}],
    ["on an agency check that matched nothing", { agencyChecked: true }],
    ["on a match nobody checked at the agency", { matchedClaim: MATCH }],
    ["on a sighting passed off as an agency check", { agencyChecked: true, sighting: SEEN }],
    ["on a card read with no number", { sighting: { ...SEEN, identifier: "  " } }],
  ])("is not certified %s", async (_why, answer) => {
    const id = await claimed();
    expect(await review(id, answer)).toEqual({ ok: false, reason: "card_sighting_required" });
    expect(await level()).toMatchObject({ status: "pending", identifier: null });
  });

  it("is certified from the card in a staffer's hand, as that card reads", async () => {
    const id = await claimed();
    expect(await review(id, { sighting: SEEN })).toMatchObject({ ok: true });
    expect(await level()).toMatchObject({
      status: "verified",
      agency: "ssi",
      level: "rescue",
      identifier: "S-4",
      agencyCheckedAt: null,
    });
  });

  it.each([
    ["agency", { ...MATCH, agency: "ssi" as const }],
    ["level", { ...MATCH, level: "instructor" as const }],
  ])("is not certified by a match for another %s than the one claimed", async (_what, other) => {
    const id = await claimed();
    expect(await review(id, { agencyChecked: true, matchedClaim: other })).toEqual({
      ok: false,
      reason: "not_found",
    });
    expect((await level()).status).toBe("pending");
  });

  it("is certified by the agency's match, takes its number, and Undo makes it a claim again", async () => {
    const id = await claimed();
    expect(await review(id, { agencyChecked: true, matchedClaim: MATCH })).toMatchObject({
      ok: true,
    });
    const checked = await level();
    expect(checked).toMatchObject({ status: "verified", identifier: "P-9" });

    const undone = await reverseCardReview(ctx.db, {
      kind: "level",
      shopId: ctx.shop.id,
      certificationId: id,
      reviewedAt: instance(checked.reviewedAt, Date),
      reversingAgencyCheck: true,
    });
    expect(undone).toEqual({ ok: true, personId });
    expect(await level()).toMatchObject({
      status: "pending",
      identifier: null,
      agencyCheckedAt: null,
    });
  });
});

it("a card staff captured keeps its own facts through a review and its Undo", async () => {
  const [card] = await ctx.db
    .insert(cards)
    .values(
      wholeCard({
        kind: "level",
        shopId: ctx.shop.id,
        personId,
        agency: "naui",
        level: "open_water",
        identifier: "N-1",
        status: "pending",
      }),
    )
    .returning();
  if (!card) throw new Error("card insert failed");
  await review(card.id, { matchedClaim: MATCH, agencyChecked: true, sighting: SEEN });
  const kept = { agency: "naui", level: "open_water", identifier: "N-1" };
  const reviewed = await level();
  expect(reviewed).toMatchObject({ ...kept, status: "verified" });
  await reverseCardReview(ctx.db, {
    kind: "level",
    shopId: ctx.shop.id,
    certificationId: card.id,
    reviewedAt: instance(reviewed.reviewedAt, Date),
    reversingAgencyCheck: true,
  });
  expect(await level()).toMatchObject({ ...kept, status: "pending" });
});
