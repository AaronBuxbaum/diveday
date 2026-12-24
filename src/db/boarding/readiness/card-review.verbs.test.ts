import { and, eq, sql } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { createBookingParty } from "@/db/bookings/bookings";
import { cards, courses, tripAssignments } from "@/db/schema";
import { createTrip, listStaff } from "@/db/trips/trips";
import { nowDate } from "@/lib/time/clock";
import { advanceClock } from "@/test/clock";
import { fileScopedShopContext } from "@/test/db";
import { wholeCard } from "@/test/whole-card";
import { CARD_RULES } from "./card-rules";
import { cardVerbs, KINDS, type Kind } from "./card-verbs.test-support";

/**
 * **What each card verb does to each kind of card, recorded.** Where the three
 * lines of a table differ, a level, a specialty and a nitrox card are treated
 * differently on purpose or by accident, and changing one is a decision about
 * the evidence a gate reads. Never re-record a table to make a refactor pass.
 */

const ctx = fileScopedShopContext();

const BEFORE = new Date("2026-01-02T03:04:05.000Z");
const NOBODY = "00000000-0000-4000-8000-000000000000";

async function cast() {
  const { db, shop } = ctx;
  const staff = await listStaff(db, shop.id);
  const instructor = staff.find((entry) => entry.roles.includes("instructor"));
  if (!instructor) throw new Error("seeded fixture missing an instructor");
  const colleague = staff.find((entry) => entry.person.id !== instructor.person.id);
  if (!colleague) throw new Error("seeded fixture needs a second staffer");
  const [course] = await db
    .select()
    .from(courses)
    .where(and(eq(courses.shopId, shop.id), eq(courses.title, "Open Water Diver")));
  if (!course) throw new Error("seeded course missing");
  const startsAt = nowDate();
  const trip = await createTrip(db, {
    shopId: shop.id,
    courseId: course.id,
    title: "Card verbs session",
    startsAt,
    endsAt: new Date(startsAt.getTime() + 4 * 60 * 60 * 1000),
    capacity: 8,
    plannedDives: 2,
  });
  if (!trip) throw new Error("failed to create course trip");
  await db
    .insert(tripAssignments)
    .values({ shopId: shop.id, tripId: trip.id, personId: instructor.person.id });
  const party = await createBookingParty(db, [
    {
      actor: "staff",
      shopId: shop.id,
      tripId: trip.id,
      fullName: "Card Verbs Diver",
      email: "card-verbs@example.com",
    },
  ]);
  const personId = party.ok ? party.bookings[0]?.personId : undefined;
  if (!personId) throw new Error("booking failed");
  return {
    db,
    shopId: shop.id,
    personId,
    staffId: instructor.person.id,
    colleagueId: colleague.person.id,
    trip,
    course,
  };
}

type Cast = Awaited<ReturnType<typeof cast>>;
type CardValues = Partial<typeof cards.$inferInsert>;

/** What the kind column requires beside it. */
function kindShape(kind: Kind): CardValues {
  if (kind === "level") return { kind, level: "advanced_open_water" };
  if (kind === "specialty") return { kind, specialty: "wreck" };
  return { kind };
}

async function fileCard(c: Cast, kind: Kind, values: CardValues = {}) {
  const reviewed = values.reviewedAt || (values.status === "verified" && !values.importedAt);
  const [row] = await c.db
    .insert(cards)
    .values(
      wholeCard({
        kind,
        shopId: c.shopId,
        personId: c.personId,
        agency: "padi",
        identifier: "ON-FILE-1",
        ...kindShape(kind),
        ...(reviewed ? { reviewedByPersonId: c.colleagueId } : {}),
        ...(values.issuedByShopAt ? { issuedByPersonId: c.colleagueId } : {}),
        ...values,
      }),
    )
    .returning();
  if (!row) throw new Error("card did not insert");
  return row;
}

/** The card a nitrox or specialty card was listed by; a level card has none (`cards_listed_from_not_level`). */
async function listedFrom(c: Cast, kind: Kind): Promise<CardValues> {
  if (kind === "level") return {};
  const source = await fileCard(c, "level", { identifier: `SOURCE-${kind}` });
  return { listedFromCertificationId: source.id };
}

