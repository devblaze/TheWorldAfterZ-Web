// Server alerts (TWAZ-18): POST /api/servers/alerts from a game server, the admin list helper and the admin acknowledge route.
// Real handlers against the Postgres at DATABASE_URL.
import { randomBytes } from "node:crypto";
import { NextRequest } from "next/server";
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";

process.env.AUTH_URL ??= "http://localhost:3000";
process.env.AUTH_SECRET ??= randomBytes(32).toString("hex");
process.env.AUTH_TRUST_HOST ??= "true";
const run = randomBytes(4).toString("hex");

let actor: string | null = null;
vi.mock("@/auth", () => ({ auth: async () => (actor ? { user: { id: actor }, issuedPwdAt: 0 } : null) }));

const { prisma } = await import("@/lib/db");
const { sha256 } = await import("@/lib/crypto");
const { SERVER_AUDIT, SERVER_LIMITS } = await import("@/lib/servers");
const { listAlerts, unacknowledgedAlertCount } = await import("@/lib/server-alerts");
const alertsRoute = await import("@/app/api/servers/alerts/route");
const ackRoute = await import("@/app/api/admin/alerts/[id]/ack/route");

const BASE = process.env.AUTH_URL!;
const emails: string[] = [];
const serverIds: string[] = [];

async function makeUser(label: string, role: "ADMIN" | "PLAYER") {
  const email = `alerts-${label}-${run}@example.test`;
  emails.push(email);
  return prisma.user.create({ data: { email, passwordHash: "x", role, emailVerifiedAt: new Date(Date.now() - 1000) }, select: { id: true } });
}
async function makeServer(extra: Record<string, unknown> = {}) {
  const secret = randomBytes(32).toString("base64url");
  const s = await prisma.officialServer.create({
    data: {
      name: `alerts ${run} ${serverIds.length}`, region: "eu", host: "play.example.org", port: 7777, gameBuild: "0.59.1", buildFamily: `al-${run}`, protocolVersion: 3,
      clientPlatforms: ["win-x64"], secretHash: sha256(secret), secretRotatedAt: new Date(), ...extra,
    },
  });
  serverIds.push(s.id);
  return { id: s.id, secret };
}
const rateKeys = () => serverIds.map((id) => `${SERVER_LIMITS.alerts.prefix}:${id}`);

beforeEach(async () => {
  actor = null;
  await prisma.rateLimit.deleteMany({ where: { key: { in: rateKeys() } } });
});
afterAll(async () => {
  await prisma.rateLimit.deleteMany({ where: { key: { in: rateKeys() } } });
  const alertIds = (await prisma.serverAlert.findMany({ where: { serverId: { in: serverIds } }, select: { id: true } })).map((a) => a.id);
  await prisma.auditLog.deleteMany({ where: { action: SERVER_AUDIT.alertAcknowledged, targetId: { in: alertIds } } });
  await prisma.officialServer.deleteMany({ where: { id: { in: serverIds } } }); // cascades to ServerAlert
  await prisma.user.deleteMany({ where: { email: { in: emails } } });
  await prisma.$disconnect();
});

const alertBody = (serverId: string, extra: Record<string, unknown> = {}) => ({
  server_id: serverId, instance_nonce: randomBytes(16).toString("hex"), severity: "critical", code: "world_db_corrupt",
  store_path: "/srv/twaz/world.db", backend: "sqlite", reason: "database disk image is malformed", timestamp_utc: "2026-12-24T13:00:00Z", ...extra,
});
function send(s: { id: string; secret: string } | null, body: unknown, opts: { auth?: string; raw?: string; contentType?: string } = {}) {
  const h = new Headers({ "content-type": opts.contentType ?? "application/json" });
  const auth = opts.auth ?? (s ? `TwazServer ${s.id}.${s.secret}` : undefined);
  if (auth) h.set("authorization", auth);
  return alertsRoute.POST(new NextRequest(new URL("/api/servers/alerts", BASE), { method: "POST", headers: h, body: opts.raw ?? JSON.stringify(body) }));
}
const ack = (as: string | null, id: string) => {
  actor = as;
  return ackRoute.POST(new NextRequest(new URL(`/api/admin/alerts/${id}/ack`, BASE), { method: "POST", headers: { "content-type": "application/json" }, body: "{}" }), { params: Promise.resolve({ id }) });
};
const expectError = async (res: Response, status: number, error: string) => {
  expect(res.status).toBe(status);
  expect(await res.json()).toEqual({ error });
};
const alertCount = (serverId: string) => prisma.serverAlert.count({ where: { serverId } });

