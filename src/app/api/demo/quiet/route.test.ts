import { NextResponse } from "next/server";
import { describe, expect, it } from "vitest";
import {
  DEV_DEMO_QUIET_KEY,
  isQuietDemoDevice,
  QUIET_DEMO_COOKIE,
} from "@/features/demo/quiet-demo-device";
import { GET } from "./route";

async function open(query: string) {
  const response = await GET(new Request(`http://localhost:3000/api/demo/quiet${query}`), {
    params: Promise.resolve({}),
  });
  return new NextResponse(null, response);
}

describe("GET /api/demo/quiet", () => {
  it("marks the browser and lands on the homepage for the key", async () => {
    const response = await open(`?key=${DEV_DEMO_QUIET_KEY}`);

    expect(response.status).toBe(307);
    expect(response.headers.get("location")).toBe("http://localhost:3000/");
    const cookie = response.cookies.get(QUIET_DEMO_COOKIE);
    expect(isQuietDemoDevice(cookie?.value)).toBe(true);
    expect(cookie?.value).not.toContain(DEV_DEMO_QUIET_KEY);
    expect(cookie?.httpOnly).toBe(true);
  });

  it("is a bare 404 without the key, and marks nothing", async () => {
    for (const query of ["", "?key=", "?key=guess", `?setup=${DEV_DEMO_QUIET_KEY}`]) {
      const response = await open(query);
      expect(response.status).toBe(404);
      expect(response.cookies.get(QUIET_DEMO_COOKIE)).toBeUndefined();
    }
  });
});
