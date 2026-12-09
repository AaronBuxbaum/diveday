import { describe, expect, it, vi } from "vitest";

vi.mock("@/features/accounts/session", () => ({
  requireStaffSession: vi.fn(),
}));
vi.mock("@/db/client", () => ({ getDb: vi.fn(async () => ({})) }));
vi.mock("@/lib/messages/notifications/app-url", () => ({
  publicAppUrl: () => "https://diveday.test",
}));
vi.mock("@/features/waivers/party-waiver-queue", () => ({
  issuePartyWaiver: vi.fn(),
}));
const { requireStaffSession } = await import("@/features/accounts/session");
const { issuePartyWaiver } = await import("@/features/waivers/party-waiver-queue");
const { issuePartyWaiverQrAction } = await import("./actions");
const tripId = "33333333-3333-4333-8333-333333333333";
const leadId = "44444444-4444-4444-8444-444444444444";
const bookingId = "55555555-5555-4555-8555-555555555555";

describe("party waiver QR action", () => {
  it("gates each issue through shop staff and returns only an image", async () => {
    vi.mocked(requireStaffSession).mockResolvedValue({
      user: { shopId: "shop", shopSlug: "shop", personId: "staffer" },
    } as never);
    vi.mocked(issuePartyWaiver).mockResolvedValue({
      token: "secret-credential",
      expiresAt: new Date(),
    } as never);
    const result = await issuePartyWaiverQrAction({ tripId, leadBookingId: leadId, bookingId });
    expect(requireStaffSession).toHaveBeenCalled();
    expect(issuePartyWaiver).toHaveBeenCalledWith(expect.anything(), {
      shopId: "shop",
      tripId,
      leadBookingId: leadId,
      bookingId,
      actorPersonId: "staffer",
      guardianPresent: false,
    });
    expect(result).toMatchObject({
      ok: true,
      qr: expect.stringMatching(/^data:image\/png;base64,/),
    });
    expect(JSON.stringify(result)).not.toContain("secret-credential");
    expect(
      await issuePartyWaiverQrAction({ tripId, leadBookingId: leadId, bookingId: "invalid" }),
    ).toEqual({
      ok: false,
    });
    // A minor's code waits on the desk; only a literal `true` says a guardian is here.
    vi.mocked(issuePartyWaiver).mockResolvedValue({ guardianCheck: true } as never);
    expect(await issuePartyWaiverQrAction({ tripId, leadBookingId: leadId, bookingId })).toEqual({
      ok: false,
      guardianCheck: true,
    });
    await issuePartyWaiverQrAction({
      tripId,
      leadBookingId: leadId,
      bookingId,
      guardianPresent: "true",
    });
    expect(issuePartyWaiver).toHaveBeenLastCalledWith(
      expect.anything(),
      expect.objectContaining({ guardianPresent: false }),
    );
    await issuePartyWaiverQrAction({
      tripId,
      leadBookingId: leadId,
      bookingId,
      guardianPresent: true,
    });
    expect(issuePartyWaiver).toHaveBeenLastCalledWith(
      expect.anything(),
      expect.objectContaining({ guardianPresent: true }),
    );
    vi.mocked(issuePartyWaiver).mockResolvedValue(null);
    expect(await issuePartyWaiverQrAction({ tripId, leadBookingId: leadId, bookingId })).toEqual({
      ok: false,
    });
  });
});
