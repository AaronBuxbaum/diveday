import { beforeEach, expect, vi } from "vitest";

type SearchInit = ConstructorParameters<typeof URLSearchParams>[0];

const at = vi.hoisted(() => ({
  pathname: "/",
  search: new URLSearchParams(),
  router: {
    back: vi.fn(),
    forward: vi.fn(),
    refresh: vi.fn(),
    push: vi.fn(),
    replace: vi.fn(),
    prefetch: vi.fn(),
    bfcacheId: "_b_0_",
  },
}));

vi.mock("next/navigation", async (importOriginal) => {
  const actual = await importOriginal<typeof import("next/navigation")>();
  const { testFileImportsHarness } = await import("./harness-opt-in");
  const server = testFileImportsHarness(expect.getState().testPath)
    ? (await import("./harness-state")).serverNavigation()
    : {};
  let shown = at.search;
  let readonly = new actual.ReadonlyURLSearchParams(shown);
  return {
    ...actual,
    ...server,
    usePathname: () => at.pathname,
    useSearchParams: () => {
      if (shown !== at.search) {
        shown = at.search;
        readonly = new actual.ReadonlyURLSearchParams(shown);
      }
      return readonly;
    },
    useRouter: () => at.router,
  };
});

export const router = at.router;

export function navigateTo(pathname: string, search?: SearchInit): void {
  at.pathname = pathname;
  at.search = new URLSearchParams(search);
}

beforeEach(() => {
  navigateTo("/");
  for (const method of [
    router.back,
    router.forward,
    router.refresh,
    router.push,
    router.replace,
    router.prefetch,
  ])
    method.mockReset();
  router.bfcacheId = "_b_0_";
});
