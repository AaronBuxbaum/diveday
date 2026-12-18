import {
  notFound,
  permanentRedirect,
  redirect,
  usePathname,
  useRouter,
  useSearchParams,
} from "next/navigation";
import { describe, expect, it } from "vitest";
import { navigateTo, router } from "@/test/client-navigation";
import { NotFound, Redirected, redirectedTo } from "@/test/harness";

describe("the client navigation hooks beside the harness", () => {
  it("keep the harness's redirect, permanent redirect and not-found", async () => {
    expect(() => redirect("/shop/x")).toThrow(Redirected);
    expect(() => permanentRedirect("/shop/y")).toThrow(new Redirected("/shop/y"));
    expect(permanentRedirect).toHaveBeenCalledTimes(1);
    expect(() => notFound()).toThrow(NotFound);
    expect(
      await redirectedTo(async () => {
        redirect("/shop/blue-mantis?notice=saved");
      }),
    ).toBe("/shop/blue-mantis?notice=saved");
    expect(redirect).toHaveBeenCalledTimes(2);
  });

  it("still read the place a test navigated to and record the router", () => {
    expect(redirect).not.toHaveBeenCalled();
    navigateTo("/s/blue-mantis/courses", { level: "open-water" });
    expect(usePathname()).toBe("/s/blue-mantis/courses");
    expect(useSearchParams().get("level")).toBe("open-water");
    useRouter().replace("/s/blue-mantis");
    expect(router.replace).toHaveBeenCalledWith("/s/blue-mantis");
  });
});
