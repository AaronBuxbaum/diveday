import { describe, expect, it } from "vitest";
import { redactCapabilityUrl } from "@/lib/platform/capability-urls";
import { nowMs } from "@/lib/time/clock";
import {
  COURSE_PREVIEW_PARAM,
  COURSE_PREVIEW_TTL_MS,
  coursePreviewIsValid,
  signCoursePreview,
} from "./course-preview-gate";

const SHOP = "blue-mantis";
const COURSE = "open-water";

describe("the course preview capability", () => {
  it("verifies a token this deployment minted for this course", () => {
    expect(coursePreviewIsValid(signCoursePreview(SHOP, COURSE), SHOP, COURSE)).toBe(true);
  });

  /** A token for one draft must not answer for the next, or one pasted Preview link opens the catalogue. */
  it("refuses a token minted for another course, or another shop", () => {
    const token = signCoursePreview(SHOP, COURSE);
    expect(coursePreviewIsValid(token, SHOP, "rescue-diver")).toBe(false);
    expect(coursePreviewIsValid(token, "reef-runners", COURSE)).toBe(false);
  });

  it("refuses one whose window has closed, and accepts one a second inside it", () => {
    const now = nowMs();
    expect(
      coursePreviewIsValid(
        signCoursePreview(SHOP, COURSE, now - COURSE_PREVIEW_TTL_MS - 1),
        SHOP,
        COURSE,
        now,
      ),
    ).toBe(false);
    expect(
      coursePreviewIsValid(
        signCoursePreview(SHOP, COURSE, now - COURSE_PREVIEW_TTL_MS + 1000),
        SHOP,
        COURSE,
        now,
      ),
    ).toBe(true);
  });

  it("refuses a token whose expiry has been edited", () => {
    const token = signCoursePreview(SHOP, COURSE);
    const [, signature] = token.split(".");
    expect(coursePreviewIsValid(`${nowMs() + 86_400_000}.${signature}`, SHOP, COURSE)).toBe(false);
  });

  it("refuses every shape that is not a token", () => {
    const now = nowMs();
    for (const value of [
      undefined,
      null,
      "",
      ".",
      "no-separator",
      `${now + 60_000}.`,
      `.${"a".repeat(43)}`,
      // What `?preview=a&preview=b` delivers to a server component.
      [signCoursePreview(SHOP, COURSE)],
      // `Number()` accepts all three, so the expiry is matched against a digits-only shape.
      `1e400.${"a".repeat(43)}`,
      ` ${now + 60_000}.${"a".repeat(43)}`,
      `+${now + 60_000}.${"a".repeat(43)}`,
      `0x${(now + 60_000).toString(16)}.${"a".repeat(43)}`,
    ]) {
      expect(coursePreviewIsValid(value as never, SHOP, COURSE, now), String(value)).toBe(false);
    }
  });

  /**
   * `timingSafeEqual` throws on unequal byte lengths, and a throw lands in `refusedPublicRoute`'s
   * `catch`, which fails open.
   */
  it("refuses a signature that is 43 characters and not 43 bytes, rather than raising", () => {
    const now = nowMs();
    for (const signature of [
      `${"a".repeat(42)}\u00e9`,
      `${"a".repeat(42)}\u20ac`,
      `\u00e9${"a".repeat(42)}`,
      // Two halves of one astral character: 43 code units, six bytes over.
      `${"a".repeat(41)}\u{1f419}`,
    ]) {
      expect(signature.length, signature).toBe(43);
      expect(Buffer.from(signature).length, signature).toBeGreaterThan(43);
      expect(() =>
        coursePreviewIsValid(`${now + 60_000}.${signature}`, SHOP, COURSE, now),
      ).not.toThrow();
      expect(coursePreviewIsValid(`${now + 60_000}.${signature}`, SHOP, COURSE, now)).toBe(false);
    }
  });

  /** The token itself says this shop holds this draft. */
  it("is redacted out of any URL that reaches telemetry", () => {
    const url = `/s/${SHOP}/courses/${COURSE}?${COURSE_PREVIEW_PARAM}=${signCoursePreview(SHOP, COURSE)}`;
    const redacted = redactCapabilityUrl(url);
    expect(redacted).not.toContain(signCoursePreview(SHOP, COURSE).split(".")[1]);
    expect(redacted).toContain(`${COURSE_PREVIEW_PARAM}=`);
  });

  /** Not a session: the page's own `isLiveShopStaff` decides who sees the course. */
  it("says nothing about who is reading", () => {
    expect(signCoursePreview(SHOP, COURSE)).not.toContain("@");
    expect(signCoursePreview(SHOP, COURSE).split(".")).toHaveLength(2);
  });
});
