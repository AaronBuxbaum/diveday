import { cookies } from "next/headers";
import { connection } from "next/server";
import { getDb } from "@/db/client";
import { type OpenSetupLink, openSetupLink } from "@/features/shop-setup/setup-links";
import { SETUP_LINK_COOKIE, SETUP_LINK_PARAM } from "@/lib/shop-setup/setup-links";

/**
 * Which door `/onboard` draws for the setup link its URL carries (ADR
 * 20261009-single-use-setup-links).
 */
export type SetupLinkDoor =
  | { door: "none" }
  | { door: "spent" }
  | { door: "open"; token: string; link: OpenSetupLink };

export async function setupLinkDoor(
  fromUrl: string | string[] | undefined,
): Promise<SetupLinkDoor> {
  const setup = fromUrl ?? (await cookies()).get(SETUP_LINK_COOKIE)?.value;
  if (setup === undefined) return { door: "none" };
  await connection();
  const link = await openSetupLink(await getDb(), setup);
  if (!link || typeof setup !== "string") return { door: "spent" };
  return { door: "open", token: setup, link };
}

/** The open link's token, carried with the form so the action can spend it. */
export function SetupLinkField({ token }: { token: string }) {
  return <input type="hidden" name={SETUP_LINK_PARAM} value={token} />;
}
