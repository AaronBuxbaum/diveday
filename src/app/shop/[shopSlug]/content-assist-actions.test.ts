import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * A course's Spanish summary is part of the template, so saving or drafting it
 * takes the template gate (`canEditCourseTemplates`), never a bare staff
 * session: a divemaster cannot rewrite the words a diver reads by posting the
 * save directly.
 */

vi.mock("@/features/accounts/session", () => ({ requireStaffSession: vi.fn() }));
vi.mock("@/db/client", () => ({ getDb: vi.fn(async () => ({})) }));
vi.mock("@/features/platform/navigation", () => ({
  revalidateAndRedirect: vi.fn((_path: string, to: string) => {
    throw new Error(`REDIRECT:${to}`);
  }),
}));
vi.mock("@/db/accounts/authz", () => ({
  canPersonConfigureTrips: vi.fn(),
  canPersonEditCourseTemplates: vi.fn(),
}));
vi.mock("@/db/shop-setup/shop-text-translations", () => ({
  recordTranslation: vi.fn(),
  translatableOriginal: vi.fn(async () => "English words"),
}));

const { requireStaffSession } = await import("@/features/accounts/session");
const { canPersonEditCourseTemplates } = await import("@/db/accounts/authz");
const { recordTranslation } = await import("@/db/shop-setup/shop-text-translations");
const { saveTranslationAction } = await import("./content-assist-actions");

const COURSE_ID = "11111111-1111-4111-8111-111111111111";

describe("saveTranslationAction on a course", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(requireStaffSession).mockResolvedValue({
      user: { shopId: "shop-1", shopSlug: "blue-mantis", personId: "person-7" },
    } as never);
    vi.mocked(canPersonEditCourseTemplates).mockResolvedValue(false);
  });

  it("asks the course-template gate, and writes nothing when it refuses", async () => {
    const form = new FormData();
    form.set("text", "Resumen");
    await expect(
      saveTranslationAction({ kind: "course", id: COURSE_ID, field: "summary" }, {}, form),
    ).rejects.toThrow("REDIRECT:/shop/blue-mantis/courses?notice=not-authorized");
    expect(canPersonEditCourseTemplates).toHaveBeenCalledWith({}, "shop-1", "person-7");
    expect(recordTranslation).not.toHaveBeenCalled();
  });
});
