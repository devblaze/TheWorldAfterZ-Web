import { z } from "zod";
import { prisma } from "@/lib/db";
import { importSeed, type SeedFile } from "@/lib/items/catalog";
import seed from "@/lib/items/seed.v1.json";
import { adminJson, catalogFailed, itemsGate } from "@/lib/items/web";
import { json } from "@/lib/session";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

const Body = z.strictObject({ confirm: z.literal("SEED") });

/** Owner only: load the committed seed (src/lib/items/seed.v1.json) into an empty catalog and publish it as version 1. Body: {"confirm":"SEED"}. */
export async function POST(req: Request) {
  try {
    const owner = await itemsGate({ ownerOnly: true, publishing: true });
    if (owner instanceof Response) return owner;
    if (!Body.safeParse(await adminJson(req)).success) return json({ error: "invalid input" }, 400);
    const r = await prisma.$transaction((tx) => importSeed(tx, { actorId: owner.user.id, seed: seed as SeedFile }), { timeout: 60_000 });
    return r.ok ? json(r) : catalogFailed(r);
  } catch {
    return json({ error: "server_error" }, 500);
  }
}
