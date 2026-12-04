import { saveItem } from "@/lib/items/save";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

/** Save a draft item with `expectedRev` (409 `stale` with the current values when someone saved first); `publish: true` = Save-and-publish (owner only). */
export const POST = async (req: Request, ctx: { params: Promise<{ id: string }> }) => saveItem(req, { create: false, id: (await ctx.params).id });
