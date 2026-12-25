export const WAIVER_DELIVERY_CHANNELS = ["email", "sms", "link"] as const;
export type WaiverDeliveryChannel = (typeof WAIVER_DELIVERY_CHANNELS)[number];
