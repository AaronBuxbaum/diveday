import { NotFoundPage } from "./_components/NotFoundPage";
import { RootDocument } from "./_components/RootDocument";

export { metadata, viewport } from "./layout";

/**
 * Every address that names nothing. It is not the root `not-found.tsx`, because Next sends that file with every
 * page of the app, and its request reads kept every page from being complete before anybody visits.
 */
export default function GlobalNotFound() {
  return (
    <RootDocument>
      <NotFoundPage />
    </RootDocument>
  );
}
