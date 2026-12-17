import type { DiveDaySession } from "@/db/accounts/auth";
import { cookieJar } from "./next-headers";

export class Redirected extends Error {
  constructor(readonly to: string) {
    super(`REDIRECT:${to}`);
    this.name = "Redirected";
  }
}

export class NotFound extends Error {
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
