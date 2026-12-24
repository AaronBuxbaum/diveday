import { describe, expect, it } from "vitest";
import { CERTIFICATION_LEVELS } from "@/lib/certifications/certification-levels";
import {
  type CourseTemplateSource,
  courseTemplateDatabaseFields,
  courseTemplateDiff,
  courseTemplateSnapshot,
  mergedCourseTemplateSnapshot,
  parseCourseTemplateSnapshot,
} from "./course-template-sync";

function template(overrides: Partial<CourseTemplateSource> = {}): CourseTemplateSource {
  return {
    title: "Open Water Diver",
    agency: "padi",
    description: "The foundational course.",
    minimumCertificationLevel: null,
    certifiesLevel: "open_water",
    content: {
      summary: "Learn to dive",
      overview: "The original overview.",
      heroImageUrl: "/template.jpg",
      heroImageAlt: "",
      galleryPhotos: [{ url: "/gallery.jpg", alt: "" }],
      durationText: "3 days",
      groupSizeText: "8 students per instructor",
      minimumAge: 10,
      prerequisiteNote: "No certification required.",
      includes: ["Gear"],
      excludes: ["Park fees"],
      scheduleDays: [{ title: "Training", items: ["Skills"] }],
      faqs: [{ question: "Is gear included?", answer: "Yes." }],
      learningMaterials: [],
      isIntroCourse: false,
    },
    ...overrides,
  };
}

describe("course template synchronization", () => {
  it("parses exactly the full certification ladder or null in both level fields", () => {
    const baseline = courseTemplateSnapshot(template());

    for (const field of ["minimumCertificationLevel", "certifiesLevel"] as const) {
      for (const level of CERTIFICATION_LEVELS) {
        expect(parseCourseTemplateSnapshot({ ...baseline, [field]: level })?.[field]).toBe(level);
      }
      expect(parseCourseTemplateSnapshot({ ...baseline, [field]: null })?.[field]).toBeNull();
      expect(
        parseCourseTemplateSnapshot({ ...baseline, [field]: "level_not_in_ladder" }),
      ).toBeNull();
    }
  });

  it("keeps a day's meeting place through the stored baseline", () => {
    const scheduleDays = [{ title: "Pool", meetingPlace: "The back gate", items: [] }];
    const baseline = { ...courseTemplateSnapshot(template()), scheduleDays };
    expect(parseCourseTemplateSnapshot(baseline)?.scheduleDays).toEqual(scheduleDays);
  });

  it("identifies shop edits separately from untouched fields", () => {
    const baseline = courseTemplateSnapshot(template());
    const current = { ...baseline, overview: "The shop’s own explanation." };
    const latest = {
      ...baseline,
      summary: "Learn to dive with confidence",
      overview: "The updated source overview.",
    };

    expect(courseTemplateDiff(current, baseline, latest)).toEqual([
      expect.objectContaining({ field: "summary", shopChanged: false }),
      expect.objectContaining({ field: "overview", shopChanged: true }),
    ]);
  });

  it("does not treat reordered schedule-day keys as a shop edit", () => {
    const baseline = courseTemplateSnapshot(template());
    const current = {
      ...baseline,
      scheduleDays: baseline.scheduleDays.map(({ title, items }) => ({ items, title })),
    };
    const latest = { ...baseline, summary: "Learn to dive with confidence" };

    expect(courseTemplateDiff(current, baseline, latest)).toEqual([
      expect.objectContaining({ field: "summary", shopChanged: false }),
    ]);
  });

  it("preserves shop-edited prose while applying untouched template changes", () => {
    const baseline = courseTemplateSnapshot(template());
    const current = {
      ...baseline,
      overview: "The shop’s own explanation.",
      includes: ["Shop gear", "Briefing"],
    };
    const latest = {
      ...baseline,
      summary: "Learn to dive with confidence",
      overview: "The updated source overview.",
      includes: ["Updated gear"],
      durationText: "3 full days",
    };

    expect(mergedCourseTemplateSnapshot(current, baseline, latest, "preserve-shop-edits")).toEqual({
      ...latest,
      overview: current.overview,
      includes: current.includes,
    });
  });

  it("only replaces template-owned fields in explicit replace mode", () => {
    const baseline = courseTemplateSnapshot(template());
    const current = { ...baseline, overview: "The shop’s own explanation." };
    const latest = { ...baseline, overview: "The updated source overview." };

    expect(
      mergedCourseTemplateSnapshot(current, baseline, latest, "replace-template-copy"),
    ).toEqual(latest);
  });

  it("carries the level a course certifies as a template fact the shop never owns (issue #2059)", () => {
    const baseline = courseTemplateSnapshot(template({ certifiesLevel: null }));
    expect(baseline.certifiesLevel).toBeNull();
    const latest = courseTemplateSnapshot(template());
    expect(latest.certifiesLevel).toBe("open_water");
    expect(courseTemplateDiff(baseline, baseline, latest)).toEqual([
      expect.objectContaining({ field: "certifiesLevel", shopChanged: false }),
    ]);
    // Even a course whose prose the shop rewrote takes the template's level.
    const current = { ...baseline, overview: "The shop’s own explanation." };
    const merged = mergedCourseTemplateSnapshot(current, baseline, latest, "preserve-shop-edits");
    expect(merged.certifiesLevel).toBe("open_water");
    expect(courseTemplateDatabaseFields(merged).certifiesLevel).toBe("open_water");
  });
});