async function stored(c: Cast, id: string): Promise<string> {
  const [row] = await c.db.select().from(cards).where(eq(cards.id, id));
  if (!row) return "no row";
  const at = (name: string, value: Date | null) =>
    value && `${name}${value.getTime() === BEFORE.getTime() ? " before" : ""}`;
  const by = (name: string, id: string | null) =>
    id && `${name} by ${id === c.staffId ? "the staffer" : "another staffer"}`;
  return [
    row.status,
    `${row.agency} ${row.identifier === null ? "no number" : JSON.stringify(row.identifier)}`,
    row.level,
    row.specialty,
    row.reviewNote !== null && `note ${JSON.stringify(row.reviewNote)}`,
    at("reviewed", row.reviewedAt),
    by("reviewed", row.reviewedByPersonId),
    at("agency-checked", row.agencyCheckedAt),
    at("self-declared", row.selfDeclaredAt),
    at("imported", row.importedAt),
    at("shop-issued", row.issuedByShopAt),
    by("issued", row.issuedByPersonId),
    row.issuedFromTripId === c.trip.id && "from the session",
    at("deleted", row.deletedAt),
    row.deletionKind && `deletion ${row.deletionKind}`,
    by("deleted", row.deletedByPersonId),
  ]
    .filter(Boolean)
    .join(", ");
}

function said(outcome: unknown): string {
  if (typeof outcome === "boolean") return String(outcome);
  if (outcome === null) return "refused";
  if (typeof outcome === "object" && "ok" in outcome) {
    return "reason" in outcome ? String(outcome.reason) : "ok";
  }
  return "written";
}

/** Inside a savepoint: a write the database refused leaves the rest of the table readable. */
async function answer(c: Cast, call: () => Promise<unknown>): Promise<string> {
  await c.db.execute(sql`savepoint card_verb`);
  let outcome = "THROWS";
  try {
    outcome = said(await call());
    await c.db.execute(sql`release savepoint card_verb`);
  } catch {
    await c.db.execute(sql`rollback to savepoint card_verb`);
  }
  return outcome;
}

/** One line per kind: what the verb answered, then the row it left. */
async function table(line: (c: Cast, kind: Kind) => Promise<string>): Promise<string> {
  const c = await cast();
  const lines: string[] = [];
  for (const kind of KINDS) lines.push(`${kind}: ${await line(c, kind)}`);
  return `\n${lines.join("\n")}\n`;
}

it("records every kind of card the rules name", () => {
  expect(Object.keys(CARD_RULES)).toEqual(KINDS);
});

describe("create", () => {
  type CreateInput = Parameters<typeof cardVerbs.create>[2];
  const created = (over: Partial<CreateInput>, onFile?: string) =>
    table(async (c, kind) => {
      if (onFile) {
        await fileCard(c, kind, {
          identifier: onFile,
          ...(kind === "specialty" ? { specialty: "deep" } : {}),
        });
      }
      const input = {
        shopId: c.shopId,
        personId: c.personId,
        agency: "padi",
        identifier: "  NEW-1  ",
        ...over,
      } as const;
      let id: string | undefined;
      const outcome = await answer(c, async () => {
        const card = await cardVerbs.create(c.db, kind, input);
        id = card?.id;
        return card;
      });
      return id ? `${outcome} | ${await stored(c, id)}` : outcome;
    });

  it("files a staffer's capture pending", async () => {
    expect(await created({})).toMatchInlineSnapshot(`
      "
      level: written | pending, padi "NEW-1", rescue
      specialty: written | pending, padi "NEW-1", deep
      nitrox: written | pending, padi "NEW-1"
      "
    `);
  });
  it("stamps a diver's own word", async () => {
    expect(await created({ selfDeclaredAt: BEFORE })).toMatchInlineSnapshot(`
      "
      level: written | pending, padi "NEW-1", rescue, self-declared before
      specialty: written | pending, padi "NEW-1", deep, self-declared before
      nitrox: written | pending, padi "NEW-1", self-declared before
      "
    `);
  });
  it("refuses a number already on a live card, in any case", async () => {
    expect(await created({}, "new-1")).toMatchInlineSnapshot(`
      "
      level: refused
      specialty: refused
      nitrox: refused
      "
    `);
  });
  it("refuses a person who is not this shop's", async () => {
    expect(await created({ personId: NOBODY })).toMatchInlineSnapshot(`
      "
      level: refused
      specialty: refused
      nitrox: refused
      "
    `);
  });
});

