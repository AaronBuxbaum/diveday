import {
  PRIVATE_PERSON_PHOTO_PREFIX,
  privatePersonPhotoNotFound,
  privatePersonPhotoResponse,
} from "@/lib/people/person-photo";
import { mediaStorageConfigFromEnvironment, readS3Object } from "@/lib/platform/storage";

export async function servePrivatePersonPhoto(url: string): Promise<Response> {
  const config = mediaStorageConfigFromEnvironment();
  if (!config.success) return privatePersonPhotoNotFound();
  try {
    const object = await readS3Object(url, config.data, { prefix: PRIVATE_PERSON_PHOTO_PREFIX });
    return object.ok ? privatePersonPhotoResponse(object) : privatePersonPhotoNotFound();
  } catch {
    return privatePersonPhotoNotFound();
  }
}
