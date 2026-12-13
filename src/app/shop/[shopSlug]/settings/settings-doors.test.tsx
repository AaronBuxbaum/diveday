import type { ReactElement } from "react";
import { describe, expect, it, vi } from "vitest";
import type { DiveDaySession } from "@/db/accounts/auth";
import { listShopStaff } from "@/features/accounts/staff-accounts";
import { MY_ACCOUNT_DESTINATION_IDS, STAFF_DESTINATIONS } from "@/lib/platform/staff-destinations";
import { fileScopedShopContext } from "@/test/db";
import { nextHeadersStub } from "@/test/next-headers";

const ctx = fileScopedShopContext();

vi.mock("@/db/client", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/db/client")>();
  return { ...actual, getDb: vi.fn() };
});
vi.mock("@/db/accounts/auth", () => ({ auth: vi.fn<() => Promise<DiveDaySession | null>>() }));
vi.mock("next/headers", () => nextHeadersStub());

const { getDb } = await import("@/db/client");
const { auth } = (await import("@/db/accounts/auth")) as unknown as {
  auth: ReturnType<typeof vi.fn<() => Promise<DiveDaySession | null>>>;
};
const { default: SettingsPage } = await import("./page");
const GROUP_COMPONENTS = new Set<unknown>(
  Object.values(await import("./_components/groups/groups")),
);

async function expand(node: unknown): Promise<unknown> {
  if (node === null || typeof node !== "object") return node;
  if (Array.isArray(node)) return Promise.all(node.map(expand));
  if (!("type" in node) || !("props" in node)) return node;
  const element = node as ReactElement<{ children?: unknown }>;
  if (GROUP_COMPONENTS.has(element.type)) {
    return expand(await (element.type as (props: unknown) => unknown)(element.props));
  }
  if (element.props?.children === undefined) return element;
  return {
    ...element,
    props: { ...element.props, children: await expand(element.props.children) },
  };
}

function everyHref(node: unknown, found: string[] = []): string[] {
  if (node === null || typeof node !== "object") return found;
  if (Array.isArray(node)) {
    for (const child of node) everyHref(child, found);
    return found;
  }
  if ("type" in node && "props" in node) {
    const props = (node as ReactElement<Record<string, unknown>>).props ?? {};
    if (typeof props.href === "string") found.push(props.href);
    for (const value of Object.values(props)) everyHref(value, found);
  }
  return found;
}

async function hubDoors(): Promise<string[]> {
  const { db, shop } = ctx;
  const owner = (await listShopStaff(db, shop.id)).find((staff) => staff.roles.includes("owner"));
  if (!owner) throw new Error("the seed has no owner");
  vi.mocked(getDb).mockResolvedValue(db);
  auth.mockResolvedValue({
    user: {
      personId: owner.personId,
      shopId: shop.id,
      shopSlug: shop.slug,
      name: owner.fullName,
      email: "staff@demo.invalid",
      roles: owner.roles,
    },
  });
  const hub = await expand(
    await SettingsPage({
      params: Promise.resolve({ shopSlug: shop.slug }),
      searchParams: Promise.resolve({}),
    }),
  );
  const prefix = `/shop/${shop.slug}`;
  return everyHref(hub).flatMap((href) => {
    const suffix = href.startsWith(prefix) ? href.slice(prefix.length) : "";
    return /^\/[a-z-]+(?:\/[a-z-]+)?$/.test(suffix) ? [suffix] : [];
  });
}

describe("Settings is the door to everything in its section", () => {
  it("has a row for each `settings` destination, and for no other", async () => {
    const doors = new Set(await hubDoors());
    for (const destination of STAFF_DESTINATIONS) {
      if (destination.id === "settings") continue;
      expect(doors.has(destination.suffix), `${destination.id} (${destination.suffix})`).toBe(
        destination.section === "settings" &&
          (destination.id === "security" ||
            !(MY_ACCOUNT_DESTINATION_IDS as readonly string[]).includes(destination.id)),
      );
    }
    const shopSuffixes = new Set(
      STAFF_DESTINATIONS.filter((destination) => destination.section === "settings").map(
        (destination) => destination.suffix,
      ),
    );
    const strays = [...doors].filter(
      (door) => !door.startsWith("/settings/") && !shopSuffixes.has(door),
    );
    expect(strays).toEqual([]);
  });

  it("reads the doors it is asserting over, rather than an empty set", async () => {
    const doors = await hubDoors();
    expect(doors).toContain("/settings/team");
    expect(doors).not.toContain("/dive-sites");
    expect(doors.length).toBeGreaterThan(5);
  });
});
