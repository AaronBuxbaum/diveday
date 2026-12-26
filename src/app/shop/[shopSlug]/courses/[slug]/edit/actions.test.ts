import { revalidatePath } from "next/cache";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { canPerson } from "@/db/accounts/authz";
import { getDb } from "@/db/client";
import { queueAndAttemptMediaDeletion } from "@/db/platform/media-deletions";
import { readTranslations, recordTranslation } from "@/db/shop-setup/shop-text-translations";
import { cancelUnusedCourseCodes, recordCourseCodes } from "@/db/training/course-codes";
import {
  courseFormListRefusal,
  setCourseFormRequirements,
} from "@/db/training/course-forms-requirements";
import {
  editCourse,
  editCourseContent,
  getCourseBySlug,
  pullCourseTemplateUpdates,
  setCourseVisibility,
} from "@/features/training/courses/store";
import { storeCourseImage } from "@/lib/platform/storage";
import { signInAtFakeGate } from "@/test/fake-session";
import { NotFound, Redirected, redirectedTo } from "@/test/harness";
import { EMPTY_DB, TRANSACTING_DB } from "@/test/sentinel-db";
import { aCourse } from "@/test/trip";

vi.mock("@/features/training/courses/store", () => ({
  getCourseBySlug: vi.fn(),
  pullCourseTemplateUpdates: vi.fn(),
  setCourseVisibility: vi.fn(),
  editCourse: vi.fn(),
  editCourseContent: vi.fn(),
}));
vi.mock("@/db/accounts/authz", () => ({
  canPerson: vi.fn(async (...asked) => asked[3] === "editCourseTemplates"),
}));
vi.mock("@/db/shop-setup/shops", () => ({ getShopById: vi.fn(async () => ({ currency: "USD" })) }));
vi.mock("@/db/platform/media-deletions", () => ({ queueAndAttemptMediaDeletion: vi.fn() }));
vi.mock("@/lib/platform/storage", () => ({ storeCourseImage: vi.fn() }));
vi.mock("@/db/shop-setup/shop-text-translations", () => ({
  readTranslations: vi.fn(async () => new Map()),
  recordTranslation: vi.fn(async () => "saved"),
}));
vi.mock("@/db/training/course-codes", () => ({
  recordCourseCodes: vi.fn(async () => ({ ok: true })),
  cancelUnusedCourseCodes: vi.fn(async () => ({ removed: 0 })),
}));
vi.mock("@/db/training/course-forms-requirements", () => ({
  courseFormListRefusal: vi.fn(async () => null),
  listCourseFormRequirements: vi.fn(async () => []),
  listCourseFormAgeBounds: vi.fn(async () => new Map()),
  setCourseFormRequirements: vi.fn(),
}));

const { pullCourseTemplateUpdatesAction, saveCourseContentAction, setCourseVisibilityAction } =
  await import("./actions");

const SHOP_ID = "3f4b1a2c-1111-4222-8333-444444444444";
const COURSE_ID = "11111111-1111-4111-8111-111111111111";

async function pulledTo(mode: "preserve-shop-edits" | "replace-template-copy") {
  try {
    await pullCourseTemplateUpdatesAction({ slug: "open-water-diver", mode }, new FormData());
  } catch (error) {
    if (error instanceof Redirected) return error.to;
    throw error;
  }
  throw new Error("action returned without redirecting");
}

beforeEach(() => {
  vi.mocked(getDb).mockResolvedValue(EMPTY_DB);
  signInAtFakeGate("captain", { personId: "staff", shop: { id: SHOP_ID, slug: "blue-mantis" } });
  vi.mocked(getCourseBySlug).mockResolvedValue(
    aCourse({ id: COURSE_ID, slug: "open-water-diver" }),
  );
  vi.mocked(editCourseContent).mockResolvedValue({ ok: true, course: aCourse() });
});

