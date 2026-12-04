import { z } from "zod";
import { prisma } from "@/lib/db";
import { publishCatalog } from "@/lib/items/catalog";
import { ITEM_LIMITS } from "@/lib/items/schema";
import { adminJson, catalogFailed, itemsGate } from "@/lib/items/web";
import { json } from "@/lib/session";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

const Body = z.strictObject({
  note: z.string().trim().max(ITEM_LIMITS.noteMax).optional(),
  /** Hash of the draft the owner previewed (publish page); 409 draft_changed if the draft moved since. */
  expectedDraftHash: z.string().regex(/^[0-9a-f]{64}$/).optional(),
});

/** Owner only: publish the current draft (all items + settings) as a new catalog version. */
export async function POST(req: Request) {
  try {
    const owner = await itemsGate({ ownerOnly: true, publishing: true });
    if (owner instanceof Response) return owner;
    const parsed = Body.safeParse(await adminJson(req));
    if (!parsed.success) return json({ error: "invalid input" }, 400);
    const r = await prisma.$transaction((tx) => publishCatalog(tx, { actorId: owner.user.id, note: parsed.data.note || null, expectedDraftHash: parsed.data.expectedDraftHash }), { timeout: 15_000 });
    return r.ok ? json(r) : catalogFailed(r);
  } catch {
    // Do not log request bodies or database error details.
    return json({ error: "server_error" }, 500);
  }
}
