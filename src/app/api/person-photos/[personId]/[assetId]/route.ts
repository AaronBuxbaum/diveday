import { currentPrivatePersonPhoto } from "@/features/people/person-photo";
import { servePrivatePersonPhoto } from "@/features/people/private-photo-response";
import { staffApiRoute } from "@/features/platform/staff-api-route";
import { privatePersonPhotoNotFound } from "@/lib/people/person-photo";
import { isUuid } from "@/lib/platform/uuid";

export const GET = staffApiRoute<{ personId: string; assetId: string }>({
  refused: privatePersonPhotoNotFound,
  run: async ({ params: { personId, assetId }, db, shop }) => {
    if (!isUuid(personId) || !/^[A-Za-z0-9_-]{22}\.jpg$/.test(assetId))
      return privatePersonPhotoNotFound();
    const url = await currentPrivatePersonPhoto(db, { shopId: shop.id, personId, assetId });
    return url ? servePrivatePersonPhoto(url) : privatePersonPhotoNotFound();
  },
});