/** A course page as the editor posts it: every content field, valid and blank. */
function coursePage(fields: [string, string][] = []): FormData {
  const formData = new FormData();
  for (const [key, value] of [
    ["summary", "A first breath underwater."],
    ["overview", ""],
    ["durationText", ""],
    ["groupSizeText", ""],
    ["prerequisiteNote", ""],
    ["includes", ""],
    ["excludes", ""],
    ["scheduleDaysJson", "[]"],
    ["faqsJson", "[]"],
    ["price", ""],
    ["eLearningPrice", ""],
    ["privatePrice", ""],
    ...fields,
  ]) {
    formData.append(key, value);
  }
  return formData;
}

/** Where the editor's one Save sent the browser. */
async function savedTo(formData: FormData) {
  vi.mocked(getDb).mockResolvedValue(TRANSACTING_DB);
  try {
    await saveCourseContentAction("open-water-diver", formData);
  } catch (error) {
    if (error instanceof Redirected) return error.to;
    throw error;
  }
  throw new Error("action returned without redirecting");
}

afterEach(() => vi.clearAllMocks());

describe("pullCourseTemplateUpdatesAction", () => {
  it("uses the safe merge mode and revalidates both staff and public pages", async () => {
    vi.mocked(pullCourseTemplateUpdates).mockResolvedValue({
      status: "updated",
      course: aCourse(),
      mode: "preserve-shop-edits",
      diff: [],
    });

    expect(await pulledTo("preserve-shop-edits")).toBe(
      "/shop/blue-mantis/courses/open-water-diver/edit?notice=template-updated",
    );
    expect(pullCourseTemplateUpdates).toHaveBeenCalledWith(
      {},
      SHOP_ID,
      COURSE_ID,
      "preserve-shop-edits",
      "staff",
    );
    expect(revalidatePath).toHaveBeenCalledWith("/s/blue-mantis/courses/open-water-diver");
  });

  it("refuses a staffer who cannot edit course templates, and pulls nothing", async () => {
    vi.mocked(canPerson).mockImplementationOnce(
      async (...asked) => asked[3] !== "editCourseTemplates",
    );

    expect(await pulledTo("replace-template-copy")).toBe(
      "/shop/blue-mantis/courses/open-water-diver/edit?error=not-authorized",
    );
    expect(pullCourseTemplateUpdates).not.toHaveBeenCalled();
  });

  it("does not claim success when the source revision is unavailable", async () => {
    vi.mocked(pullCourseTemplateUpdates).mockResolvedValue({ status: "unavailable" });

    expect(await pulledTo("replace-template-copy")).toBe(
      "/shop/blue-mantis/courses/open-water-diver/edit?notice=template-update-unavailable",
    );
    expect(revalidatePath).not.toHaveBeenCalled();
  });
});

/**
 * **The forms a course asks for are saved by the editor's one Save**. The section's own form and
 * Save are gone; the page posts `formsSection` with the list it drew, and a refused list refuses
 * the whole save before anything is written.
 */
