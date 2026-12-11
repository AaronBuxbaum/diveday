import { describe, expect, it } from "vitest";
import { type NoticeArg, noticeUrl } from "./staff-notices";

const land = <Code extends string>(notice: NoticeArg<Code>) =>
  noticeUrl("/shop/x/settings", notice);

describe("NoticeArg", () => {
  it("carries noticeUrl's kebab rule through a helper that forwards to it", () => {
    const refused = (failed: boolean) => [
      // @ts-expect-error a literal notice code is lower-case kebab
      land("not_configured"),
      // @ts-expect-error a literal notice code is lower-case kebab
      land(failed ? "connect_failed" : "connected"),
    ];
    expect(refused).toBeTypeOf("function");
    expect(land("connected")).toBe("/shop/x/settings?notice=connected");
  });

  it("passes a runtime reason through for noticeUrl to normalise", () => {
    const reason: string = "not_configured";
    expect(land(reason)).toBe("/shop/x/settings?notice=not-configured");
  });
});
