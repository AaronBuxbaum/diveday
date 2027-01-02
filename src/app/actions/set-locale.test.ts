import { refresh, revalidatePath } from "next/cache";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { LOCALE_COOKIE } from "@/i18n/locale-cookie";
import { requestWith } from "@/test/harness";
import { postForged } from "@/test/post-forged";
import { setLocaleAction } from "./set-locale";

beforeEach(() => vi.clearAllMocks());

describe("setLocaleAction", () => {
  it("remembers a language DiveDay speaks where the language script can read it", async () => {
    const jar = requestWith({});
    await setLocaleAction("es-ES");
    expect(jar.get(LOCALE_COOKIE)?.value).toBe("es-ES");
    expect(jar.options[LOCALE_COOKIE]).toMatchObject({ httpOnly: false, sameSite: "lax" });
    expect(refresh).toHaveBeenCalledOnce();
    expect(revalidatePath, "no other visitor's page is thrown away").not.toHaveBeenCalled();
  });

  it.each(["xx-XX", "", 7])("stores nothing for %s", async (locale) => {
    const jar = requestWith({});
    await postForged(setLocaleAction, locale);
    expect(jar.get(LOCALE_COOKIE)).toBeUndefined();
    expect(refresh).not.toHaveBeenCalled();
  });
});