describe("review", () => {
  type ReviewInput = Parameters<typeof cardVerbs.review>[2];
  const sighting = { agency: "ssi", identifier: " SEEN-1 ", level: "open_water" } as const;
  const matchedClaim = {
    agency: "padi",
    level: "advanced_open_water",
    number: " PAGE-1 ",
  } as const;
  const declared = { selfDeclaredAt: BEFORE, identifier: null };

  const reviewed = (
    values: CardValues,
    over: Partial<ReviewInput> = {},
    before?: (c: Cast, kind: Kind) => Promise<CardValues | undefined>,
  ) =>
    table(async (c, kind) => {
      const more = await before?.(c, kind);
      const card = await fileCard(c, kind, { ...values, ...more });
      const outcome = await answer(c, () =>
        cardVerbs.review(c.db, kind, {
          shopId: c.shopId,
          certificationId: card.id,
          reviewedByPersonId: c.staffId,
          ...over,
        }),
      );
      return `${outcome} | ${await stored(c, card.id)}`;
    });

  it("certifies a captured card on one tap", async () => {
    expect(await reviewed({})).toMatchInlineSnapshot(`
      "
      level: ok | verified, padi "ON-FILE-1", advanced_open_water, reviewed, reviewed by the staffer
      specialty: ok | verified, padi "ON-FILE-1", wreck, reviewed, reviewed by the staffer
      nitrox: ok | verified, padi "ON-FILE-1", reviewed, reviewed by the staffer
      "
    `);
  });
  it("writes the reviewer's own note over the one on file", async () => {
    expect(
      await reviewed({ reviewNote: "on file" }, { reviewNote: " mine " }),
    ).toMatchInlineSnapshot(`
      "
      level: ok | verified, padi "ON-FILE-1", advanced_open_water, note "mine", reviewed, reviewed by the staffer
      specialty: ok | verified, padi "ON-FILE-1", wreck, note "mine", reviewed, reviewed by the staffer
      nitrox: ok | verified, padi "ON-FILE-1", note "mine", reviewed, reviewed by the staffer
      "
    `);
  });
  it("meets a note on file with none of its own", async () => {
    expect(await reviewed({ reviewNote: "on file" }, { reviewNote: "  " })).toMatchInlineSnapshot(`
      "
      level: ok | verified, padi "ON-FILE-1", advanced_open_water, reviewed, reviewed by the staffer
      specialty: ok | verified, padi "ON-FILE-1", wreck, note "on file", reviewed, reviewed by the staffer
      nitrox: ok | verified, padi "ON-FILE-1", note "on file", reviewed, reviewed by the staffer
      "
    `);
  });
  it("ignores a sighting on a card that needs none", async () => {
    expect(await reviewed({}, { sighting })).toMatchInlineSnapshot(`
      "
      level: ok | verified, padi "ON-FILE-1", advanced_open_water, reviewed, reviewed by the staffer
      specialty: ok | verified, padi "ON-FILE-1", wreck, reviewed, reviewed by the staffer
      nitrox: ok | verified, padi "ON-FILE-1", reviewed, reviewed by the staffer
      "
    `);
  });
  it("confirms an imported card", async () => {
    expect(await reviewed({ status: "verified", importedAt: BEFORE })).toMatchInlineSnapshot(`
      "
      level: ok | verified, padi "ON-FILE-1", advanced_open_water, reviewed, reviewed by the staffer, imported before
      specialty: ok | verified, padi "ON-FILE-1", wreck, reviewed, reviewed by the staffer, imported before
      nitrox: ok | verified, padi "ON-FILE-1", reviewed, reviewed by the staffer, imported before
      "
    `);
  });
  it("stamps an agency check", async () => {
    expect(await reviewed({}, { agencyChecked: true })).toMatchInlineSnapshot(`
      "
      level: ok | verified, padi "ON-FILE-1", advanced_open_water, reviewed, reviewed by the staffer, agency-checked
      specialty: ok | verified, padi "ON-FILE-1", wreck, reviewed, reviewed by the staffer, agency-checked
      nitrox: ok | verified, padi "ON-FILE-1", reviewed, reviewed by the staffer, agency-checked
      "
    `);
  });
  it("clears an earlier agency check when a hand reviews again", async () => {
    expect(
      await reviewed({ status: "verified", agencyCheckedAt: BEFORE, reviewedAt: BEFORE }),
    ).toMatchInlineSnapshot(`
      "
      level: ok | verified, padi "ON-FILE-1", advanced_open_water, reviewed, reviewed by the staffer
      specialty: ok | verified, padi "ON-FILE-1", wreck, reviewed, reviewed by the staffer
      nitrox: ok | verified, padi "ON-FILE-1", reviewed, reviewed by the staffer
      "
    `);
  });
  it("refuses a self-declared card nobody has seen", async () => {
    expect(await reviewed(declared)).toMatchInlineSnapshot(`
      "
      level: card_sighting_required | pending, padi no number, advanced_open_water, self-declared before
      specialty: card_sighting_required | pending, padi no number, wreck, self-declared before
      nitrox: card_sighting_required | pending, padi no number, self-declared before
      "
    `);
  });
  it("refuses a self-declared card on a blank number", async () => {
    expect(
      await reviewed(declared, { sighting: { ...sighting, identifier: "  " } }),
    ).toMatchInlineSnapshot(`
      "
      level: card_sighting_required | pending, padi no number, advanced_open_water, self-declared before
      specialty: card_sighting_required | pending, padi no number, wreck, self-declared before
      nitrox: card_sighting_required | pending, padi no number, self-declared before
      "
    `);
  });
  it("certifies a self-declared card as it was sighted", async () => {
    expect(await reviewed(declared, { sighting })).toMatchInlineSnapshot(`
      "
      level: ok | verified, ssi "SEEN-1", open_water, reviewed, reviewed by the staffer, self-declared before
      specialty: ok | verified, ssi "SEEN-1", wreck, reviewed, reviewed by the staffer, self-declared before
      nitrox: ok | verified, ssi "SEEN-1", reviewed, reviewed by the staffer, self-declared before
      "
    `);
  });
  it("meets a sighted number already on another live card", async () => {
    expect(
      await reviewed(declared, { sighting }, async (c, kind) => {
        await fileCard(c, kind, { agency: "ssi", identifier: "seen-1" });
        return undefined;
      }),
    ).toMatchInlineSnapshot(`
      "
      level: duplicate_card | pending, padi no number, advanced_open_water, self-declared before
      specialty: THROWS | pending, padi no number, wreck, self-declared before
      nitrox: duplicate_card | pending, padi no number, self-declared before
      "
    `);
  });
  it("meets a self-declared card an agency page names", async () => {
    expect(await reviewed(declared, { agencyChecked: true, matchedClaim })).toMatchInlineSnapshot(`
      "
      level: ok | verified, padi "PAGE-1", advanced_open_water, reviewed, reviewed by the staffer, agency-checked, self-declared before
      specialty: card_sighting_required | pending, padi no number, wreck, self-declared before
      nitrox: card_sighting_required | pending, padi no number, self-declared before
      "
    `);
  });
  it("meets a self-declared card an agency page names with no number", async () => {
    expect(
      await reviewed(declared, {
        agencyChecked: true,
        matchedClaim: { ...matchedClaim, number: null },
      }),
    ).toMatchInlineSnapshot(`
      "
      level: ok | verified, padi no number, advanced_open_water, reviewed, reviewed by the staffer, agency-checked, self-declared before
      specialty: card_sighting_required | pending, padi no number, wreck, self-declared before
      nitrox: card_sighting_required | pending, padi no number, self-declared before
      "
    `);
  });
  it("meets a self-declared card an agency page names at another level", async () => {
    expect(
      await reviewed(declared, {
        agencyChecked: true,
        matchedClaim: { ...matchedClaim, level: "instructor" },
      }),
    ).toMatchInlineSnapshot(`
      "
      level: not_found | pending, padi no number, advanced_open_water, self-declared before
      specialty: card_sighting_required | pending, padi no number, wreck, self-declared before
      nitrox: card_sighting_required | pending, padi no number, self-declared before
      "
    `);
  });
  it("meets a self-declared card checked with a sighting and no matched claim", async () => {
    expect(await reviewed(declared, { agencyChecked: true, sighting })).toMatchInlineSnapshot(`
      "
      level: card_sighting_required | pending, padi no number, advanced_open_water, self-declared before
      specialty: card_sighting_required | pending, padi no number, wreck, self-declared before
      nitrox: card_sighting_required | pending, padi no number, self-declared before
      "
    `);
  });
  it("meets a pending card this shop issued, unsighted", async () => {
    expect(
      await reviewed({ issuedByShopAt: BEFORE, identifier: null, status: "pending" }),
    ).toMatchInlineSnapshot(`
      "
      level: ok | verified, padi no number, advanced_open_water, reviewed, reviewed by the staffer, shop-issued before, issued by another staffer
      specialty: card_sighting_required | pending, padi no number, wreck, shop-issued before, issued by another staffer
      nitrox: card_sighting_required | pending, padi no number, shop-issued before, issued by another staffer
      "
    `);
  });
  it("meets a pending card this shop issued, sighted", async () => {
    expect(
      await reviewed({ issuedByShopAt: BEFORE, identifier: null, status: "pending" }, { sighting }),
    ).toMatchInlineSnapshot(`
      "
      level: ok | verified, padi no number, advanced_open_water, reviewed, reviewed by the staffer, shop-issued before, issued by another staffer
      specialty: ok | verified, ssi "SEEN-1", wreck, reviewed, reviewed by the staffer, shop-issued before, issued by another staffer
      nitrox: ok | verified, ssi "SEEN-1", reviewed, reviewed by the staffer, shop-issued before, issued by another staffer
      "
    `);
  });
  it("asks for the card when a listed one has no number", async () => {
    expect(
      await reviewed({}, {}, async (c, kind) =>
        kind === "level" ? undefined : { ...(await listedFrom(c, kind)), identifier: null },
      ),
    ).toMatchInlineSnapshot(`
      "
      level: ok | verified, padi "ON-FILE-1", advanced_open_water, reviewed, reviewed by the staffer
      specialty: card_sighting_required | pending, padi no number, wreck
      nitrox: card_sighting_required | pending, padi no number
      "
    `);
  });
  it("refuses a deleted card", async () => {
    expect(await reviewed({ deletedAt: BEFORE })).toMatchInlineSnapshot(`
      "
      level: not_found | pending, padi "ON-FILE-1", advanced_open_water, deleted before, deletion system
      specialty: not_found | pending, padi "ON-FILE-1", wreck, deleted before, deletion system
      nitrox: not_found | pending, padi "ON-FILE-1", deleted before, deletion system
      "
    `);
  });
  it("refuses a reviewer who is not live staff", async () => {
    expect(await reviewed({}, { reviewedByPersonId: NOBODY })).toMatchInlineSnapshot(`
      "
      level: staff_not_found | pending, padi "ON-FILE-1", advanced_open_water
      specialty: staff_not_found | pending, padi "ON-FILE-1", wreck
      nitrox: staff_not_found | pending, padi "ON-FILE-1"
      "
    `);
  });
  it("refuses a reviewer who is not staff of the shop named", async () => {
    expect(await reviewed({}, { shopId: NOBODY })).toMatchInlineSnapshot(`
      "
      level: staff_not_found | pending, padi "ON-FILE-1", advanced_open_water
      specialty: staff_not_found | pending, padi "ON-FILE-1", wreck
      nitrox: staff_not_found | pending, padi "ON-FILE-1"
      "
    `);
  });
  it("refuses a card of another kind", async () => {
    expect(
      await table(async (c, kind) => {
        const card = await fileCard(c, kind === "level" ? "nitrox" : "level", {
          identifier: `OTHER-${kind}`,
        });
        const outcome = await answer(c, () =>
          cardVerbs.review(c.db, kind, {
            shopId: c.shopId,
            certificationId: card.id,
            reviewedByPersonId: c.staffId,
          }),
        );
        return `${outcome} | ${await stored(c, card.id)}`;
      }),
    ).toMatchInlineSnapshot(`
      "
      level: not_found | pending, padi "OTHER-level"
      specialty: not_found | pending, padi "OTHER-specialty", advanced_open_water
      nitrox: not_found | pending, padi "OTHER-nitrox", advanced_open_water
      "
    `);
  });
});