describe("saveCourseContentAction, with the forms a course asks for", () => {
  const FORM_A = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
  const FORM_B = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
  const FORM_C = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";

  async function posted(fields: [string, string][]) {
    return savedTo(coursePage([["formsSection", "1"], ...fields]));
  }

  it("saves the ticked forms in the order their boxes give, blanks last", async () => {
    vi.mocked(setCourseFormRequirements).mockResolvedValue({ ok: true });

    const to = await posted([
      ["formId", FORM_A],
      ["formId", FORM_B],
      ["formId", FORM_C],
      [`order-${FORM_A}`, ""],
      [`order-${FORM_B}`, "2"],
      [`order-${FORM_C}`, "1"],
    ]);

    expect(to).toBe("/shop/blue-mantis/courses/open-water-diver/edit?notice=saved");
    expect(setCourseFormRequirements).toHaveBeenCalledWith(
      {},
      {
        shopId: SHOP_ID,
        courseId: COURSE_ID,
        formIds: [FORM_C, FORM_B, FORM_A],
        maxAgeYears: new Map(),
        mayNarrow: true,
      },
    );
  });

  it("saves the age under a ticked form, and refuses one that is not a whole number (issue 2265)", async () => {
    vi.mocked(setCourseFormRequirements).mockResolvedValue({ ok: true });

    await posted([
      ["formId", FORM_A],
      ["formId", FORM_B],
      [`maxAge-${FORM_A}`, " 11 "],
      [`maxAge-${FORM_B}`, ""],
      // An age under a form that is not ticked asks nothing of anyone.
      [`maxAge-${FORM_C}`, "9"],
    ]);
    expect(setCourseFormRequirements).toHaveBeenCalledWith(
      {},
      {
        shopId: SHOP_ID,
        courseId: COURSE_ID,
        formIds: [FORM_A, FORM_B],
        maxAgeYears: new Map([[FORM_A, 11]]),
        mayNarrow: true,
      },
    );
    vi.mocked(setCourseFormRequirements).mockClear();

    for (const age of ["eleven", "10.5", "-3"]) {
      expect(
        await posted([
          ["formId", FORM_A],
          [`maxAge-${FORM_A}`, age],
        ]),
      ).toBe("/shop/blue-mantis/courses/open-water-diver/edit?notice=forms-invalid-age#forms");
    }
    expect(setCourseFormRequirements).not.toHaveBeenCalled();

    vi.mocked(setCourseFormRequirements).mockResolvedValue({ ok: false, reason: "invalid_age" });
    expect(
      await posted([
        ["formId", FORM_A],
        [`maxAge-${FORM_A}`, "0"],
      ]),
    ).toBe("/shop/blue-mantis/courses/open-water-diver/edit?notice=forms-invalid-age#forms");
  });

  /**
   * **A forms list the database would refuse refuses the whole save first**: the page's words and
   * its prices are written before the forms, so a refusal found only in the forms write would land
   * after them.
   */
  it("refuses a list naming a bound on a medical form before writing the page or its prices", async () => {
    const { editCourse } = await import("@/features/training/courses/store");
    vi.mocked(editCourse).mockClear();
    vi.mocked(editCourseContent).mockClear();
    vi.mocked(setCourseFormRequirements).mockClear();
    vi.mocked(courseFormListRefusal).mockResolvedValueOnce("medical_bound");
    expect(
      await posted([
        ["formId", FORM_A],
        [`maxAge-${FORM_A}`, "12"],
      ]),
    ).toBe("/shop/blue-mantis/courses/open-water-diver/edit?notice=forms-medical-age#forms");
    expect(editCourseContent).not.toHaveBeenCalled();
    expect(editCourse).not.toHaveBeenCalled();
    expect(setCourseFormRequirements).not.toHaveBeenCalled();
  });

  it("saves an empty list when nothing is ticked: the course asks for no forms", async () => {
    vi.mocked(setCourseFormRequirements).mockResolvedValue({ ok: true });

    await posted([]);

    expect(setCourseFormRequirements).toHaveBeenCalledWith(
      {},
      {
        shopId: SHOP_ID,
        courseId: COURSE_ID,
        formIds: [],
        maxAgeYears: new Map(),
        mayNarrow: true,
      },
    );
  });

  it("refuses a staffer who cannot edit course templates, and writes nothing", async () => {
    vi.mocked(canPerson).mockImplementationOnce(
      async (...asked) => asked[3] !== "editCourseTemplates",
    );

    expect(await posted([["formId", FORM_A]])).toBe(
      "/shop/blue-mantis/courses/open-water-diver/edit?error=not-authorized",
    );
    expect(setCourseFormRequirements).not.toHaveBeenCalled();
    // The whole save is refused, the course page with it.
    expect(editCourseContent).not.toHaveBeenCalled();
  });

  it("leaves the forms alone when the page drew no forms list", async () => {
    expect(await savedTo(coursePage())).toBe(
      "/shop/blue-mantis/courses/open-water-diver/edit?notice=saved",
    );
    expect(editCourseContent).toHaveBeenCalled();
    expect(setCourseFormRequirements).not.toHaveBeenCalled();
  });

  it("refuses an id that is not a uuid before it reaches the database", async () => {
    expect(await posted([["formId", "not-a-form"]])).toBe(
      "/shop/blue-mantis/courses/open-water-diver/edit?notice=forms-invalid#forms",
    );
    expect(setCourseFormRequirements).not.toHaveBeenCalled();
  });

  it("says so when an age is put on a medical statement (G3)", async () => {
    vi.mocked(setCourseFormRequirements).mockResolvedValue({ ok: false, reason: "medical_bound" });
    expect(
      await posted([
        ["formId", FORM_A],
        [`maxAge-${FORM_A}`, "11"],
      ]),
    ).toBe("/shop/blue-mantis/courses/open-water-diver/edit?notice=forms-medical-age#forms");
  });

  it("says so when the list names a form that is not this shop's", async () => {
    vi.mocked(setCourseFormRequirements).mockResolvedValue({ ok: false, reason: "unknown_form" });

    expect(await posted([["formId", FORM_A]])).toBe(
      "/shop/blue-mantis/courses/open-water-diver/edit?notice=forms-invalid#forms",
    );
  });
});

