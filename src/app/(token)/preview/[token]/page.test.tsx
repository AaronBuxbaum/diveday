// @vitest-environment jsdom
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { diverTranslator } from "@/i18n/messages";

/**
 * **An ended preview is not a dead end** (diver-public-13): the owner who
 * comes back on day nine can walk straight into the live demo, or ask to be
 * set up, as well as reply to the email.
 */

vi.mock("next/server", () => ({ connection: vi.fn(async () => undefined) }));
vi.mock("next/headers", () => ({ cookies: vi.fn(async () => ({ get: () => undefined })) }));
vi.mock("@/db/client", () => ({ getDb: vi.fn(async () => ({})) }));
vi.mock("@/features/demo/demo-preview", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/features/demo/demo-preview")>()),
  findPreview: vi.fn(async () => null),
}));
vi.mock("@/i18n/request", () => ({ requestLocale: vi.fn(async () => "en-US" as const) }));
vi.mock("@/app/actions/demo", () => ({
  enterPreviewAction: vi.fn(),
  enterDemoAction: vi.fn(),
}));

const { default: PreviewPage } = await import("./page");
const t = diverTranslator("en-US");

afterEach(cleanup);

describe("an ended preview", () => {
  it("opens the live demo, tagged as an ended preview, and offers to get set up", async () => {
    render(
      await PreviewPage({
        params: Promise.resolve({ token: "00000000-0000-4000-8000-000000000000" }),
      }),
    );
    expect(screen.getByRole("heading", { name: t("demoPreview.endedTitle") })).toBeInTheDocument();
    const demo = screen.getByRole("button", { name: t("marketing.common.tryDemo") });
    const source = demo.closest("form")?.querySelector('input[name="source"]');
    expect(source).toHaveAttribute("value", "preview-ended");
    expect(screen.getByRole("link", { name: t("marketing.common.getSetUp") })).toHaveAttribute(
      "href",
      "/get-set-up?from=preview-ended",
    );
  });
});
