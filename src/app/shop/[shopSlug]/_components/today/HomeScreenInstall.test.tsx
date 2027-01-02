// @vitest-environment jsdom

import { act, cleanup, fireEvent, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  HOME_SCREEN_INSTALL_DISMISSED_KEY,
  homeScreenInstallPreference,
} from "@/components/home-screen-install";
import { buttonClass } from "@/components/ui/button";
import { staffTranslator } from "@/i18n/staff-messages";
import { mustExist } from "@/lib/platform/must-exist";
import { rendersFlush } from "@/test/button-flush";
import { renderStaff } from "@/test/staff-intl";
import { HomeScreenInstall } from "./HomeScreenInstall";

const t = staffTranslator("en-US");
const copy = {
  body: t("shopHome.install.body"),
  install: t("shopHome.install.action"),
  dismiss: t("shopHome.install.dismiss"),
  stepsLabel: t("shopHome.install.stepsLabel"),
  openSafari: t("shopHome.install.openSafari"),
  share: t("shopHome.install.share"),
  scroll: t("shopHome.install.scroll"),
  add: t("shopHome.install.add"),
  chromeMenu: t("shopHome.install.chromeMenu"),
  chromeAdd: t("shopHome.install.chromeAdd"),
  promptFailed: t("shopHome.install.promptFailed"),
};
const ANDROID = "Mozilla/5.0 (Linux; Android 15) Chrome/140.0.0.0 Mobile Safari/537.36";
const IPHONE =
  "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) Version/18.0 Mobile/15E148 Safari/604.1";
let media: MediaQueryList[];
let readDismissed: ReturnType<typeof vi.spyOn>;

function device(userAgent: string, maxTouchPoints = 5) {
  Object.defineProperty(navigator, "userAgent", { configurable: true, value: userAgent });
  Object.defineProperty(navigator, "maxTouchPoints", { configurable: true, value: maxTouchPoints });
}
async function offer(outcome: "accepted" | "dismissed" = "accepted", error = false) {
  const event = new Event("beforeinstallprompt", { cancelable: true });
  const prompt = vi.fn(async () => {
    if (error) throw new Error("unavailable");
  });
  Object.assign(event, { prompt, userChoice: Promise.resolve({ outcome }) });
  await act(() => window.dispatchEvent(event));
  return { event, prompt };
}