/**
 * **The summary's Spanish rides the same Save**: a refused box refuses the save before anything is
 * written, and an accepted one is written after the English it translates.
 */
/** **What the course fee includes**: a set of rental kinds, behind one box. */
describe("saveCourseContentAction, with the gear the fee includes", () => {
  const includedSaved = () => vi.mocked(editCourse).mock.calls[0]?.[3]?.includedRentalKinds;
  it("saves only known personal kit while gear is included, and clears it when unticked", async () => {
    await savedTo(
      coursePage([
        ["gearIncluded", "true"],
        ["includedPersonalGear", "boots"],
        ["includedPersonalGear", "snorkel"],
        ["includedPersonalGear", "nitrox"],
      ]),
    );
    expect(vi.mocked(editCourse).mock.calls[0]?.[3]?.includedPersonalGear).toEqual([
      "snorkel",
      "boots",
    ]);
    vi.mocked(editCourse).mockClear();
    await savedTo(coursePage([["includedPersonalGear", "boots"]]));
    expect(vi.mocked(editCourse).mock.calls[0]?.[3]?.includedPersonalGear).toEqual([]);
  });

  it("saves the ticked kinds while gear included is ticked", async () => {
    await savedTo(
      coursePage([
        ["gearIncluded", "true"],
        ["includedRentalKind", "wetsuit"],
        ["includedRentalKind", "bcd"],
        ["includedRentalKind", "nitrox"],
      ]),
    );
    expect(includedSaved()).toEqual(["bcd", "wetsuit"]);
  });

  it("saves none when gear included is unticked, whatever its hidden boxes still hold", async () => {
    await savedTo(coursePage([["includedRentalKind", "bcd"]]));
    expect(includedSaved()).toEqual([]);
  });
});

/** **The eLearning codes pasted with a save** (ADR 20261120-course-elearning-codes). */
describe("saveCourseContentAction, with eLearning codes pasted", () => {
  it("adds the pasted codes to the course's stock once the page saves", async () => {
    await savedTo(coursePage([["newElearningCodes", "AAA1\nBBB2"]]));
    expect(vi.mocked(recordCourseCodes).mock.calls[0]?.[1]).toMatchObject({
      courseId: COURSE_ID,
      text: "AAA1\nBBB2",
    });
  });

  it("removes the unused codes first when asked, then adds the paste", async () => {
    await savedTo(
      coursePage([
        ["removeUnusedElearningCodes", "true"],
        ["newElearningCodes", "CCC3"],
      ]),
    );
    expect(cancelUnusedCourseCodes).toHaveBeenCalledOnce();
    expect(recordCourseCodes).toHaveBeenCalledOnce();
  });

  it("adds nothing when the box is empty or the page did not draw it", async () => {
    await savedTo(coursePage([["newElearningCodes", "  \n "]]));
    await savedTo(coursePage());
    expect(recordCourseCodes).not.toHaveBeenCalled();
  });

  it("refuses a paste with a code no agency issues, and writes nothing", async () => {
    const target = await savedTo(coursePage([["newElearningCodes", "x".repeat(65)]]));
    expect(target).toContain("error=codes-too-long");
    expect(target).toContain("field=newElearningCodes");
    expect(editCourseContent).not.toHaveBeenCalled();
    expect(recordCourseCodes).not.toHaveBeenCalled();
  });
});

