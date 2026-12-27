import { launcherJson, methodNotAllowed } from "@/lib/launcher/http";
import { serverPost } from "@/lib/server-api";
import { ALERT_BODY_MAX, alertMessage, nonceRelation, ServerAlertRequest } from "@/lib/server-alerts";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

// Write-only: alerts are read on /admin/alerts, never through a server, launcher or player API.
const notAllowed = methodNotAllowed("POST");
export { notAllowed as GET, notAllowed as PUT, notAllowed as PATCH, notAllowed as DELETE, notAllowed as OPTIONS };

export const POST = (req: Request) =>
  serverPost(req, "alerts", ALERT_BODY_MAX, ServerAlertRequest, async (tx, server, b) => {
    if (b.server_id !== server.id) return launcherJson({ error: "forbidden" }, 403);
    // A nonce mismatch is noted, never rejected: the game posts world_db_corrupt at boot, before that process's first heartbeat,
    // then halts, so the stored nonce is normally the previous process's (or null if the server never heartbeated).
    const nonce = nonceRelation(server.instanceNonce, b.instance_nonce);
    const alert = await tx.serverAlert.create({
      data: { serverId: server.id, code: b.code, severity: b.severity, message: alertMessage(b, nonce), payload: b },
      select: { id: true },
    });
    return launcherJson({ ok: true, id: alert.id }, 201);
  });
