import type { Notification } from "@/lib/messages/notifications";

export const ORIGIN = "https://diveday.example";
export const HOUR = 60 * 60 * 1_000;

export const blowoutSends = (sent: Notification[]) =>
  sent.filter(
    (n): n is Extract<Notification, { kind: "trip_blowout" }> => n.kind === "trip_blowout",
  );