describe("saveCourseContentAction, with photos a refused save uploaded", () => {
  const UPLOADED = "https://blob.example/course-hero-new.jpg";
  const withHero = (fields: [string, string][] = []) => {
    const formData = coursePage(fields);
    formData.append("heroImageFile", new File(["x"], "hero.jpg", { type: "image/jpeg" }));
    return formData;
  };
  const deleted = () =>
    vi.mocked(queueAndAttemptMediaDeletion).mock.calls.map(([, input]) => input.url);

  beforeEach(() => {
    vi.mocked(getDb).mockResolvedValue(TRANSACTING_DB);
    vi.mocked(storeCourseImage).mockResolvedValue({ status: "stored", url: UPLOADED });
  });

  it("deletes the upload when the save conflicts with a newer edit", async () => {
    vi.mocked(editCourseContent).mockResolvedValue({ ok: false, reason: "conflict" });
    const result = await saveCourseContentAction("open-water-diver", withHero());
    expect(result).toEqual({ ok: false, reason: "conflict" });
    expect(deleted()).toEqual([UPLOADED]);
    expect(queueAndAttemptMediaDeletion).toHaveBeenCalledWith(
      TRANSACTING_DB,
      expect.objectContaining({ shopId: SHOP_ID, kind: "course_photo" }),
    );
  });

  it("deletes the upload when the course vanished under the save", async () => {
    vi.mocked(editCourseContent).mockResolvedValue({ ok: false, reason: "missing" });
    await expect(saveCourseContentAction("open-water-diver", withHero())).rejects.toBeInstanceOf(
      NotFound,
    );
    expect(deleted()).toEqual([UPLOADED]);
  });

  it("deletes the upload when a later check refuses the save", async () => {
    const to = await savedTo(withHero([["summary", "Dive to {depth 18"]]));
    expect(to).toContain("error=depth-placeholder");
    expect(editCourseContent).not.toHaveBeenCalled();
    expect(deleted()).toEqual([UPLOADED]);
  });

  it("keeps the upload when the save lands", async () => {
    await savedTo(withHero());
    expect(deleted()).toEqual([]);
  });
});

describe("saveCourseContentAction, with the summary's Spanish", () => {
  it("writes typed Spanish once the course page is saved", async () => {
    expect(
      await savedTo(coursePage([["spanish.summary", "Tu primera respiración bajo el agua."]])),
    ).toBe("/shop/blue-mantis/courses/open-water-diver/edit?notice=saved");
    expect(editCourseContent).toHaveBeenCalled();
    expect(recordTranslation).toHaveBeenCalledWith(
      {},
      SHOP_ID,
      { kind: "course", id: COURSE_ID, field: "summary" },
      expect.objectContaining({ text: "Tu primera respiración bajo el agua." }),
    );
  });

  it("refuses Spanish written from other English, and writes nothing", async () => {
    expect(
      await savedTo(
        coursePage([
          ["spanish.summary", "Hola"],
          ["spanishFrom.summary", "a-digest-of-other-english"],
        ]),
      ),
    ).toBe("/shop/blue-mantis/courses/open-water-diver/edit?error=spanish-stale");
    expect(editCourseContent).not.toHaveBeenCalled();
    expect(recordTranslation).not.toHaveBeenCalled();
  });

  it("leaves Spanish nobody touched alone, whatever the English did", async () => {
    vi.mocked(readTranslations).mockResolvedValueOnce(
      new Map([[`${COURSE_ID}:summary`, { text: "Hola", sourceDigest: "old" }]]),
    );
    expect(
      await savedTo(
        coursePage([
          ["spanish.summary", "Hola"],
          ["spanishFrom.summary", "old"],
        ]),
      ),
    ).toBe("/shop/blue-mantis/courses/open-water-diver/edit?notice=saved");
    expect(recordTranslation).not.toHaveBeenCalled();
  });
});

