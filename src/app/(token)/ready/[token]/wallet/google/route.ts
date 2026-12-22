import { walletDeparture } from "@/features/boarding/wallet-pass";
import { tokenRoute } from "@/features/platform/token-route";

export const GET = tokenRoute(walletDeparture("/ready/[token]/wallet/google", "google"));
