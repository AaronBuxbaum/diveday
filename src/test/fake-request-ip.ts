import { beforeEach, vi } from "vitest";
import type { clientIp as RealClientIp } from "@/lib/platform/request-ip";

export const CALLER_IP = "203.0.113.9";

export const clientIp = vi.fn<typeof RealClientIp>(async () => CALLER_IP);

vi.mock("@/lib/platform/request-ip", () => ({ clientIp }));

beforeEach(() => {
  clientIp.mockReset().mockImplementation(async () => CALLER_IP);
});
