import { vi } from "vitest";
import type { DiveDaySession } from "@/db/accounts/auth";
import { cookieJar } from "./next-headers";

export class Redirected extends Error {
  readonly digest: string;

  constructor(readonly to: string) {
    super(`REDIRECT:${to}`);
    this.name = "Redirected";
    this.digest = `NEXT_REDIRECT;replace;${to};307;`;
  }
}

export class NotFound extends Error {
  readonly digest = "NEXT_HTTP_ERROR_FALLBACK;404";

  constructor() {
    super("NOT_FOUND");
    this.name = "NotFound";
  }
}

export const request: {
  headers: Headers;
  cookies: ReturnType<typeof cookieJar>;
  session: DiveDaySession | null;
} = { headers: new Headers(), cookies: cookieJar(), session: null };

export function resetRequest(): void {
  request.headers = new Headers();
  request.cookies = cookieJar();
  request.session = null;
}

export function serverNavigation() {
  return {
    redirect: vi.fn((to: string): never => {
      throw new Redirected(to);
    }),
    permanentRedirect: vi.fn((to: string): never => {
      throw new Redirected(to);
    }),
    notFound: vi.fn((): never => {
      throw new NotFound();
    }),
  };
}
