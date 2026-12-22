import { appleWalletRoute } from "@/features/boarding/wallet-pass";

export const GET = appleWalletRoute(
  "updated",
  "/api/wallet/v1/devices/[deviceLibraryIdentifier]/registrations/[passTypeIdentifier]",
);
