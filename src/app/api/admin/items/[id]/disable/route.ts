import { toggleItem } from "@/lib/items/toggle";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

export const POST = async (_req: Request, ctx: { params: Promise<{ id: string }> }) => toggleItem((await ctx.params).id, false);
