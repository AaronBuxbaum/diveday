import { getShopOfflineErasureEpoch } from "@/db/shop-setup/shops";
import { verifyRosterConfirmation } from "@/features/boarding/offline-manifest-snapshots";
import { STAFF_API_NO_STORE, staffApiRoute } from "@/features/platform/staff-api-route";
import { uuidParam } from "@/lib/platform/uuid";

/** Verify the session for the roster already delivered, without returning roster data. */
export const POST = staffApiRoute<{ tripId: string }>({
  run: async ({ request, params: { tripId }, db, shop, user }) => {
    let body: unknown;
    try {
      const length = Number(request.headers.get("content-length") ?? "0");
      if (length > 1024) return new Response(null, { status: 413, headers: STAFF_API_NO_STORE });
      const reader = request.body?.getReader();
      if (!reader) return new Response(null, { status: 400, headers: STAFF_API_NO_STORE });
      const decoder = new TextDecoder();
      let size = 0;
      let raw = "";
      for (;;) {
        const part = await reader.read();
        if (part.done) break;
        size += part.value.byteLength;
        if (size > 1024) {
          void reader.cancel().catch(() => {});
          return new Response(null, { status: 413, headers: STAFF_API_NO_STORE });
        }
        raw += decoder.decode(part.value, { stream: true });
      }
      body = JSON.parse(raw + decoder.decode());
    } catch {
      return new Response(null, { status: 400, headers: STAFF_API_NO_STORE });
    }
    const input = body as {
      nonce?: unknown;
      proof?: unknown;
      renderId?: unknown;
      checkpoint?: unknown;
      readCompletedAt?: unknown;
    } | null;
    const erasureEpoch = await getShopOfflineErasureEpoch(db, shop.id);
    const valid =
      uuidParam(tripId) &&
      typeof input?.nonce === "string" &&
      typeof input.renderId === "string" &&
      typeof input.proof === "string" &&
      typeof input.checkpoint === "string" &&
      typeof input.readCompletedAt === "number" &&
      user.sessionId &&
      erasureEpoch !== null &&
      verifyRosterConfirmation(
        {
          shopId: shop.id,
          tripId,
          sessionId: user.sessionId,
          nonce: input.nonce,
          renderId: input.renderId,
          erasureEpoch,
          checkpoint: input.checkpoint,
          readCompletedAt: input.readCompletedAt,
        },
        input.proof,
      );
    return new Response(null, { status: valid ? 204 : 403, headers: STAFF_API_NO_STORE });
  },
});
