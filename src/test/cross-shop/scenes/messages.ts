import type { Scene } from "../scene";
import { MESSAGES_DELIVERY_SCENES } from "./messages-delivery";
import { MESSAGES_INBOX_SCENES } from "./messages-inbox";
import { MESSAGES_PUSH_SCENES } from "./messages-push";

export const MESSAGES_SCENES: readonly Scene[] = [
  ...MESSAGES_INBOX_SCENES,
  ...MESSAGES_DELIVERY_SCENES,
  ...MESSAGES_PUSH_SCENES,
];
