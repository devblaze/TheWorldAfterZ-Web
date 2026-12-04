import { saveItem } from "@/lib/items/save";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

/** Create a draft item (site admins); `publish: true` = Save-and-publish (owner only). */
export const POST = (req: Request) => saveItem(req, { create: true });