describe.each(["unreview", "reverse"] as const)("undo a review (%s)", (verb) => {
  const reviewedCard: CardValues = { status: "verified", reviewedAt: BEFORE };

  const undone = (
    values: CardValues,
    more?: (c: Cast, kind: Kind) => Promise<CardValues>,
    offered = BEFORE,
    shopId?: string,
  ) =>
    table(async (c, kind) => {
      const card = await fileCard(c, kind, { ...values, ...(await more?.(c, kind)) });
      const outcome = await answer(c, () =>
        cardVerbs[verb](c.db, kind, {
          shopId: shopId ?? c.shopId,
          certificationId: card.id,
          reviewedAt: offered,
        }),
      );
      return `${outcome} | ${await stored(c, card.id)}`;
    });

  it("puts a captured card back to pending", async () => {
    expect(await undone({ ...reviewedCard, reviewNote: "mine" })).toMatchInlineSnapshot(`
      "
      level: ok | pending, padi "ON-FILE-1", advanced_open_water
      specialty: ok | pending, padi "ON-FILE-1", wreck
      nitrox: ok | pending, padi "ON-FILE-1"
      "
    `);
  });
  it("puts an imported card back to unconfirmed", async () => {
    expect(await undone({ ...reviewedCard, importedAt: BEFORE })).toMatchInlineSnapshot(`
      "
      level: ok | verified, padi "ON-FILE-1", advanced_open_water, imported before
      specialty: ok | verified, padi "ON-FILE-1", wreck, imported before
      nitrox: ok | verified, padi "ON-FILE-1", imported before
      "
    `);
  });
  it("refuses a card nobody reviewed", async () => {
    expect(await undone({})).toMatchInlineSnapshot(`
      "
      level: not_reviewed | pending, padi "ON-FILE-1", advanced_open_water
      specialty: not_reviewed | pending, padi "ON-FILE-1", wreck
      nitrox: not_reviewed | pending, padi "ON-FILE-1"
      "
    `);
  });
  it("refuses a later review than the one it was offered for", async () => {
    expect(await undone(reviewedCard, undefined, new Date(0))).toMatchInlineSnapshot(`
      "
      level: stale | verified, padi "ON-FILE-1", advanced_open_water, reviewed before, reviewed by another staffer
      specialty: stale | verified, padi "ON-FILE-1", wreck, reviewed before, reviewed by another staffer
      nitrox: stale | verified, padi "ON-FILE-1", reviewed before, reviewed by another staffer
      "
    `);
  });
  it("refuses a review an agency check made", async () => {
    expect(await undone({ ...reviewedCard, agencyCheckedAt: BEFORE })).toMatchInlineSnapshot(`
      "
      level: agency_checked | verified, padi "ON-FILE-1", advanced_open_water, reviewed before, reviewed by another staffer, agency-checked before
      specialty: agency_checked | verified, padi "ON-FILE-1", wreck, reviewed before, reviewed by another staffer, agency-checked before
      nitrox: agency_checked | verified, padi "ON-FILE-1", reviewed before, reviewed by another staffer, agency-checked before
      "
    `);
  });
  it("refuses a sighted self-declaration", async () => {
    expect(await undone({ ...reviewedCard, selfDeclaredAt: BEFORE })).toMatchInlineSnapshot(`
      "
      level: sighted_card | verified, padi "ON-FILE-1", advanced_open_water, reviewed before, reviewed by another staffer, self-declared before
      specialty: sighted_card | verified, padi "ON-FILE-1", wreck, reviewed before, reviewed by another staffer, self-declared before
      nitrox: sighted_card | verified, padi "ON-FILE-1", reviewed before, reviewed by another staffer, self-declared before
      "
    `);
  });
  it("refuses a card this shop issued", async () => {
    expect(await undone({ ...reviewedCard, issuedByShopAt: BEFORE })).toMatchInlineSnapshot(`
      "
      level: sighted_card | verified, padi "ON-FILE-1", advanced_open_water, reviewed before, reviewed by another staffer, shop-issued before, issued by another staffer
      specialty: sighted_card | verified, padi "ON-FILE-1", wreck, reviewed before, reviewed by another staffer, shop-issued before, issued by another staffer
      nitrox: sighted_card | verified, padi "ON-FILE-1", reviewed before, reviewed by another staffer, shop-issued before, issued by another staffer
      "
    `);
  });
  it("keeps the agency's words on a listed card", async () => {
    expect(
      await undone({ ...reviewedCard, reviewNote: "the page's words" }, listedFrom),
    ).toMatchInlineSnapshot(`
      "
      level: ok | pending, padi "ON-FILE-1", advanced_open_water
      specialty: ok | pending, padi "ON-FILE-1", wreck, note "the page's words"
      nitrox: ok | pending, padi "ON-FILE-1", note "the page's words"
      "
    `);
  });
  it("meets a listed card at an agency that numbers each card", async () => {
    expect(await undone({ ...reviewedCard, agency: "sdi" }, listedFrom)).toMatchInlineSnapshot(`
      "
      level: ok | pending, sdi "ON-FILE-1", advanced_open_water
      specialty: sighted_card | verified, sdi "ON-FILE-1", wreck, reviewed before, reviewed by another staffer
      nitrox: sighted_card | verified, sdi "ON-FILE-1", reviewed before, reviewed by another staffer
      "
    `);
  });
  it("refuses a deleted card", async () => {
    expect(await undone({ ...reviewedCard, deletedAt: BEFORE })).toMatchInlineSnapshot(`
      "
      level: not_found | verified, padi "ON-FILE-1", advanced_open_water, reviewed before, reviewed by another staffer, deleted before, deletion system
      specialty: not_found | verified, padi "ON-FILE-1", wreck, reviewed before, reviewed by another staffer, deleted before, deletion system
      nitrox: not_found | verified, padi "ON-FILE-1", reviewed before, reviewed by another staffer, deleted before, deletion system
      "
    `);
  });
  it("refuses another shop's card", async () => {
    expect(await undone(reviewedCard, undefined, BEFORE, NOBODY)).toMatchInlineSnapshot(`
      "
      level: not_found | verified, padi "ON-FILE-1", advanced_open_water, reviewed before, reviewed by another staffer
      specialty: not_found | verified, padi "ON-FILE-1", wreck, reviewed before, reviewed by another staffer
      nitrox: not_found | verified, padi "ON-FILE-1", reviewed before, reviewed by another staffer
      "
    `);
  });
});

