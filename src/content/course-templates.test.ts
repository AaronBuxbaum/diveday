import { describe, expect, it } from "vitest";
import { keysOf } from "@/lib/platform/typed-record";
import { COURSE_FORM_TITLE_MAX } from "@/lib/training/course-forms";
import {
  COURSE_CONTENT_LIMITS,
  type CourseDepthFormat,
  courseDepthPlaceholderIssues,
  resolveCourseContentDepths,
} from "@/lib/training/courses";
import { COURSE_TEMPLATES } from "./course-templates";

describe("standard course forms", () => {
  it("names a title the form editor can hold, and where the agency names it", () => {
    for (const template of COURSE_TEMPLATES) {
      for (const form of template.standardForms ?? []) {
        expect(form.title.length).toBeLessThanOrEqual(COURSE_FORM_TITLE_MAX);
        expect(form.source.agency).toBe(template.agency);
        expect(form.source.url).toMatch(/^https:\/\/[a-z-]+\.padi\.com\//);
        expect(form.source.productNumber).toMatch(/^\d+$/);
      }
    }
  });

  it("asks Open Water for the release, the safe-practices statement and the youth acknowledgment, and continuing education for its one document", () => {
    const products = (slug: string) =>
      (COURSE_TEMPLATES.find((template) => template.slug === slug)?.standardForms ?? []).map(
        (form) => form.source.productNumber,
      );
    expect(products("open-water-diver")).toEqual(["10072", "10060", "10615"]);
    // The youth acknowledgment is for 10- and 11-year-olds only.
    const youth = COURSE_TEMPLATES.find(
      (template) => template.slug === "open-water-diver",
    )?.standardForms?.find((form) => form.source.productNumber === "10615");
    expect(youth?.maxAgeYears).toBe(11);
    expect(products("advanced-open-water-diver")).toEqual(["10038"]);
    expect(products("rescue-diver")).toEqual(["10038"]);
    // No list where the manual names none DiveDay could read,
    // and none for a course with no dive in it: the two of those agree.
    expect(products("discover-scuba-diving")).toEqual([]);
    expect(products("scuba-refresher")).toEqual([]);
    expect(products("divemaster")).toEqual([]);
    expect(products("emergency-oxygen-provider")).toEqual([]);
    expect(products("equipment-specialist")).toEqual([]);
  });
});

describe("PADI Open Water water skills", () => {
  // https://www.padi.com/help/scuba-certification-faq: only the swim is untimed.
  const openWater = COURSE_TEMPLATES.find((template) => template.slug === "open-water-diver");

  it.each([
    ["overview", openWater?.content.overview],
    ["Day 1", openWater?.content.scheduleDays[0].items.find((item) => /swim/i.test(item))],
    ["swimming FAQ", openWater?.content.faqs.find((faq) => /swimmer/.test(faq.question))?.answer],
  ])("distinguishes the swim time limit from the float duration in %s", (_field, copy) => {
    expect(copy).toMatch(/swim[^.!]*no time limit/i);
    expect(copy).toMatch(/10-minute float/);
    expect(copy).not.toMatch(/neither.*timed|swim and float assessment \(not timed\)/i);
  });

  it("offers the corrected copy to shops following an older template", () => {
    expect(openWater?.version).toBeGreaterThan(4);
  });
});

describe("PADI Open Water pricing copy", () => {
  it("keeps separately billed eLearning out of course-fee inclusions", () => {
    const openWater = COURSE_TEMPLATES.find((template) => template.slug === "open-water-diver");
    expect(openWater).toBeDefined();
    expect(openWater?.content.includes).toContain("PADI certification fees");
    expect(openWater?.content.includes.join(" ")).not.toMatch(/PADI learning materials?/i);

    const elearningFaq = openWater?.content.faqs.find((faq) => faq.question.includes("theory"));
    expect(elearningFaq?.answer).toContain("PADI eLearning is a separate fee");
    expect(elearningFaq?.answer).toContain("billed as its own line");
  });
});

/** Every string in a template that a diver ever reads. */
function proseOf(template: (typeof COURSE_TEMPLATES)[number]): string[] {
  const { content } = template;
  return [
    template.description,
    content.summary,
    content.overview,
    content.durationText,
    content.groupSizeText,
    content.prerequisiteNote,
    ...content.includes,
    ...content.excludes,
    ...content.scheduleDays.flatMap((day) => [day.title, ...day.items]),
    ...content.faqs.flatMap((faq) => [faq.question, faq.answer]),
  ].filter((text): text is string => typeof text === "string");
}

describe("COURSE_TEMPLATES depth markers", () => {
  it("carries no broken marker, in any template", () => {
    // These strings are copied verbatim into a shop's own row at seed/import
    // and are the starting point every shop edits, so a typo here is a typo
    // published under thirty shops' names.
    for (const template of COURSE_TEMPLATES) {
      for (const text of proseOf(template)) {
        expect(courseDepthPlaceholderIssues(text), `${template.slug}: ${text}`).toEqual([]);
      }
    }
  });

  it("states no depth as a fixed unit, so every shop reads its own", () => {
    // The regression this replaced: a Florida shop reading feet everywhere
    // else in the app was told "No deeper than 12 meters" by its own course
    // page. The swim test is the one exception — "200-meter/yard" is PADI's
    // own wording for two distances treated as equivalent, so there is no
    // pair to look up and nothing to convert.
    for (const template of COURSE_TEMPLATES) {
      for (const text of proseOf(template)) {
        const depthWords = text.replace(/200-meter(\/yard)?|300-meter/g, "").match(/meters?|feet/g);
        expect(depthWords, `${template.slug}: ${text}`).toBeNull();
      }
    }
  });

  it("reads as ordinary prose once resolved, in either unit", () => {
    const meters: CourseDepthFormat = { unit: "meters", withUnit: (v) => `${v} meters` };
    const feet: CourseDepthFormat = { unit: "feet", withUnit: (v) => `${v} feet` };
    const discover = COURSE_TEMPLATES.find((t) => t.slug === "discover-scuba-diving");
    if (!discover) throw new Error("discover-scuba-diving template is missing");

    const inMeters = resolveCourseContentDepths(discover.content, meters);
    const inFeet = resolveCourseContentDepths(discover.content, feet);
    expect(inMeters.faqs.map((faq) => faq.answer).join(" ")).toContain("No deeper than 12 meters");
    expect(inFeet.faqs.map((faq) => faq.answer).join(" ")).toContain("No deeper than 40 feet");
    // Nothing anywhere still carries a raw marker after the pass.
    for (const template of COURSE_TEMPLATES) {
      const resolved = JSON.stringify(resolveCourseContentDepths(template.content, feet));
      expect(resolved, template.slug).not.toContain("{depth");
    }
  });
  it("fits through the editor a shop edits it in", () => {
    // A published template is seed content: a shop copies it and then edits it
    // in the course-page form. So every template has to fit that form's own
    // limits, or a shop opening the course and changing one word is refused —
    // with the cursor thrown into a box it never touched. Seven templates were
    // over the prerequisite-note ceiling before this test existed (Wreck
    // Diver's note is 510 characters against a limit of 400), which made the
    // whole course uneditable.
    type Content = (typeof COURSE_TEMPLATES)[number]["content"];
    const textOf = {
      summary: (c: Content) => c.summary ?? "",
      overview: (c: Content) => c.overview ?? "",
      durationText: (c: Content) => c.durationText ?? "",
      groupSizeText: (c: Content) => c.groupSizeText ?? "",
      prerequisiteNote: (c: Content) => c.prerequisiteNote ?? "",
      includes: (c: Content) => (c.includes ?? []).join("\n"),
      excludes: (c: Content) => (c.excludes ?? []).join("\n"),
    } satisfies Partial<Record<keyof typeof COURSE_CONTENT_LIMITS, (c: Content) => string>>;
    for (const template of COURSE_TEMPLATES) {
      for (const field of keysOf(textOf)) {
        const read = textOf[field];
        const limit = COURSE_CONTENT_LIMITS[field];
        expect(
          read(template.content).trim().length,
          `${template.slug}.${field}`,
        ).toBeLessThanOrEqual(limit);
      }
    }
  });
});

describe("SDI templates", () => {
  it("matches SDI's Rescue, Deep and Wreck prerequisite floors", () => {
    const rescue = COURSE_TEMPLATES.find((entry) => entry.slug === "sdi-rescue-diver");
    expect(rescue?.minimumCertificationLevel).toBe("open_water");
    expect(rescue?.content.prerequisiteNote).toContain(
      "SDI Advanced Adventure Diver, SDI Junior Advanced Adventure Diver, or equivalent; or an Open Water certification and a logbook showing 15 open-water dives",
    );
    expect(rescue?.content.prerequisiteNote).toContain(
      "current adult and child CPR and first aid and, where local law permits, oxygen provider certification",
    );
    const deep = COURSE_TEMPLATES.find((entry) => entry.slug === "sdi-deep-diver");
    expect(deep?.minimumCertificationLevel).toBe("open_water");
    expect(deep?.content.prerequisiteNote).toContain(
      "SDI Open Water Scuba Diver, SDI Junior Open Water Scuba Diver, or equivalent",
    );
    const wreck = COURSE_TEMPLATES.find((entry) => entry.slug === "sdi-wreck-diver");
    expect(wreck?.minimumCertificationLevel).toBe("open_water");
    expect(wreck?.content.prerequisiteNote).toContain("SDI Open Water Scuba Diver or equivalent");
    // Neither asks for an Advanced card: saying so sent an Open Water diver to the phone.
    for (const template of [deep, wreck]) {
      expect(template?.content.prerequisiteNote, template?.slug).not.toMatch(
        /Advanced Adventure|between Open Water and Advanced/,
      );
    }
  });

  it("name a minimum age, and say the parental consent under 18 that SDI asks for", () => {
    // The course age gate passes a null, so an SDI page with no age sold Deep
    // Diver to anyone. Every SDI template puts a diver in the
    // water, and SDI publishes an age for each. The entry courses word their
    // junior rules their own way, and SDI's refresher standard names no consent.
    const ownWording = new Set([
      "sdi-scuba-discovery",
      "sdi-open-water-scuba-diver",
      "sdi-inactive-diver-scuba-refresher",
    ]);
    for (const template of COURSE_TEMPLATES.filter((entry) => entry.agency === "sdi")) {
      const age = template.content.minimumAge;
      expect(age, template.slug).toEqual(expect.any(Number));
      const note = template.content.prerequisiteNote ?? "";
      if (age !== null && age < 18 && !ownWording.has(template.slug)) {
        expect(note, template.slug).toContain(
          "divers under 18 need a parent's or guardian's consent",
        );
      }
    }
  });

  it("keep Rescue Diver at 18 and say SDI allows 10 with parental consent (issue #3011)", () => {
    // A shop line, not SDI's floor: rescue skills tow and lift an adult-sized diver. The note says
    // so, so a parent who knows SDI's number is not misled. A shop that wants juniors edits its copy.
    const template = COURSE_TEMPLATES.find((entry) => entry.slug === "sdi-rescue-diver");
    expect(template?.content.minimumAge).toBe(18);
    expect(template?.content.prerequisiteNote).toContain(
      "We teach Rescue Diver from 18. SDI allows divers from 10 with a parent's or guardian's consent, but this course is built for adult-sized rescues.",
    );
  });

  it("take SDI's own ages for the continuing-education courses", () => {
    const ages = Object.fromEntries(
      COURSE_TEMPLATES.filter((entry) => entry.agency === "sdi").map((entry) => [
        entry.slug,
        entry.content.minimumAge,
      ]),
    );
    expect(ages).toMatchObject({
      "sdi-advanced-adventure-diver": 10,
      "sdi-computer-nitrox-diver": 10,
      "sdi-deep-diver": 10,
      "sdi-underwater-navigation": 10,
      "sdi-night-limited-visibility-diver": 10,
      "sdi-wreck-diver": 15,
    });
    // DiveDay's junior bands (src/lib/certifications/depth-ceiling.ts) are stricter than SDI's
    // 21 m for 10–14: 12 m at 10–11, 18 m at 12–14 unless the card is advanced.
    // The note and the depth FAQ both have to say so; a parent reads the FAQ.
    for (const slug of ["sdi-advanced-adventure-diver", "sdi-deep-diver"]) {
      const content = COURSE_TEMPLATES.find((entry) => entry.slug === slug)?.content;
      const depthFaq = content?.faqs.find((faq) => faq.question.startsWith("How deep"))?.answer;
      for (const text of [content?.prerequisiteNote, depthFaq]) {
        expect(text, slug).toContain("{depth12} at 10–11, and {depth18} at 12–14");
      }
    }
  });
});
