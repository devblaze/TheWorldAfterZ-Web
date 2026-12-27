import type { Prisma, PrismaClient } from "@prisma/client";
import { z } from "zod";
import { AdmitRequest, SERVER_AUDIT, SERVER_ID } from "./servers";

/** Alert codes an official server may send (docs/server-alerts.md). */
export const ALERT_CODES = ["world_db_corrupt"] as const;
export const ALERT_BODY_MAX = 4096;
export const ALERT_LIST_MAX = 200;
/** ServerAlert ids are cuids: lowercase alphanumerics, same shape as server ids. */
export const ALERT_ID = SERVER_ID;

// The game cuts every string to one line of at most 200 characters; empty is allowed.
const text = z.string().max(200).regex(/^[^\p{Cc}]*$/u);

/** Body of POST /api/servers/alerts, exactly OfficialMessages.CorruptDbAlert. */
export const ServerAlertRequest = z.strictObject({
  server_id: z.string().regex(SERVER_ID),
  instance_nonce: AdmitRequest.shape.instance_nonce,
  severity: z.literal("critical"),
  code: z.enum(ALERT_CODES),
  store_path: text,
  backend: z.enum(["sqlite", "json"]),
  reason: text,
  timestamp_utc: z.string().max(40).pipe(z.iso.datetime()),
});
export type ServerAlertBody = z.infer<typeof ServerAlertRequest>;

export type NonceRelation = "match" | "different" | "no_heartbeat";

/** How the alert's instance_nonce relates to the stored one from the latest heartbeat. Informational only, never a reject reason. */
export const nonceRelation = (stored: string | null, reported: string): NonceRelation =>
  stored === null ? "no_heartbeat" : stored === reported ? "match" : "different";

const NONCE_NOTE: Record<NonceRelation, string> = {
  match: "",
  different: " (instance nonce differs from the last heartbeat; expected when the server halted at boot before heartbeating)",
  no_heartbeat: " (server had not sent a heartbeat yet)",
};

export const alertMessage = (b: ServerAlertBody, nonce: NonceRelation = "match") =>
  `World store corrupt (${b.backend})${b.reason ? `: ${b.reason}` : ""}${NONCE_NOTE[nonce]}`;

type Db = PrismaClient | Prisma.TransactionClient;

/** Admin page data: newest first, optionally only unacknowledged. */
export const listAlerts = (db: Db, opts: { unacknowledgedOnly?: boolean } = {}) =>
  db.serverAlert.findMany({
    where: opts.unacknowledgedOnly ? { acknowledgedAt: null } : {},
    orderBy: { createdAt: "desc" },
    take: ALERT_LIST_MAX,
    select: {
      id: true, serverId: true, code: true, severity: true, message: true, payload: true, createdAt: true, acknowledgedAt: true,
      server: { select: { name: true } },
      acknowledgedBy: { select: { email: true } },
    },
  });

export const unacknowledgedAlertCount = (db: Db) => db.serverAlert.count({ where: { acknowledgedAt: null } });

/** Idempotent: only the first acknowledgement sets the fields and writes the audit entry. null = no such alert. */
export async function acknowledgeAlert(tx: Prisma.TransactionClient, id: string, actorId: string) {
  const alert = await tx.serverAlert.findUnique({ where: { id }, select: { serverId: true, code: true } });
  if (!alert) return null;
  const r = await tx.serverAlert.updateMany({ where: { id, acknowledgedAt: null }, data: { acknowledgedAt: new Date(), acknowledgedById: actorId } });
  if (r.count) {
    await tx.auditLog.create({ data: { actorId, action: SERVER_AUDIT.alertAcknowledged, targetId: id, meta: { serverId: alert.serverId, code: alert.code } } });
  }
  return { alreadyAcknowledged: !r.count };
}
