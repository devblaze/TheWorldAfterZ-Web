import { prisma } from "@/lib/db";
import { importSeed, type SeedFile } from "@/lib/items/catalog";
import seed from "@/lib/items/seed.v1.json";
import { catalogFailed } from "@/lib/items/web";
import { json, ownerOrNull } from "@/lib/session";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

/** Owner only: load the committed seed (src/lib/items/seed.v1.json) into an empty catalog and publish it as version 1. No body. */
export async function POST() {
  try {
    const owner = await ownerOrNull();
    if (!owner) return json({ error: "forbidden" }, 403);
    const r = await prisma.$transaction((tx) => importSeed(tx, { actorId: owner.user.id, seed: seed as SeedFile }), { timeout: 60_000 });
    return r.ok ? json(r) : catalogFailed(r);
  } catch {
    return json({ error: "server_error" }, 500);
  }
}
