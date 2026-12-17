import { beforeEach, describe, expect, it, vi } from "vitest";
import { canPerson } from "@/db/accounts/authz";
import { getDb } from "@/db/client";
import { recordTranslation } from "@/db/shop-setup/shop-text-translations";
import { requireStaffSession } from "@/features/accounts/session";
import { redirectedTo } from "@/test/harness";
import { saveTranslationAction } from "./content-assist-actions";

/**
 * A course's Spanish summary is part of the template, so saving or drafting it takes the template
 * gate (`can(…, "editCourseTemplates")`), never a bare staff session: a divemaster cannot rewrite the
 * words a diver reads by posting the save directly.
 */

vi.mock("@/features/accounts/session", () => ({ requireStaffSession: vi.fn() }));
vi.mock("@/db/accounts/authz", () => ({ canPerson: vi.fn() }));
vi.mock("@/db/shop-setup/shop-text-translations", () => ({
  recordTranslation: vi.fn(),
  translatableOriginal: vi.fn(async () => "English words"),
}));

const COURSE_ID = "11111111-1111-4111-8111-111111111111";

describe("saveTranslationAction on a course", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(getDb).mockResolvedValue({} as never);
    vi.mocked(requireStaffSession).mockResolvedValue({
      user: { shopId: "shop-1", shopSlug: "blue-mantis", personId: "person-7" },
    } as never);
    vi.mocked(canPerson).mockResolvedValue(false);
  });

  it("asks the course-template gate, and writes nothing when it refuses", async () => {
    const form = new FormData();
    form.set("text", "Resumen");
    expect(
      await redirectedTo(() =>
        saveTranslationAction({ kind: "course", id: COURSE_ID, field: "summary" }, {}, form),
      ),
    ).toBe("/shop/blue-mantis/courses?notice=not-authorized");
    expect(canPerson).toHaveBeenCalledWith({}, "shop-1", "person-7", "editCourseTemplates");
    expect(recordTranslation).not.toHaveBeenCalled();
  });
});
