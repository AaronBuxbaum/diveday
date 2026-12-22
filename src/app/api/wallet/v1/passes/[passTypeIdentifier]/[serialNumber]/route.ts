import { appleWalletRoute } from "@/features/boarding/wallet-pass";

export const GET = appleWalletRoute(
  "latest",
  "/api/wallet/v1/passes/[passTypeIdentifier]/[serialNumber]",
);
