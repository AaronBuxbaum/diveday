import { beforeEach, describe, expect, it, vi } from "vitest";
import { requireStaffSession } from "@/features/accounts/session";
import { noteSnag } from "@/features/crew-and-boats/boat-snags";
import { staffSession } from "@/test/staff-session";
import { noteSnagAction } from "./actions";
import "@/test/harness";
import { getDb } from "@/db/client";

vi.mock("@/features/crew-and-boats/boat-snags", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/features/crew-and-boats/boat-snags")>();
  return { ...actual, noteSnag: vi.fn(async () => ({ ok: true }) as const) };
});
vi.mock("@/features/accounts/session", async () =>
  (await import("@/test/staff-session")).sessionMockOverStaffSession(),
);

const SHOP = { id: "00000000-0000-4000-8000-000000000001", slug: "blue-mantis" };
const ctx = { shopSlug: SHOP.slug, tripId: "00000000-0000-4000-8000-0000000000aa" };
const ITEM = "00000000-0000-4000-8000-0000000000b1";

function form(fields: Record<string, string>): FormData {
  const data = new FormData();
  for (const [key, value] of Object.entries(fields)) data.set(key, value);
  return data;
}

/**
 * **A snag names the line it is about, or it is not written** (layer 4
 * review, dde-a F3 / dde-b 3): the picker preselects nothing, and a form that
 * arrives without a line (an old page, a hand-built post) is refused here
 * before any write, never filed against a line the crew did not choose.
 */
beforeEach(() => {
  vi.mocked(getDb).mockResolvedValue({} as never);
});

describe("noteSnagAction", () => {
  vi.mocked(requireStaffSession).mockResolvedValue(
    staffSession({
      shopId: SHOP.id,
      shopSlug: SHOP.slug,
      personId: "00000000-0000-4000-8000-0000000000c1",
    }),
  );

  for (const [what, fields] of [
    ["an empty line", { checklistItemId: "", note: "VHF crackles on 16" }],
    ["no line at all", { note: "VHF crackles on 16" }],
    ["a line that is not an id", { checklistItemId: "first", note: "VHF crackles on 16" }],
  ] as const) {
    it(`refuses ${what} and writes nothing`, async () => {
      vi.mocked(noteSnag).mockClear();
      await expect(noteSnagAction(ctx, null, form(fields))).resolves.toEqual({
        ok: false,
        reason: "note_invalid",
      });
      expect(noteSnag).not.toHaveBeenCalled();
    });
  }

  it("writes the note against the line the crew picked", async () => {
    vi.mocked(noteSnag).mockClear();
    await expect(
      noteSnagAction(ctx, null, form({ checklistItemId: ITEM, note: "VHF crackles on 16" })),
    ).resolves.toEqual({ ok: true });
    expect(noteSnag).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ checklistItemId: ITEM, tripId: ctx.tripId }),
    );
  });
});
