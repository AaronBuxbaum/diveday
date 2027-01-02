import type { NotificationDelivery } from "@/lib/messages/notifications";

const inHand = (delivery: NotificationDelivery) =>
  delivery.status === "sent" ||
  delivery.status === "withheld" ||
  (delivery.status === "failed" && delivery.retryQueued === true);

export const inHandOrRefusedForGood = (delivery: NotificationDelivery) =>
  inHand(delivery) || (delivery.status === "failed" && delivery.retryable === false);

export async function sendUnderClaim<T>(
  release: () => Promise<unknown>,
  send: (noteDelivery: (delivery: NotificationDelivery) => void) => Promise<T>,
  keepsClaim = inHand,
): Promise<T> {
  const claim = { kept: false };
  try {
    return await send((delivery) => {
      claim.kept ||= keepsClaim(delivery);
    });
  } finally {
    if (!claim.kept) await release();
  }
}
