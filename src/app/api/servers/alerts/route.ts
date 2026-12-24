import { launcherJson, methodNotAllowed } from "@/lib/launcher/http";
import { serverPost } from "@/lib/server-api";
import { ALERT_BODY_MAX, alertMessage, ServerAlertRequest } from "@/lib/server-alerts";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

// Write-only: alerts are read on /admin/alerts, never through a server, launcher or player API.
const notAllowed = methodNotAllowed("POST");
export { notAllowed as GET, notAllowed as PUT, notAllowed as PATCH, notAllowed as DELETE, notAllowed as OPTIONS };

export const POST = (req: Request) =>
  serverPost(req, "alerts", ALERT_BODY_MAX, ServerAlertRequest, async (tx, server, b) => {
    if (b.server_id !== server.id) return launcherJson({ error: "forbidden" }, 403);
    const alert = await tx.serverAlert.create({
      data: { serverId: server.id, code: b.code, severity: b.severity, message: alertMessage(b), payload: b },
      select: { id: true },
    });
    return launcherJson({ ok: true, id: alert.id }, 201);
  });
