// @vitest-environment jsdom
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { Badge } from "./badge";
import { ShopNotice } from "./outcome";
import { type NoticeTone, noticeRole, type ToneName, toneMark } from "./tone";

afterEach(cleanup);

const TONES: ToneName[] = ["primary", "neutral", "success", "warning", "danger"];
const NOTICES: NoticeTone[] = ["neutral", "success", "warning", "danger"];

describe("tone", () => {
  it("interrupts only for a refusal", () => {
    expect(NOTICES.filter((tone) => noticeRole(tone) === "alert")).toEqual(["danger"]);
    expect(NOTICES.filter((tone) => noticeRole(tone) === "status")).toHaveLength(3);
  });

  it("marks the states that mean something, each with its own shape", () => {
    expect(TONES.filter((tone) => toneMark(tone))).toEqual(["success", "warning", "danger"]);
    const shapes = (["success", "warning", "danger"] as const).map((tone) => {
      render(<Badge tone={tone}>Cert</Badge>);
      const shape = screen.getByText("Cert").querySelector("svg")?.innerHTML;
      cleanup();
      return shape;
    });
    expect(new Set(shapes).size).toBe(3);
    expect(shapes).not.toContain(undefined);
  });

  it("draws every tone as a badge of its own", () => {
    const looks = TONES.map((tone) => {
      render(<Badge tone={tone}>{tone}</Badge>);
      return screen.getByText(tone).className;
    });
    expect(new Set(looks).size).toBe(TONES.length);
  });

  it("draws every notice tone as a banner of its own", () => {
    const looks = NOTICES.map((tone) => {
      render(
        <ShopNotice tone={tone} persistent>
          {tone}
        </ShopNotice>,
      );
      return screen.getByText(tone).closest('[role="status"]')?.className;
    });
    expect(new Set(looks).size).toBe(NOTICES.length);
    expect(looks).not.toContain(undefined);
  });
});
