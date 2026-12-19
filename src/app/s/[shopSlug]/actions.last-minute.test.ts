// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from "vitest";
import "@/test/harness";
import { fileScopedShopContext } from "@/test/db";
import "@/test/fake-rate-limit";
import "@/test/fake-request-ip";

const ctx = fileScopedShopContext();

vi.mock("@/i18n/request", () => ({ requestLocale: vi.fn(async () => "en-US") }));

import { askAnytimeAction } from "./actions";

beforeEach(() => {});

function joinForm(fields: Record<string, string>): FormData {
  const form = new FormData();
  form.set("fullName", "Nora Quinn");
  form.set("email", "nora@example.com");
  for (const [key, value] of Object.entries(fields)) form.set(key, value);
  return form;
}

describe("askAnytimeAction dates", () => {
  it("joins with a real window", async () => {
    const state = await askAnytimeAction(
      ctx.shop.slug,
      {},
      joinForm({ availableFrom: "2026-12-01", availableUntil: "2026-12-20" }),
    );
    expect(state.error).toBeUndefined();
    expect(state.success).toBe(true);
  });

  it("asks again, rather than failing, when a date is not a date", async () => {
    // A browser without a date picker hands back whatever was typed.
    const state = await askAnytimeAction(
      ctx.shop.slug,
      {},
      joinForm({ availableFrom: "2026-12-01", availableUntil: "soon" }),
    );
    expect(state.success).toBeUndefined();
    expect(state.error).toBeTruthy();
  });
});
