import { getDb } from "@/db/client";
import { getDiverPhotoForCapability } from "@/features/people/person-photo";
import { servePrivatePersonPhoto } from "@/features/people/private-photo-response";
import { tokenRoute } from "@/features/platform/token-route";
import { privatePersonPhotoNotFound } from "@/lib/people/person-photo";
import { RATE_LIMITS } from "@/lib/platform/rate-limit";

export const GET = tokenRoute<{ url: string }, { token: string; assetId: string }>({
  throttle: [{ bucket: "ready-photo", limit: RATE_LIMITS.capabilityDownload, by: "address" }],
  open: async ({ token, params }) =>
    getDiverPhotoForCapability(await getDb(), { token, assetId: params.assetId }),
  refused: privatePersonPhotoNotFound,
  run: ({ opened }) => servePrivatePersonPhoto(opened.url),
});
