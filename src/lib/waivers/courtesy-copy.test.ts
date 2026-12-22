import { describe, expect, it } from "vitest";
import { shopReleaseBody } from "@/db/seed/waiver-versions";
import { medicalCourtesyCopy, releaseParagraphs } from "./courtesy-copy";
import { findQuestionnaireVersion, RSTC_QUESTIONNAIRE } from "./medical";
import { DEFAULT_WAIVER_BODY } from "./waivers";

const spanish = { locale: "es-ES", shopName: "Blue $& Mantis" } as const;

describe("releaseParagraphs", () => {
  it.each([
    ["DiveDay's sample release", DEFAULT_WAIVER_BODY],
    ["the demo shop's release", shopReleaseBody(spanish.shopName)],
  ])("gives every paragraph of %s a Spanish twin beside its English", (_name, body) => {
    const paragraphs = releaseParagraphs(body, spanish);
    expect(paragraphs.map(({ english }) => english).join("\n\n")).toBe(body);
    expect(paragraphs.filter(({ courtesy }) => !courtesy)).toEqual([]);
    expect(paragraphs.some(({ courtesy }) => courtesy?.includes("{shop}"))).toBe(false);
  });

  it("gives no twin to a paragraph the shop changed by one word", () => {
    const body = DEFAULT_WAIVER_BODY.replace("gross negligence", "negligence");
    const missing = releaseParagraphs(body, spanish).filter(({ courtesy }) => !courtesy);
    expect(missing).toHaveLength(1);
    expect(missing[0]?.english).toContain("caused by their negligence");
  });

  it("gives no twin when the release names a shop by an older name", () => {
    const missing = releaseParagraphs(shopReleaseBody("Old Name"), spanish).filter(
      ({ courtesy }) => !courtesy,
    );
    expect(missing).toHaveLength(2);
  });

  it("gives an English reader the English alone", () => {
    const paragraphs = releaseParagraphs(DEFAULT_WAIVER_BODY, { ...spanish, locale: "en-US" });
    expect(paragraphs.every(({ courtesy }) => courtesy === null)).toBe(true);
  });
});

describe("medicalCourtesyCopy", () => {
  it("covers exactly the current form's questions and boxes", () => {
    const copy = medicalCourtesyCopy(RSTC_QUESTIONNAIRE, "es-ES");
    const expected = [
      ...RSTC_QUESTIONNAIRE.questions.map(({ id }) => id),
      ...(RSTC_QUESTIONNAIRE.boxes ?? []).map(({ section }) => section),
    ];
    expect(Object.keys(copy ?? {}).sort()).toEqual(expected.sort());
  });

  it("is withheld from an English reader and from any other version of the form", () => {
    const v2 = findQuestionnaireVersion("rstc", 2);
    if (!v2) throw new Error("version 2 is gone");
    expect(medicalCourtesyCopy(RSTC_QUESTIONNAIRE, "en-US")).toBeNull();
    expect(medicalCourtesyCopy(v2, "es-ES")).toBeNull();
  });
});
