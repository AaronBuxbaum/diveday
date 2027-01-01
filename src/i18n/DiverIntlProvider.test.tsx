// @vitest-environment jsdom
import { cleanup, render, screen } from "@testing-library/react";
import { useTranslations } from "next-intl";
import { afterEach, describe, expect, it, vi } from "vitest";
import { DiverIntlProvider } from "./DiverIntlProvider";
import type { ClientDiverMessageNamespace } from "./messages";

afterEach(() => {
  cleanup();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

const FromTheRoot = () => <p>{useTranslations()("course.certificationLevels.open_water")}</p>;
const FromItsSection = () => <p>{useTranslations("course.certificationLevels")("open_water")}</p>;

function show(Reader: () => React.ReactNode, namespaces: ClientDiverMessageNamespace[]) {
  render(
    <DiverIntlProvider locale="en-US" timeZone="America/New_York" namespaces={namespaces}>
      <Reader />
    </DiverIntlProvider>,
  );
}

describe("DiverIntlProvider", () => {
  it("hands a client component the words it lists", () => {
    show(FromTheRoot, ["course.certificationLevels"]);
    expect(screen.getByText("Open Water")).toBeInTheDocument();
  });

  it.each([
    ["a full key", FromTheRoot],
    ["a scoped hook", FromItsSection],
  ])("throws outside production for %s it does not carry", (_, Reader) => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    expect(() => show(Reader, ["common"])).toThrow(/MISSING_MESSAGE/);
  });

  it("keeps the page standing in production, showing the key", () => {
    vi.stubEnv("NODE_ENV", "production");
    const logged = vi.spyOn(console, "error").mockImplementation(() => {});
    show(FromTheRoot, ["common"]);
    expect(screen.getByText("course.certificationLevels.open_water")).toBeInTheDocument();
    expect(logged).toHaveBeenCalled();
  });

  it("reads no live clock while Next may still be prerendering the page", () => {
    vi.stubEnv("DIVEDAY_CLOCK", "");
    const clock = vi.spyOn(Date, "now");
    DiverIntlProvider({
      locale: "en-US",
      timeZone: "America/New_York",
      namespaces: ["common"],
      children: null,
    });
    expect(clock).not.toHaveBeenCalled();
  });
});