/**
 * **"Is this course for sale" is trip-definition work** (H-20260724-staff-role-reach, ADR
 * 20260724-role-authorization).
 */
describe("setCourseVisibilityAction", () => {
  const ACTIVE_COURSE = aCourse({ id: COURSE_ID, slug: "open-water-diver", isActive: true });

  beforeEach(() => {
    vi.mocked(getCourseBySlug).mockResolvedValue(ACTIVE_COURSE);
    vi.mocked(canPerson).mockImplementation(async (...asked) => asked[3] === "editCourseTemplates");
  });

  it("flips the course in the session's shop and revalidates the editor and the roster", async () => {
    await setCourseVisibilityAction({ slug: "open-water-diver", courseId: COURSE_ID });

    expect(getCourseBySlug).toHaveBeenCalledWith({}, SHOP_ID, "open-water-diver");
    expect(setCourseVisibility).toHaveBeenCalledWith({}, SHOP_ID, COURSE_ID, false);
    expect(revalidatePath).toHaveBeenCalledWith("/shop/blue-mantis/courses/open-water-diver/edit");
    expect(revalidatePath).toHaveBeenCalledWith("/shop/blue-mantis/courses");
  });

  /** A tab opened while the reader still had the role, posted after it was taken away. */
  it("refuses the post from a role that may not define trips", async () => {
    vi.mocked(canPerson).mockImplementation(async (...asked) => asked[3] !== "editCourseTemplates");
    expect(
      await redirectedTo(() =>
        setCourseVisibilityAction({ slug: "open-water-diver", courseId: COURSE_ID }),
      ),
    ).toBe("/shop/blue-mantis/courses/open-water-diver/edit?error=not-authorized");
    expect(setCourseVisibility).not.toHaveBeenCalled();
  });

  /**
   * **The live row decides the flip.** Binding the render's `isActive` meant a tab left open while
   * a colleague hid the course posted "hide it" again and put it back on the diver-facing catalog.
   */
  it("flips the standing the row has now, not the one the page was rendered with", async () => {
    // Somebody else hid it between the render and the tap.
    vi.mocked(getCourseBySlug).mockResolvedValue({ ...ACTIVE_COURSE, isActive: false });
    await setCourseVisibilityAction({ slug: "open-water-diver", courseId: COURSE_ID });

    expect(setCourseVisibility).toHaveBeenCalledWith({}, SHOP_ID, COURSE_ID, true);
  });

  /**
   * A slug that no longer names the course the page was rendered for, or a bound id edited on the
   * way through the client: either way the pair no longer agrees, and nothing is toggled.
   */
  it("refuses when the slug and the bound id no longer name the same course", async () => {
    vi.mocked(getCourseBySlug).mockResolvedValue({ ...ACTIVE_COURSE, id: "other-course" });
    await expect(
      setCourseVisibilityAction({ slug: "open-water-diver", courseId: COURSE_ID }),
    ).rejects.toBeInstanceOf(NotFound);
    expect(setCourseVisibility).not.toHaveBeenCalled();
  });

  it("refuses a slug this shop has no course under", async () => {
    vi.mocked(getCourseBySlug).mockResolvedValue(null);
    await expect(
      setCourseVisibilityAction({ slug: "someone-elses", courseId: COURSE_ID }),
    ).rejects.toBeInstanceOf(NotFound);
    expect(setCourseVisibility).not.toHaveBeenCalled();
  });
});

it("saves authored course-day meeting places through the normal content action", async () => {
  const form = coursePage();
  form.set(
    "scheduleDaysJson",
    JSON.stringify([
      { title: "Pool day", meetingPlace: "  Training pool entrance  ", items: ["Skills"] },
    ]),
  );
  expect(await savedTo(form)).toContain("notice=saved");
  expect(vi.mocked(editCourseContent).mock.calls[0]?.[3]?.scheduleDays).toEqual([
    { title: "Pool day", meetingPlace: "Training pool entrance", items: ["Skills"] },
  ]);
});
