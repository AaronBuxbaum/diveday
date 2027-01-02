import { beforeEach, describe, expect, it, vi } from "vitest";
import { requestLocale, setRequestLocale } from "@/test/fake-i18n-request";

vi.mock("@/app/actions/demo", () => ({ enterDemoAction: async () => {} }));

const { MarketingNav } = await import("./MarketingNav");

beforeEach(() => {
  setRequestLocale("es-ES");
});

describe("MarketingNav", () => {
  it("speaks the language the request asks for", async () => {
    expect((await MarketingNav()).props).toMatchObject({ locale: "es-ES" });
  });

  it("reads no request locale when its caller already negotiated one", async () => {
    expect((await MarketingNav({ locale: "en-US" })).props).toMatchObject({ locale: "en-US" });
    expect(requestLocale).not.toHaveBeenCalled();
  });
});