beforeEach(() => {
  device(ANDROID);
  Object.defineProperty(navigator, "standalone", { configurable: true, value: false });
  media = [];
  vi.stubGlobal(
    "matchMedia",
    vi.fn((query: string) => {
      const target = new EventTarget();
      const item: MediaQueryList = Object.assign(target, {
        matches: false,
        media: query,
        onchange: null,
        addListener: vi.fn(),
        removeListener: vi.fn(),
      });
      media.push(item);
      return item;
    }),
  );
  readDismissed = vi.spyOn(homeScreenInstallPreference, "dismissed").mockReturnValue(false);
  vi.spyOn(homeScreenInstallPreference, "dismiss").mockImplementation(() => {
    readDismissed.mockReturnValue(true);
  });
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("HomeScreenInstall", () => {
  it("opens Chrome steps on tap until a real event arrives, never an invented native prompt", async () => {
    renderStaff(<HomeScreenInstall />);
    expect(screen.queryByText(copy.chromeAdd)).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: copy.install }));
    expect(screen.getByText(copy.chromeAdd)).toBeVisible();
    const { event, prompt } = await offer();
    expect(screen.queryByText(copy.chromeAdd)).not.toBeInTheDocument();
    expect(event.defaultPrevented).toBe(true);
    expect(screen.getByRole("button", { name: copy.install })).toHaveAttribute(
      "class",
      buttonClass({ variant: "secondary", size: "sm" }),
    );
    expect(rendersFlush(screen.getByRole("button", { name: copy.dismiss }), "ghost", "sm")).toBe(
      true,
    );
    expect(prompt).not.toHaveBeenCalled();
  });

  it.each(["accepted", "dismissed"] as const)(
    "calls the single-use native prompt only on a tap and retires it when %s",
    async (outcome) => {
      renderStaff(<HomeScreenInstall />);
      const { prompt } = await offer(outcome);
      const button = screen.getByRole("button", { name: copy.install });
      await act(async () => {
        fireEvent.click(button);
        fireEvent.click(button);
      });
      expect(prompt).toHaveBeenCalledTimes(1);
      expect(homeScreenInstallPreference.dismiss).toHaveBeenCalledTimes(1);
      expect(screen.queryByText(copy.body, { exact: false })).not.toBeInTheDocument();
      await offer();
      expect(screen.queryByRole("button", { name: copy.install })).not.toBeInTheDocument();
    },
  );

  it("falls back to menu instructions after a failed native prompt without retrying a used event", async () => {
    renderStaff(<HomeScreenInstall />);
    const { prompt } = await offer("accepted", true);
    await act(async () => fireEvent.click(screen.getByRole("button", { name: copy.install })));
    expect(prompt).toHaveBeenCalledTimes(1);
    expect(screen.getByRole("status")).toHaveTextContent(copy.promptFailed);
    expect(screen.getByText(copy.chromeAdd)).toBeVisible();
    expect(prompt).toHaveBeenCalledTimes(1);
  });

  it.each([
    [IPHONE, false],
    [IPHONE.replace("Version/18.0", "CriOS/140.0"), true],
  ])("opens accurate iOS steps on tap, never a native sheet (%s)", async (ua, needsSafari) => {
    device(ua);
    renderStaff(<HomeScreenInstall />);
    expect(screen.queryByText(copy.scroll)).not.toBeInTheDocument();
    const { prompt } = await offer();
    fireEvent.click(screen.getByRole("button", { name: copy.install }));
    expect(screen.getByText(copy.scroll)).toBeVisible();
    expect(screen.queryByText(copy.openSafari) !== null).toBe(needsSafari);
    expect(prompt).not.toHaveBeenCalled();
  });

  it("supports the desktop user agent of a touch iPad", () => {
    device("Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15) Version/18.0 Safari/605.1.15");
    renderStaff(<HomeScreenInstall />);
    fireEvent.click(screen.getByRole("button", { name: copy.install }));
    expect(screen.getByText(copy.share)).toBeVisible();
  });

  it("renders nothing for other Android browsers without a real install event", async () => {
    device(ANDROID.replace("Chrome/", "SamsungBrowser/28 Chrome/"));
    renderStaff(<HomeScreenInstall />);
    expect(screen.queryByText(copy.body, { exact: false })).not.toBeInTheDocument();
    await offer();
    expect(screen.getByRole("button", { name: copy.install })).toBeVisible();
  });

  it.each([
    "Mozilla/5.0 (Windows NT 10.0) Chrome/140.0 Safari/537.36",
    "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15) Version/18.0 Safari/605.1.15",
  ])("renders nothing on desktop, even if a prompt event fires (%s)", async (ua) => {
    device(ua, 0);
    renderStaff(<HomeScreenInstall />);
    await offer();
    expect(screen.queryByText(copy.body, { exact: false })).not.toBeInTheDocument();
  });

  it.each(["standalone", "fullscreen", "minimal-ui"])(
    "renders nothing in %s display mode",
    async (mode) => {
      vi.stubGlobal("matchMedia", (query: string) =>
        Object.assign(new EventTarget(), { matches: query.includes(mode), media: query }),
      );
      renderStaff(<HomeScreenInstall />);
      await offer();
      expect(screen.queryByText(copy.body, { exact: false })).not.toBeInTheDocument();
    },
  );

  it("renders nothing for the iOS standalone signal", () => {
    device(IPHONE);
    Object.defineProperty(navigator, "standalone", { configurable: true, value: true });
    renderStaff(<HomeScreenInstall />);
    expect(screen.queryByText(copy.body, { exact: false })).not.toBeInTheDocument();
  });

  it("renders nothing in an embed", async () => {
    const frame = document.body.appendChild(document.createElement("iframe"));
    const framed = mustExist(frame.contentWindow?.window, "the framed window");
    vi.spyOn(window, "self", "get").mockReturnValue(framed);
    renderStaff(<HomeScreenInstall />);
    await offer();
    expect(screen.queryByText(copy.body, { exact: false })).not.toBeInTheDocument();
    frame.remove();
  });

  it("keeps dismissal through remounts and ignores later install events", async () => {
    const first = renderStaff(<HomeScreenInstall />);
    fireEvent.click(screen.getByRole("button", { name: copy.dismiss }));
    first.unmount();
    renderStaff(<HomeScreenInstall />);
    await offer();
    expect(screen.queryByText(copy.body, { exact: false })).not.toBeInTheDocument();
  });

  it("suppresses on a refused preference read", () => {
    readDismissed.mockReturnValue(true);
    renderStaff(<HomeScreenInstall />);
    expect(screen.queryByText(copy.body, { exact: false })).not.toBeInTheDocument();
  });

  it("responds to installation and another tab's dismissal", async () => {
    const first = renderStaff(<HomeScreenInstall />);
    await act(() => window.dispatchEvent(new Event("appinstalled")));
    expect(screen.queryByText(copy.body, { exact: false })).not.toBeInTheDocument();
    first.unmount();
    readDismissed.mockReturnValue(false);
    renderStaff(<HomeScreenInstall />);
    expect(screen.getByText(copy.body, { exact: false })).toBeVisible();
    readDismissed.mockReturnValue(true);
    await act(() =>
      window.dispatchEvent(
        new StorageEvent("storage", { key: HOME_SCREEN_INSTALL_DISMISSED_KEY, newValue: "yes" }),
      ),
    );
    expect(screen.queryByText(copy.body, { exact: false })).not.toBeInTheDocument();
  });

  it("hides if the display mode changes to installed", async () => {
    renderStaff(<HomeScreenInstall />);
    Object.defineProperty(media[0], "matches", { value: true });
    await act(() => media[0].dispatchEvent(new Event("change")));
    expect(screen.queryByText(copy.body, { exact: false })).not.toBeInTheDocument();
  });
});
