import { revalidatePath } from "next/cache";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { LOCALE_COOKIE } from "@/i18n/locale-cookie";
import { requestWith } from "@/test/harness";
import { setLocaleAction } from "./set-locale";

beforeEach(() => vi.mocked(revalidatePath).mockClear());

describe("setLocaleAction", () => {
  it("remembers a language DiveDay speaks in a cookie no script reads", async () => {
    const jar = requestWith({});
    await setLocaleAction("es-ES");
    expect(jar.get(LOCALE_COOKIE)?.value).toBe("es-ES");
    expect(jar.options[LOCALE_COOKIE]).toMatchObject({ httpOnly: true, sameSite: "lax" });
    expect(revalidatePath).toHaveBeenCalledWith("/", "layout");
  });

  it.each(["xx-XX", "", 7])("stores nothing for %s", async (locale) => {
    const jar = requestWith({});
    // @ts-expect-error a posted value is not always a string, so one row here is a number
    await setLocaleAction(locale);
    expect(jar.get(LOCALE_COOKIE)).toBeUndefined();
    expect(revalidatePath).not.toHaveBeenCalled();
  });
});
