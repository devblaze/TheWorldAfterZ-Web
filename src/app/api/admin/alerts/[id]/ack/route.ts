import { prisma } from "@/lib/db";
import { ALERT_ID, acknowledgeAlert } from "@/lib/server-alerts";
import { adminOrNull, json } from "@/lib/session";

/** POST /api/admin/alerts/{id}/ack (site admins). No body needed. Idempotent: a repeat is 200 with alreadyAcknowledged. */
export async function POST(_req: Request, ctx: { params: Promise<{ id: string }> }) {
  try {
    const admin = await adminOrNull();
    if (!admin) return json({ error: "forbidden" }, 403);
    const { id } = await ctx.params;
    if (!ALERT_ID.test(id)) return json({ error: "not found" }, 404);
    const r = await prisma.$transaction((tx) => acknowledgeAlert(tx, id, admin.id));
    return r ? json({ ok: true, ...r }) : json({ error: "not found" }, 404);
  } catch {
    // Do not log request bodies or database error details.
    return json({ error: "server_error" }, 500);
  }
}