describe("undo an agency check (reverse, reversingAgencyCheck)", () => {
  const checked: CardValues = {
    status: "verified",
    reviewedAt: BEFORE,
    agencyCheckedAt: BEFORE,
    reviewNote: "the page's words",
  };
  const undone = (values: CardValues, more?: (c: Cast, kind: Kind) => Promise<CardValues>) =>
    table(async (c, kind) => {
      const card = await fileCard(c, kind, { ...values, ...(await more?.(c, kind)) });
      const outcome = await answer(c, () =>
        cardVerbs.reverse(c.db, kind, {
          shopId: c.shopId,
          certificationId: card.id,
          reviewedAt: BEFORE,
          reversingAgencyCheck: true,
        }),
      );
      return `${outcome} | ${await stored(c, card.id)}`;
    });

  it("puts a captured card back to pending", async () => {
    expect(await undone(checked)).toMatchInlineSnapshot(`
      "
      level: ok | pending, padi "ON-FILE-1", advanced_open_water
      specialty: ok | pending, padi "ON-FILE-1", wreck
      nitrox: ok | pending, padi "ON-FILE-1"
      "
    `);
  });
  it("meets a self-declared card the page certified", async () => {
    expect(await undone({ ...checked, selfDeclaredAt: BEFORE })).toMatchInlineSnapshot(`
      "
      level: ok | pending, padi no number, advanced_open_water, self-declared before
      specialty: sighted_card | verified, padi "ON-FILE-1", wreck, note "the page's words", reviewed before, reviewed by another staffer, agency-checked before, self-declared before
      nitrox: sighted_card | verified, padi "ON-FILE-1", note "the page's words", reviewed before, reviewed by another staffer, agency-checked before, self-declared before
      "
    `);
  });
  it("meets a self-declared card a hand certified", async () => {
    expect(
      await undone({ ...checked, agencyCheckedAt: null, selfDeclaredAt: BEFORE }),
    ).toMatchInlineSnapshot(`
      "
      level: sighted_card | verified, padi "ON-FILE-1", advanced_open_water, note "the page's words", reviewed before, reviewed by another staffer, self-declared before
      specialty: sighted_card | verified, padi "ON-FILE-1", wreck, note "the page's words", reviewed before, reviewed by another staffer, self-declared before
      nitrox: sighted_card | verified, padi "ON-FILE-1", note "the page's words", reviewed before, reviewed by another staffer, self-declared before
      "
    `);
  });
  it("refuses a card this shop issued", async () => {
    expect(await undone({ ...checked, issuedByShopAt: BEFORE })).toMatchInlineSnapshot(`
      "
      level: sighted_card | verified, padi "ON-FILE-1", advanced_open_water, note "the page's words", reviewed before, reviewed by another staffer, agency-checked before, shop-issued before, issued by another staffer
      specialty: sighted_card | verified, padi "ON-FILE-1", wreck, note "the page's words", reviewed before, reviewed by another staffer, agency-checked before, shop-issued before, issued by another staffer
      nitrox: sighted_card | verified, padi "ON-FILE-1", note "the page's words", reviewed before, reviewed by another staffer, agency-checked before, shop-issued before, issued by another staffer
      "
    `);
  });
  it("puts back a listed card at an agency that numbers each card", async () => {
    expect(await undone({ ...checked, agency: "sdi" }, listedFrom)).toMatchInlineSnapshot(`
      "
      level: ok | pending, sdi "ON-FILE-1", advanced_open_water
      specialty: ok | pending, sdi "ON-FILE-1", wreck, note "the page's words"
      nitrox: ok | pending, sdi "ON-FILE-1", note "the page's words"
      "
    `);
  });
});

