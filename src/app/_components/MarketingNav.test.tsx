import { beforeEach, describe, expect, it, vi } from "vitest";
import { auth } from "@/db/accounts/auth";
import { requestLocale, setRequestLocale } from "@/test/fake-i18n-request";
import "@/test/fake-sign-in";

vi.mock("@/app/actions/demo", () => ({ enterDemoAction: async () => {} }));

const { MarketingNav } = await import("./MarketingNav");

type Session = Awaited<ReturnType<typeof auth>>;

function pendingSession() {
  let resolve: (value: Session) => void = () => {};
  vi.mocked(auth).mockReturnValue(
    new Promise((settle) => {
      resolve = settle;
    }),
  );
  return (value: Session) => resolve(value);
}

beforeEach(() => {
  setRequestLocale("es-ES");
});

describe("MarketingNav", () => {
  it("reads the locale before the session answers, not after it", async () => {
    const answerSession = pendingSession();
    const nav = MarketingNav();
    // The session's database read is still out: a cookies() read queued
    // behind it is the one Next refused once the response had closed.
    expect(requestLocale).toHaveBeenCalledTimes(1);
    answerSession({
      user: {
        personId: "person-1",
        shopId: "shop-1",
        shopSlug: "blue-mantis",
        roles: ["owner"],
        name: "Test Owner",
        email: "owner@example.com",
      },
    });
    const element = await nav;
    expect(element.props).toMatchObject({ shopSlug: "blue-mantis", locale: "es-ES" });
  });

  it("reads no request locale when its caller already negotiated one", async () => {
    const answerSession = pendingSession();
    const nav = MarketingNav({ locale: "en-US" });
    answerSession(null);
    const element = await nav;
    expect(requestLocale).not.toHaveBeenCalled();
    expect(element.props).toMatchObject({ shopSlug: null, locale: "en-US" });
  });
});
