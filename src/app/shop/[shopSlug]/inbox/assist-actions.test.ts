import { eq } from "drizzle-orm";
import { describe, expect, it, vi } from "vitest";
import { personRoles } from "@/db/schema";
import { readFormDraft } from "@/features/platform/form-drafts";
import { fileScopedShopContext } from "@/test/db";
import { SEEDED_OWNER_EMAIL, seededStaffPersonId } from "@/test/staff-session";

const ctx = fileScopedShopContext();

vi.mock("@/features/ai/inbox-assists", () => ({ draftReplyToMessage: vi.fn() }));

import { draftReplyToMessage } from "@/features/ai/inbox-assists";
import { afterTheSessionGate, signInAsPerson } from "@/test/harness";
import { draftInboxResponseAction } from "./assist-actions";

const MESSAGE_ID = "8f000000-1111-4222-8333-444444444444";

async function signedIn() {
  const { db, shop } = ctx;
  const owner = await seededStaffPersonId(db, shop.id, SEEDED_OWNER_EMAIL);
  await signInAsPerson(owner);
  return { db, shop, owner };
}

describe("Draft response", () => {
  it("passes the session shop and selected message without saving a request", async () => {
    const { db, shop, owner } = await signedIn();
    vi.mocked(draftReplyToMessage).mockResolvedValue("Please park behind the shop.");
    expect(await draftInboxResponseAction(MESSAGE_ID)).toBe("Please park behind the shop.");
    expect(draftReplyToMessage).toHaveBeenCalledWith(db, {
      shopId: shop.id,
      messageId: MESSAGE_ID,
    });
    expect(await readFormDraft(db, shop.id, owner, "took_a_call")).toBeNull();
  });
  it("refuses a revoked staff role before reading a message", async () => {
    const { db, owner } = await signedIn();
    await afterTheSessionGate(() => db.delete(personRoles).where(eq(personRoles.personId, owner)));
    vi.mocked(draftReplyToMessage).mockClear();
    expect(await draftInboxResponseAction(MESSAGE_ID)).toBeNull();
    expect(draftReplyToMessage).not.toHaveBeenCalled();
  });
  it("refuses malformed message identifiers before reading a message", async () => {
    await signedIn();
    vi.mocked(draftReplyToMessage).mockClear();
    expect(await draftInboxResponseAction("not-an-id")).toBeNull();
    expect(draftReplyToMessage).not.toHaveBeenCalled();
  });
});
