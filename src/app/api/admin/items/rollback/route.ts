import { z } from "zod";
import { prisma } from "@/lib/db";
import { rollbackCatalog } from "@/lib/items/catalog";
import { ITEM_LIMITS } from "@/lib/items/schema";
import { adminJson, catalogFailed, itemsGate } from "@/lib/items/web";
import { json } from "@/lib/session";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

const Body = z.strictObject({
  version: z.number().int().min(1).max(2_147_483_647),
  /** REQUIRED typed confirmation: must equal `version`, the version being rolled back to. */
  confirmVersion: z.number().int().min(1).max(2_147_483_647),
  note: z.string().trim().max(ITEM_LIMITS.noteMax).optional(),
  /** REQUIRED: the live version the dialog showed; 409 version_changed if a publish happened since. */
  expectedLatest: z.number().int().min(1).max(2_147_483_647),
}).refine((b) => b.confirmVersion === b.version, { path: ["confirmVersion"], message: "must equal version" });

/** Owner only: publish the content of an older version as a new version and reset the draft to it. */
export async function POST(req: Request) {
  try {
    const owner = await itemsGate({ ownerOnly: true, publishing: true });
    if (owner instanceof Response) return owner;
    const parsed = Body.safeParse(await adminJson(req));
    if (!parsed.success) return json({ error: "invalid input" }, 400);
    const { version, note, expectedLatest } = parsed.data;
    const r = await prisma.$transaction((tx) => rollbackCatalog(tx, { actorId: owner.user.id, version, note: note || null, expectedLatest }), { timeout: 30_000 });
    return r.ok ? json(r) : catalogFailed(r);
  } catch {
    return json({ error: "server_error" }, 500);
  }
}
