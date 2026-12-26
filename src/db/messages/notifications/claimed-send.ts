import type { NotificationDelivery } from "@/lib/messages/notifications";

const inHand = (delivery: NotificationDelivery) =>
  delivery.status === "sent" ||
  delivery.status === "withheld" ||
  (delivery.status === "failed" && delivery.retryQueued === true);

export async function sendUnderClaim<T>(
  release: () => Promise<unknown>,
  send: (noteDelivery: (delivery: NotificationDelivery) => void) => Promise<T>,
): Promise<T> {
  let keep = false;
  try {
    return await send((delivery) => {
      keep ||= inHand(delivery);
    });
  } finally {
    if (!keep) await release();
  }
}
