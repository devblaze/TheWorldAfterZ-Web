import { z } from "zod";
import { prisma } from "@/lib/db";
import { json } from "@/lib/session";
import { createItem, publishCatalog, updateItem } from "./catalog";
import { ITEM_ID, ITEM_LIMITS, ItemFields } from "./schema";
import { adminJson, catalogFailed, invalidInput, itemsGate, Rollback } from "./web";

const publishOpts = { publish: z.boolean().optional(), note: z.string().trim().max(ITEM_LIMITS.noteMax).optional() };
export const CreateBody = z.strictObject({ id: z.string().regex(ITEM_ID, "lowercase letters, digits and _; starts with a letter; 2-48 chars"), enabled: z.boolean().optional(), fields: ItemFields, ...publishOpts });
export const UpdateBody = z.strictObject({ expectedRev: z.number().int().min(1), fields: ItemFields, ...publishOpts });

/**
 * POST /api/admin/items (create) and /api/admin/items/{id} (update). Site admins save drafts. `publish: true` is
 * Save-and-publish: owner only, and save + publish run in ONE transaction, so an invalid catalog saves nothing (422).
 */
export async function saveItem(req: Request, mode: { create: true } | { create: false; id: string }) {
  try {
    const raw = await adminJson(req);
    const publishing = !!raw && typeof raw === "object" && (raw as { publish?: unknown }).publish === true;
    const actor = await itemsGate({ ownerOnly: publishing, publishing });
    if (actor instanceof Response) return actor;
    if (!mode.create && !ITEM_ID.test(mode.id)) return json({ error: "not_found" }, 404);
    const parsed = (mode.create ? CreateBody : UpdateBody).safeParse(raw);
    if (!parsed.success) return invalidInput(parsed.error);
    const b = parsed.data;
    try {
      const out = await prisma.$transaction(async (tx) => {
        const saved = "id" in b
          ? await createItem(tx, { actorId: actor.user.id, id: b.id, enabled: b.enabled, fields: b.fields })
          : await updateItem(tx, { actorId: actor.user.id, id: (mode as { id: string }).id, expectedRev: b.expectedRev, fields: b.fields });
        if (!saved.ok) return catalogFailed(saved);
        if (!b.publish) return json({ ...saved, published: null });
        const pub = await publishCatalog(tx, { actorId: actor.user.id, note: b.note || null });
        if (pub.ok) return json({ ...saved, published: pub });
        if (pub.error === "no_changes") return json({ ...saved, published: null });
        throw new Rollback(catalogFailed({ ...pub, saved: false } as never));
      }, { timeout: 15_000 });
      return out;
    } catch (e) {
      if (e instanceof Rollback) return e.response;
      throw e;
    }
  } catch {
    // Do not log request bodies or database error details.
    return json({ error: "server_error" }, 500);
  }
}
