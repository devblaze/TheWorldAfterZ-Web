import { prisma } from "@/lib/db";
import { json } from "@/lib/session";
import { setItemEnabled } from "./catalog";
import { ITEM_ID } from "./schema";
import { catalogFailed, itemsGate } from "./web";

/** POST /api/admin/items/{id}/disable|enable (site admins, draft only; publish separately). No body. */
export async function toggleItem(id: string, enabled: boolean) {
  try {
    const actor = await itemsGate();
    if (actor instanceof Response) return actor;
    if (!ITEM_ID.test(id)) return json({ error: "not_found" }, 404);
    const r = await prisma.$transaction((tx) => setItemEnabled(tx, { actorId: actor.user.id, id, enabled }));
    return r.ok ? json(r) : catalogFailed(r);
  } catch {
    return json({ error: "server_error" }, 500);
  }
}