describe("POST /api/servers/alerts", () => {
  it("401 invalid_server for a missing, malformed or wrong credential and a disabled server; nothing stored", async () => {
    const s = await makeServer();
    const off = await makeServer({ status: "DISABLED" });
    await expectError(await send(null, alertBody(s.id)), 401, "invalid_server");
    await expectError(await send(s, alertBody(s.id), { auth: `Bearer ${s.secret}` }), 401, "invalid_server");
    await expectError(await send({ id: s.id, secret: randomBytes(32).toString("base64url") }, alertBody(s.id)), 401, "invalid_server");
    await expectError(await send(off, alertBody(off.id)), 401, "invalid_server");
    expect(await alertCount(s.id) + await alertCount(off.id)).toBe(0);
  });

  it("400 invalid_request for bad JSON, wrong content type, oversize body, unknown field, unknown code, bad severity", async () => {
    const s = await makeServer();
    await expectError(await send(s, null, { raw: "{not json" }), 400, "invalid_request");
    await expectError(await send(s, alertBody(s.id), { contentType: "text/plain" }), 400, "invalid_request");
    await expectError(await send(s, null, { raw: JSON.stringify({ ...alertBody(s.id), pad: "x".repeat(5000) }) }), 400, "invalid_request");
    await expectError(await send(s, alertBody(s.id, { extra: "x" })), 400, "invalid_request");
    await expectError(await send(s, alertBody(s.id, { code: "disk_full" })), 400, "invalid_request");
    await expectError(await send(s, alertBody(s.id, { severity: "warning" })), 400, "invalid_request");
    await expectError(await send(s, alertBody(s.id, { reason: "x".repeat(201) })), 400, "invalid_request");
    await expectError(await send(s, alertBody(s.id, { timestamp_utc: "last tuesday" })), 400, "invalid_request");
    expect(await alertCount(s.id)).toBe(0);
  });

  it("403 forbidden when server_id is not the authenticated server", async () => {
    const s = await makeServer();
    const other = await makeServer();
    await expectError(await send(s, alertBody(other.id)), 403, "forbidden");
    expect(await alertCount(s.id) + await alertCount(other.id)).toBe(0);
  });

  it("429 rate_limited with Retry-After after the per-server limit", async () => {
    const s = await makeServer();
    for (let i = 0; i < SERVER_LIMITS.alerts.limit; i++) expect((await send(s, alertBody(s.id))).status).toBe(201);
    const res = await send(s, alertBody(s.id));
    await expectError(res, 429, "rate_limited");
    expect(Number(res.headers.get("retry-after"))).toBeGreaterThan(0);
    expect(await alertCount(s.id)).toBe(SERVER_LIMITS.alerts.limit);
  });

  // The limiter uses fixed windows; freeze Date mid-window so the run can't straddle a reset.
  // Only Date is faked, so Prisma and async I/O keep real timers.
  it("rate limits are independent per server: A exhausted, B still accepted", async () => {
    const a = await makeServer();
    const b = await makeServer();
    const { windowMs, limit } = SERVER_LIMITS.alerts;
    const now = Date.now();
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(now - (now % windowMs) + windowMs / 2);
    try {
      for (let i = 0; i < limit; i++) expect((await send(a, alertBody(a.id))).status).toBe(201);
      await expectError(await send(a, alertBody(a.id)), 429, "rate_limited");
      expect((await send(b, alertBody(b.id))).status).toBe(201);
    } finally {
      vi.useRealTimers();
    }
    expect(await alertCount(a.id)).toBe(limit);
    expect(await alertCount(b.id)).toBe(1);
  });

  it("405 for other methods", async () => {
    expect((await alertsRoute.GET()).status).toBe(405);
  });

  it("stores the alert under the authenticated server and the admin list shows it", async () => {
    const s = await makeServer();
    const body = alertBody(s.id, { backend: "json", store_path: "C:\\twaz\\world.json", reason: "<script>x</script>" });
    const res = await send(s, body);
    expect(res.status).toBe(201);
    const { ok, id } = await res.json();
    expect(ok).toBe(true);
    const row = await prisma.serverAlert.findUniqueOrThrow({ where: { id } });
    expect(row).toMatchObject({ serverId: s.id, code: "world_db_corrupt", severity: "critical", message: "World store corrupt (json): <script>x</script> (server had not sent a heartbeat yet)", acknowledgedAt: null, acknowledgedById: null });
    expect(row.payload).toEqual(body);

    const listed = (await listAlerts(prisma)).find((a) => a.id === id);
    expect(listed).toMatchObject({ serverId: s.id, server: { name: expect.stringContaining(run) }, payload: body, acknowledgedBy: null });
    expect((await listAlerts(prisma, { unacknowledgedOnly: true })).some((a) => a.id === id)).toBe(true);
    expect(await unacknowledgedAlertCount(prisma)).toBeGreaterThan(0);
  });
});

