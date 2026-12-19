import { describe, expect, it } from "vitest";
import { clientIp } from "@/lib/platform/request-ip";
import { CALLER_IP, clientIp as fakeClientIp } from "@/test/fake-request-ip";

describe("the fake caller address", () => {
  it("is what the platform module answers, whatever the headers", async () => {
    expect(clientIp).toBe(fakeClientIp);
    expect(await clientIp()).toBe(CALLER_IP);
    expect(await clientIp({ get: () => "198.51.100.1" })).toBe(CALLER_IP);
  });

  it("answers another address when a test says so, for that test only", async () => {
    fakeClientIp.mockResolvedValue("198.51.100.2");
    expect(await clientIp()).toBe("198.51.100.2");
  });

  it("is back to the default in the next test", async () => {
    expect(await clientIp()).toBe(CALLER_IP);
    expect(fakeClientIp).toHaveBeenCalledTimes(1);
  });
});
