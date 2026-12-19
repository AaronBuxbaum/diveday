import { describe, expect, it } from "vitest";
import { requestFirstHandLocale, requestLocale, requestTranslator } from "@/i18n/request";
import {
  requestLocale as fakeRequestLocale,
  setRequestFirstHandLocale,
  setRequestLocale,
} from "@/test/fake-i18n-request";

describe("the fake request locale", () => {
  it("is what the i18n module exports, and answers en-US with no first-hand evidence", async () => {
    expect(requestLocale).toBe(fakeRequestLocale);
    expect(await requestLocale()).toBe("en-US");
    expect(await requestFirstHandLocale()).toBeNull();
    expect((await requestTranslator()).locale).toBe("en-US");
  });

  it("lets a test pick Spanish, for the translator too", async () => {
    setRequestLocale("es-ES");
    setRequestFirstHandLocale("es-ES");
    expect(await requestLocale()).toBe("es-ES");
    expect(await requestFirstHandLocale()).toBe("es-ES");
    const { locale, t } = await requestTranslator();
    expect(locale).toBe("es-ES");
    expect(t("waiver.signButton")).not.toBe(
      (await import("@/i18n/messages")).diverTranslator("en-US")("waiver.signButton"),
    );
  });

  it("starts the next test back on the defaults", async () => {
    expect(await requestLocale()).toBe("en-US");
    expect(await requestFirstHandLocale()).toBeNull();
  });
});
