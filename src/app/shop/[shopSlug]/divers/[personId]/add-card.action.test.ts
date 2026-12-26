import { and, eq } from "drizzle-orm";
import { expect, it } from "vitest";
import "@/test/fake-analytics";
import { cards } from "@/db/schema";
import { fileScopedShopContext } from "@/test/db";
import { signInAsPerson } from "@/test/harness";
import { insertPerson } from "@/test/rows";
import { redirectedTo, SEEDED_OWNER_EMAIL, seededStaffPersonId } from "@/test/staff-session";
import { addCardAction } from "./card-actions";

const ctx = fileScopedShopContext();

it("refuses a bad number under the add form's own notice, then files the card picked", async () => {
  const { db, shop } = ctx;
  await signInAsPerson(await seededStaffPersonId(db, shop.id, SEEDED_OWNER_EMAIL));
  const { id: personId } = await insertPerson(db, shop.id, {
    fullName: "Rescue Rae",
    email: "rae@example.com",
  });
  const send = (identifier: string) => {
    const form = new FormData();
    form.set("agency", "ssi");
    form.set("certification", "level:rescue");
    form.set("identifier", identifier);
    return redirectedTo(() => addCardAction(personId, form));
  };
  const onFile = () =>
    db
      .select({ agency: cards.agency, level: cards.level, identifier: cards.identifier })
      .from(cards)
      .where(and(eq(cards.shopId, shop.id), eq(cards.personId, personId)));

  expect(await send("x")).toContain("notice=card-not-added");
  expect(await onFile()).toEqual([]);

  expect(await send("SSI-440912")).toContain("notice=captured");
  expect(await onFile()).toEqual([{ agency: "ssi", level: "rescue", identifier: "SSI-440912" }]);

  expect(await send("SSI-440912")).toContain("notice=card-not-added");
});
