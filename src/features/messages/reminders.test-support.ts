import type { fakeEmail } from "@/test/fakes";

export const PHONE = "+13055559999";

export const emailsFor = (email: ReturnType<typeof fakeEmail>, bookingId: string) =>
  email.sent.filter((n) => "bookingId" in n && n.bookingId === bookingId);
