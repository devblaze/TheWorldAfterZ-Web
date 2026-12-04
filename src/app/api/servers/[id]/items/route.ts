import { launcherJson, methodNotAllowed } from "@/lib/launcher/http";
import { latestVersion, serverBody } from "@/lib/items/catalog";
import { serverGet } from "@/lib/server-api";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

const notAllowed = methodNotAllowed("GET");
export { notAllowed as POST, notAllowed as PUT, notAllowed as PATCH, notAllowed as DELETE, notAllowed as OPTIONS };

/** Latest PUBLISHED item catalog for the authenticated dedicated server (docs/items/CONTRACT.md). Never the draft. */
export const GET = async (req: Request, ctx: { params: Promise<{ id: string }> }) =>
  serverGet(req, "items", (await ctx.params).id, async (tx) => {
    const v = await latestVersion(tx);
    return v ? serverBody(v) : launcherJson({ error: "no_catalog" }, 404);
  });
