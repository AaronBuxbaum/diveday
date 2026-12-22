import { configuredWalletPlatforms } from "@/features/boarding/wallet-pass";
import { beaconRoute } from "@/features/platform/beacon-route";
import { log } from "@/lib/platform/log";
import { RATE_LIMITS } from "@/lib/platform/rate-limit";

export const POST = beaconRoute({
  bucket: "wallet-device-log",
  limit: RATE_LIMITS.walletDeviceLog,
  maxBytes: 16_384,
  answer: 200,
  record: () => {
    if (configuredWalletPlatforms().includes("apple"))
      log("wallet_pass.device_log_received", "info");
  },
});