describe("delete", () => {
  const removed = (
    values: CardValues,
    of: (kind: Kind) => Kind = (kind) => kind,
    shopId?: string,
  ) =>
    table(async (c, kind) => {
      const card = await fileCard(c, of(kind), { identifier: `GONE-${kind}`, ...values });
      const outcome = await answer(c, () =>
        cardVerbs.remove(c.db, kind, {
          shopId: shopId ?? c.shopId,
          certificationId: card.id,
          deletedByPersonId: c.staffId,
        }),
      );
      return `${outcome} | ${await stored(c, card.id)}`;
    });

  it("archives the row as a staffer's own delete", async () => {
    expect(await removed({})).toMatchInlineSnapshot(`
      "
      level: true | pending, padi "GONE-level", advanced_open_water, deleted, deletion staff, deleted by the staffer
      specialty: true | pending, padi "GONE-specialty", wreck, deleted, deletion staff, deleted by the staffer
      nitrox: true | pending, padi "GONE-nitrox", deleted, deletion staff, deleted by the staffer
      "
    `);
  });
  it("does nothing to a card already deleted", async () => {
    expect(await removed({ deletedAt: BEFORE })).toMatchInlineSnapshot(`
      "
      level: false | pending, padi "GONE-level", advanced_open_water, deleted before, deletion system
      specialty: false | pending, padi "GONE-specialty", wreck, deleted before, deletion system
      nitrox: false | pending, padi "GONE-nitrox", deleted before, deletion system
      "
    `);
  });
  it("does nothing to a card of another kind", async () => {
    expect(
      await removed({}, (kind) => (kind === "level" ? "nitrox" : "level")),
    ).toMatchInlineSnapshot(`
      "
      level: false | pending, padi "GONE-level"
      specialty: false | pending, padi "GONE-specialty", advanced_open_water
      nitrox: false | pending, padi "GONE-nitrox", advanced_open_water
      "
    `);
  });
  it("does nothing to another shop's card", async () => {
    expect(await removed({}, undefined, NOBODY)).toMatchInlineSnapshot(`
      "
      level: false | pending, padi "GONE-level", advanced_open_water
      specialty: false | pending, padi "GONE-specialty", wreck
      nitrox: false | pending, padi "GONE-nitrox"
      "
    `);
  });
});