describe("POST /api/servers/alerts: instance nonce vs. the last heartbeat (noted, never rejected)", () => {
  const base = "World store corrupt (sqlite): database disk image is malformed";
  const nonce = () => randomBytes(16).toString("hex");
  const storedMessage = async (s: { id: string; secret: string }, instanceNonce: string) => {
    const res = await send(s, alertBody(s.id, { instance_nonce: instanceNonce }));
    expect(res.status).toBe(201);
    const { ok, id } = await res.json();
    expect(ok).toBe(true);
    return (await prisma.serverAlert.findUniqueOrThrow({ where: { id } })).message;
  };

  it("no stored nonce (never heartbeated): 201 and the message notes it", async () => {
    const s = await makeServer({ instanceNonce: null });
    expect(await storedMessage(s, nonce())).toBe(`${base} (server had not sent a heartbeat yet)`);
  });

  it("stored nonce equals the alert's: 201 and a plain message", async () => {
    const n = nonce();
    const s = await makeServer({ instanceNonce: n });
    expect(await storedMessage(s, n)).toBe(base);
  });

  it("stored nonce differs (restarted onto a corrupt DB before heartbeating): 201, not rejected, message notes it", async () => {
    const s = await makeServer({ instanceNonce: nonce() });
    expect(await storedMessage(s, nonce())).toBe(
      `${base} (instance nonce differs from the last heartbeat; expected when the server halted at boot before heartbeating)`,
    );
  });
});

describe("POST /api/admin/alerts/[id]/ack", () => {
  it("acknowledges once, writes one audit entry, and is idempotent", async () => {
    const admin = await makeUser("admin", "ADMIN");
    const s = await makeServer();
    const { id } = await (await send(s, alertBody(s.id))).json();

    const first = await ack(admin.id, id);
    expect(first.status).toBe(200);
    expect(await first.json()).toEqual({ ok: true, alreadyAcknowledged: false });
    const row = await prisma.serverAlert.findUniqueOrThrow({ where: { id } });
    expect(row.acknowledgedById).toBe(admin.id);
    expect(row.acknowledgedAt).toBeInstanceOf(Date);

    const second = await ack(admin.id, id);
    expect(await second.json()).toEqual({ ok: true, alreadyAcknowledged: true });
    expect((await prisma.serverAlert.findUniqueOrThrow({ where: { id } })).acknowledgedAt).toEqual(row.acknowledgedAt);

    const audits = await prisma.auditLog.findMany({ where: { action: "SERVER_ALERT_ACKNOWLEDGED", targetId: id } });
    expect(audits).toHaveLength(1);
    expect(audits[0]).toMatchObject({ actorId: admin.id, meta: { serverId: s.id, code: "world_db_corrupt" } });

    expect((await listAlerts(prisma)).find((a) => a.id === id)?.acknowledgedBy?.email).toContain("alerts-admin");
    expect((await listAlerts(prisma, { unacknowledgedOnly: true })).some((a) => a.id === id)).toBe(false);
  });

  it("403 for anonymous users and players; 404 for bad or unknown ids", async () => {
    const admin = await makeUser("admin2", "ADMIN");
    const player = await makeUser("player", "PLAYER");
    const s = await makeServer();
    const { id } = await (await send(s, alertBody(s.id))).json();
    await expectError(await ack(null, id), 403, "forbidden");
    await expectError(await ack(player.id, id), 403, "forbidden");
    expect((await prisma.serverAlert.findUniqueOrThrow({ where: { id } })).acknowledgedAt).toBeNull();
    expect(await prisma.auditLog.count({ where: { targetId: id } })).toBe(0);
    await expectError(await ack(admin.id, "../x"), 404, "not found");
    await expectError(await ack(admin.id, `nope${run}`), 404, "not found");
  });
});