describe("issue by this shop", () => {
  const RESCUE = (kind: Kind): CardValues =>
    kind === "level" ? { level: "rescue" } : kind === "specialty" ? { specialty: "deep" } : {};

  const issued = (
    over: Partial<Parameters<typeof cardVerbs.issue>[2]> = {},
    before?: (c: Cast, kind: Kind) => Promise<unknown>,
  ) =>
    table(async (c, kind) => {
      await before?.(c, kind);
      advanceClock();
      let id: string | undefined;
      const outcome = await answer(c, async () => {
        const card = await cardVerbs.issue(c.db, kind, {
          shopId: c.shopId,
          personId: c.personId,
          tripId: c.trip.id,
          issuedByPersonId: c.staffId,
          ...over,
        });
        id = card?.id;
        return card;
      });
      return id ? `${outcome} | ${await stored(c, id)}` : outcome;
    });

  it("lands the card off the session's roster", async () => {
    expect(await issued()).toMatchInlineSnapshot(`
      "
      level: written | verified, padi no number, rescue, reviewed, reviewed by the staffer, shop-issued, issued by the staffer, from the session
      specialty: written | pending, padi no number, deep, shop-issued, issued by the staffer, from the session
      nitrox: written | pending, padi no number, shop-issued, issued by the staffer, from the session
      "
    `);
  });
  it("meets the same card already on file, verified", async () => {
    expect(
      await issued({}, (c, kind) => fileCard(c, kind, { status: "verified", ...RESCUE(kind) })),
    ).toMatchInlineSnapshot(`
      "
      level: refused
      specialty: refused
      nitrox: refused
      "
    `);
  });
  it("meets the same card already on file, pending", async () => {
    expect(await issued({}, (c, kind) => fileCard(c, kind, RESCUE(kind)))).toMatchInlineSnapshot(`
      "
      level: written | verified, padi no number, rescue, reviewed, reviewed by the staffer, shop-issued, issued by the staffer, from the session
      specialty: refused
      nitrox: refused
      "
    `);
  });
  it("meets the same card deleted", async () => {
    expect(
      await issued({}, (c, kind) =>
        fileCard(c, kind, { status: "verified", deletedAt: BEFORE, ...RESCUE(kind) }),
      ),
    ).toMatchInlineSnapshot(`
      "
      level: written | verified, padi no number, rescue, reviewed, reviewed by the staffer, shop-issued, issued by the staffer, from the session
      specialty: written | pending, padi no number, deep, shop-issued, issued by the staffer, from the session
      nitrox: written | pending, padi no number, shop-issued, issued by the staffer, from the session
      "
    `);
  });
  it("meets another rung or specialty on file", async () => {
    expect(
      await issued({}, (c, kind) => fileCard(c, kind, { status: "verified" })),
    ).toMatchInlineSnapshot(`
      "
      level: written | verified, padi no number, rescue, reviewed, reviewed by the staffer, shop-issued, issued by the staffer, from the session
      specialty: written | pending, padi no number, deep, shop-issued, issued by the staffer, from the session
      nitrox: refused
      "
    `);
  });
  it("meets an intro course", async () => {
    expect(
      await issued({}, (c) =>
        c.db.update(courses).set({ isIntroCourse: true }).where(eq(courses.id, c.course.id)),
      ),
    ).toMatchInlineSnapshot(`
      "
      level: refused
      specialty: written | pending, padi no number, deep, shop-issued, issued by the staffer, from the session
      nitrox: written | pending, padi no number, shop-issued, issued by the staffer, from the session
      "
    `);
  });
  it("refuses an issuer who is not live staff", async () => {
    expect(await issued({ issuedByPersonId: NOBODY })).toMatchInlineSnapshot(`
      "
      level: refused
      specialty: refused
      nitrox: refused
      "
    `);
  });
  it("refuses a person who holds no seat on the session", async () => {
    expect(await issued({ personId: NOBODY })).toMatchInlineSnapshot(`
      "
      level: refused
      specialty: refused
      nitrox: refused
      "
    `);
  });
  it("refuses a session that is not this shop's", async () => {
    expect(await issued({ tripId: NOBODY })).toMatchInlineSnapshot(`
      "
      level: refused
      specialty: refused
      nitrox: refused
      "
    `);
  });
});
