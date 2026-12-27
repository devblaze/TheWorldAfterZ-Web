// Item catalog: server endpoint, heartbeat fields, owner-only seed/publish/rollback, draft edits, versioning and audit,
// through the real handlers against the Postgres at DATABASE_URL. The catalog is global, so this file empties it first.
import { randomBytes } from "node:crypto";
import { NextRequest } from "next/server";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

process.env.AUTH_URL ??= "http://localhost:3000";
process.env.AUTH_SECRET ??= randomBytes(32).toString("hex");
process.env.AUTH_TRUST_HOST ??= "true";
if (!process.env.LAUNCHER_TOKEN_SECRET || Buffer.byteLength(process.env.LAUNCHER_TOKEN_SECRET) < 32) {
  process.env.LAUNCHER_TOKEN_SECRET = randomBytes(32).toString("base64url");
}
const run = randomBytes(4).toString("hex");
const mail = (label: string) => `${label}-${run}@example.test`;
const savedEnv = { admin: process.env.ADMIN_EMAILS, owner: process.env.OWNER_EMAILS };
process.env.OWNER_EMAILS = mail("owner");
process.env.ADMIN_EMAILS = [mail("owner"), mail("env")].join(",");

let actor: string | null = null;
vi.mock("@/auth", () => ({ auth: async () => (actor ? { user: { id: actor }, issuedPwdAt: 0 } : null) }));

const { prisma } = await import("@/lib/db");
const { sha256 } = await import("@/lib/crypto");
const { SERVER_LIMITS, heartbeatKey } = await import("@/lib/servers");
const { signAccessToken } = await import("@/lib/launcher/jwt");
const { adminItemsKey } = await import("@/lib/rate-limit");
const catalog = await import("@/lib/items/catalog");
const { ItemFields } = await import("@/lib/items/schema");
const { activeServerCapabilities, unusedFields } = await import("@/lib/items/capabilities");
const itemsRoute = await import("@/app/api/servers/[id]/items/route");
const heartbeat = await import("@/app/api/servers/heartbeat/route");
const seedRoute = await import("@/app/api/admin/items/seed/route");
const publishRoute = await import("@/app/api/admin/items/publish/route");
const rollbackRoute = await import("@/app/api/admin/items/rollback/route");

const BASE = process.env.AUTH_URL!;
const NONCE = "i".repeat(20);
const family = `items-${run}`;
const emails: string[] = [];
const serverIds: string[] = [];
type User = { id: string; email: string; token: string };
type Server = { id: string; secret: string };

async function makeUser(label: string, role: "ADMIN" | "PLAYER" = "PLAYER"): Promise<User> {
  const email = mail(label);
  emails.push(email);
  const user = await prisma.user.create({ data: { email, passwordHash: "x", role, emailVerifiedAt: new Date(Date.now() - 1000) } });
  const now = Date.now();
  const s = await prisma.nativeSession.create({
    data: { userId: user.id, clientId: "twaz-launcher", createdAt: new Date(now - 500), lastUsedAt: new Date(now), idleExpiresAt: new Date(now + 3600e3), absoluteExpiresAt: new Date(now + 7200e3) },
  });
  return { id: user.id, email, token: signAccessToken({ sub: user.id, sid: s.id, pwdAt: 0 }) };
}

async function makeServer(extra: Record<string, unknown> = {}): Promise<Server> {
  const secret = randomBytes(32).toString("base64url");
  const s = await prisma.officialServer.create({
    data: {
      name: `items ${run} ${serverIds.length}`, region: "eu", host: "play.example.org", port: 7777, gameBuild: "0.59.1", buildFamily: family, protocolVersion: 3,
      clientPlatforms: ["win-x64"], secretHash: sha256(secret), secretRotatedAt: new Date(), lastHeartbeatAt: new Date(), instanceNonce: NONCE,
      serverRuntime: "linux-x64", reportedGameBuild: "0.59.1", ...extra,
    },
  });
  serverIds.push(s.id);
  return { id: s.id, secret };
}

async function wipeCatalog() {
  await prisma.catalogVersion.deleteMany({});
  await prisma.item.deleteMany({}); // revisions cascade
  await prisma.catalogSettings.deleteMany({});
  await prisma.auditLog.deleteMany({ where: { action: { in: Object.values(catalog.ITEM_AUDIT) } } });
}

let owner: User, site: User, envAdmin: User, player: User;
let A: Server, B: Server, Disabled: Server;
const rateKeys = () => [
  ...serverIds.flatMap((id) => [heartbeatKey(id), `${SERVER_LIMITS.items.prefix}:${id}`]),
  // Per-user admin item limits (tested in items-admin.int.ts); reset per test so this file's owner calls never hit them.
  ...[owner, envAdmin, site, player].filter(Boolean).flatMap((u) => [adminItemsKey("mutate", u.id), adminItemsKey("publish", u.id)]),
];

beforeAll(async () => {
  await wipeCatalog();
  owner = await makeUser("owner", "ADMIN");
  envAdmin = await makeUser("env", "ADMIN");
  site = await makeUser("site", "ADMIN");
  player = await makeUser("player");
  A = await makeServer();
  B = await makeServer();
  Disabled = await makeServer({ status: "DISABLED" });
});
beforeEach(async () => {
  actor = null;
  await prisma.rateLimit.deleteMany({ where: { key: { in: rateKeys() } } });
});
afterAll(async () => {
  await wipeCatalog();
  await prisma.rateLimit.deleteMany({ where: { key: { in: rateKeys() } } });
  await prisma.officialServer.deleteMany({ where: { id: { in: serverIds } } });
  await prisma.user.deleteMany({ where: { email: { in: emails } } });
  if (savedEnv.admin === undefined) delete process.env.ADMIN_EMAILS; else process.env.ADMIN_EMAILS = savedEnv.admin;
  if (savedEnv.owner === undefined) delete process.env.OWNER_EMAILS; else process.env.OWNER_EMAILS = savedEnv.owner;
  await prisma.$disconnect();
});

type Handler = (...a: never[]) => Promise<Response>;
const call = (h: Handler, req: NextRequest, params?: Record<string, string>) => (h as unknown as (r: Request, c: unknown) => Promise<Response>)(req, { params: Promise.resolve(params ?? {}) });
const getItems = (o: { s?: Server | null; id?: string; auth?: string; inm?: string; cookieUser?: string } = {}) => {
  const s = o.s === undefined ? A : o.s;
  const id = o.id ?? s?.id ?? A.id;
  const hd = new Headers();
  const auth = o.auth ?? (s ? `TwazServer ${s.id}.${s.secret}` : null);
  if (auth) hd.set("authorization", auth);
  if (o.inm) hd.set("if-none-match", o.inm);
  actor = o.cookieUser ?? null;
  return call(itemsRoute.GET, new NextRequest(new URL(`/api/servers/${id}/items`, BASE), { method: "GET", headers: hd }), { id });
};
const admin = (route: { POST: Handler }, path: string, as: string | null, body?: unknown) => {
  actor = as;
  return call(route.POST, new NextRequest(new URL(path, BASE), { method: "POST", headers: { "content-type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body) }));
};
// The confirm fields are REQUIRED by the routes; the helpers fill them from the current state unless the test overrides them.
const draftHash = () => prisma.$transaction(async (tx) => catalog.catalogHash(await catalog.draftPayload(tx)));
const liveVersion = () => prisma.$transaction((tx) => catalog.latestVersionNumber(tx));
const seed = (as: string | null, body: unknown = { confirm: "SEED" }) => admin(seedRoute, "/api/admin/items/seed", as, body);
const publish = async (as: string | null, body: Record<string, unknown> = {}) => admin(publishRoute, "/api/admin/items/publish", as, { expectedDraftHash: await draftHash(), ...body });
const rollback = async (as: string | null, body: Record<string, unknown>) => admin(rollbackRoute, "/api/admin/items/rollback", as, { confirmVersion: body.version, expectedLatest: await liveVersion(), ...body });
const beat = (s: Server, extra: Record<string, unknown> = {}, nonce = NONCE) =>
  heartbeat.POST(new NextRequest(new URL("/api/servers/heartbeat", BASE), {
    method: "POST", headers: { authorization: `TwazServer ${s.id}.${s.secret}`, "content-type": "application/json" },
    body: JSON.stringify({ game_build: "0.59.1", build_family: family, protocol_version: 3, server_runtime: "linux-x64", instance_nonce: nonce, players: 0, maxPlayers: 16, ...extra }),
  }));
const expectError = async (res: Response, status: number, error: string) => {
  expect(res.status).toBe(status);
  expect((await res.json()).error).toBe(error);
};
const audits = (action: string) => prisma.auditLog.findMany({ where: { action }, orderBy: { at: "asc" } });
const fieldsOf = (id: string) => prisma.item.findUniqueOrThrow({ where: { id } }).then((r) => ({ fields: catalog.fieldsOf(catalog.rowToItem(r)), rev: r.rev }));

describe("server items endpoint: auth", () => {
  it("is 404 no_catalog for an authenticated server before the first publish", async () => {
    const res = await getItems();
    await expectError(res, 404, "no_catalog");
    expect(res.headers.get("etag")).toBeNull();
  });

  it("refuses missing/garbled/wrong credentials, other servers' paths, disabled servers, launcher tokens and browser sessions", async () => {
    await expectError(await getItems({ s: null }), 401, "invalid_server");
    await expectError(await getItems({ auth: `TwazServer ${A.id}.${"x".repeat(43)}` }), 401, "invalid_server");
    await expectError(await getItems({ auth: `TwazServer ${A.id}` }), 401, "invalid_server");
    await expectError(await getItems({ s: Disabled }), 401, "invalid_server");
    await expectError(await getItems({ s: A, id: B.id }), 403, "forbidden");
    // A game client / launcher holds a player access token, never a server secret.
    await expectError(await getItems({ auth: `Bearer ${player.token}` }), 401, "invalid_server");
    // A signed-in browser user (even the owner) gets nothing without the server credential.
    await expectError(await getItems({ s: null, cookieUser: owner.id }), 401, "invalid_server");
  });

  // The limiter uses fixed windows; freeze Date mid-window so the run can't straddle a reset.
  // Only Date is faked, so Prisma and async I/O keep real timers.
  const inOneWindow = async (body: () => Promise<void>) => {
    const { windowMs } = SERVER_LIMITS.items;
    const now = Date.now();
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(now - (now % windowMs) + windowMs / 2);
    try {
      await body();
    } finally {
      vi.useRealTimers();
    }
  };

  it("counts toward the per-server rate limit", () => inOneWindow(async () => {
    for (let i = 0; i < SERVER_LIMITS.items.limit; i++) expect((await getItems()).status).toBe(404);
    const res = await getItems();
    await expectError(res, 429, "rate_limited");
    expect(res.headers.get("retry-after")).toBeTruthy();
    expect((await getItems({ s: B })).status).toBe(404);
  }));
});

describe("seed import (owner only)", () => {
  it("refuses anonymous, players, site admins and env admins who are not the owner", async () => {
    for (const as of [null, player.id, site.id, envAdmin.id]) await expectError(await seed(as), 403, "forbidden");
    expect(await prisma.item.count()).toBe(0);
  });

  it("imports the 87 seed items as the first published version, once", async () => {
    const res = await seed(owner.id);
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body).toMatchObject({ ok: true, itemCount: 87 });
    expect(await prisma.item.count()).toBe(87);
    expect(await prisma.itemRevision.count({ where: { action: "seed" } })).toBe(87);
    const [a] = await audits(catalog.ITEM_AUDIT.seeded);
    expect(a).toMatchObject({ actorId: owner.id, meta: { itemCount: 87, sourceRepo: "devblaze/TheWorldAfterZ" } });
    await expectError(await seed(owner.id), 409, "catalog_not_empty");
  });
});

let v1: number;
let etag1: string;
describe("server items endpoint: payload and ETag", () => {
  it("serves the published catalog with a strong ETag and no-store", async () => {
    const res = await getItems();
    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toBe("no-store");
    etag1 = res.headers.get("etag")!;
    expect(etag1).toMatch(/^"[0-9a-f]{32}"$/);
    const body = await res.json();
    v1 = body.version;
    expect(Object.keys(body).sort()).toEqual(["hash", "items", "publishedAt", "schemaVersion", "settings", "version"]);
    expect(body.schemaVersion).toBe(1);
    expect(body.hash).toMatch(/^[0-9a-f]{64}$/);
    expect(body.items).toHaveLength(87);
    expect(body.items[0]).toMatchObject({ id: "weapon_pistol", netIndex: 0, enabled: true });
    expect(body.items[67]).toMatchObject({ id: "cloth_vest_tactical", netIndex: 67, enabled: true, wearable: { slot: "vest" }, container: { w: 4, h: 2 } });
    expect(body.hash).toBe("062356206817d4b8e924a4e15898dd2ae9505a94e2f4639ec97650204355f9cb"); // game d19e76b92 (Gitea PR #7)
    expect(JSON.stringify(body)).not.toContain("_source");
  });

  it("answers 304 with the same ETag for If-None-Match (strong, weak, list, *) and 200 for a stale tag", async () => {
    for (const inm of [etag1, `W/${etag1}`, `"nope", ${etag1}`, "*"]) {
      const res = await getItems({ inm });
      expect(res.status).toBe(304);
      expect(res.headers.get("etag")).toBe(etag1);
      expect(await res.text()).toBe("");
    }
    expect((await getItems({ inm: '"stale"' })).status).toBe(200);
  });

  it("heartbeat answers itemsVersion and stores items_version + capabilities (absent = unchanged, restart = reset)", async () => {
    const res = await beat(A, { items_version: v1, capabilities: ["items.waterproofing", "items.v1", "items.v1"] });
    expect(res.status).toBe(200);
    expect((await res.json()).itemsVersion).toBe(v1);
    let row = await prisma.officialServer.findUniqueOrThrow({ where: { id: A.id } });
    expect(row).toMatchObject({ itemsVersionApplied: v1, capabilities: ["items.v1", "items.waterproofing"] });
    expect(unusedFields(await activeServerCapabilities(prisma))).toEqual(["wearable.wetnessAbsorption", "container.maxWeightKg"]);
    await beat(A);
    row = await prisma.officialServer.findUniqueOrThrow({ where: { id: A.id } });
    expect(row).toMatchObject({ itemsVersionApplied: v1, capabilities: ["items.v1", "items.waterproofing"] });
    await beat(A, {}, "r".repeat(20));
    row = await prisma.officialServer.findUniqueOrThrow({ where: { id: A.id } });
    expect(row).toMatchObject({ itemsVersionApplied: null, capabilities: [] });
    await expectError(await beat(A, { capabilities: ["NOT OK"] }), 400, "invalid_request");
    await expectError(await beat(A, { items_version: -3 }), 400, "invalid_request");
  });
});

describe("draft edits, publish and versioning", () => {
  it("edits only the draft: the server keeps serving the published version", async () => {
    const { fields, rev } = await fieldsOf("cloth_backpack_large");
    const next = ItemFields.parse({ ...fields, weightKg: 1.75, container: { ...fields.container!, w: 5 } });
    const r = await prisma.$transaction((tx) => catalog.updateItem(tx, { actorId: site.id, id: "cloth_backpack_large", expectedRev: rev, fields: next }));
    expect(r).toMatchObject({ ok: true, rev: rev + 1, changed: ["container.w", "weightKg"] });
    const res = await getItems({ inm: etag1 });
    expect(res.status).toBe(304);
    const hist = await prisma.itemRevision.findMany({ where: { itemId: "cloth_backpack_large" }, orderBy: { rev: "asc" } });
    expect(hist.map((h) => h.action)).toEqual(["seed", "update"]);
    expect(hist[1]).toMatchObject({ actorId: site.id, changedFields: ["container.w", "weightKg"] });
    expect((await audits(catalog.ITEM_AUDIT.updated)).at(-1)).toMatchObject({ actorId: site.id, targetId: "cloth_backpack_large", meta: { changedFields: ["container.w", "weightKg"] } });
  });

  it("refuses a stale save (optimistic lock) and records nothing", async () => {
    const { fields } = await fieldsOf("food_canned");
    const r = await prisma.$transaction((tx) => catalog.updateItem(tx, { actorId: site.id, id: "food_canned", expectedRev: 99, fields }));
    expect(r).toMatchObject({ ok: false, error: "stale", rev: 1 });
    expect(await prisma.itemRevision.count({ where: { itemId: "food_canned" } })).toBe(1);
  });

  it("publish is owner only", async () => {
    for (const as of [null, player.id, site.id, envAdmin.id]) await expectError(await publish(as), 403, "forbidden");
    await expectError(await publish(owner.id, { note: "x", extra: 1 }), 400, "invalid input");
  });

  it("publishes a new version; the server sees a new version, hash and ETag; heartbeat itemsVersion follows", async () => {
    const res = await publish(owner.id, { note: "bigger pack" });
    expect(res.status).toBe(200);
    const out = await res.json();
    expect(out).toMatchObject({ ok: true, version: v1 + 1, itemCount: 87 });
    const g = await getItems({ inm: etag1 });
    expect(g.status).toBe(200);
    expect(g.headers.get("etag")).not.toBe(etag1);
    const body = await g.json();
    expect(body.version).toBe(v1 + 1);
    expect(body.items.find((i: { id: string }) => i.id === "cloth_backpack_large")).toMatchObject({ weightKg: 1.75, container: { w: 5, h: 3 } });
    expect((await (await beat(B)).json()).itemsVersion).toBe(v1 + 1);
    expect((await audits(catalog.ITEM_AUDIT.published)).at(-1)).toMatchObject({ actorId: owner.id, meta: { version: v1 + 1, changedItems: ["cloth_backpack_large"] } });
    expect(await prisma.item.count({ where: { publishedRev: null } })).toBe(0);
    await expectError(await publish(owner.id), 409, "no_changes");
  });

  it("creates and disables items (netIndex appended), and blocks publishing an invalid catalog", async () => {
    const fields = ItemFields.parse({
      displayName: "Rain Poncho", description: "", category: "clothing", weightKg: 0.3, stackMax: 1, size: { w: 2, h: 2 }, handsOnly: false, durabilityMax: null,
      wearable: { slot: "body", insulationC: 1, waterproofing: 0.8, wetnessAbsorption: null, carryBonusKg: 0, slotBonus: 0 }, container: null, ammoType: null, grantsMod: null, effects: [],
    });
    const c = await prisma.$transaction((tx) => catalog.createItem(tx, { actorId: site.id, id: "cloth_poncho", fields }));
    expect(c).toMatchObject({ ok: true, item: { netIndex: 87, enabled: true } });
    expect(await prisma.$transaction((tx) => catalog.createItem(tx, { actorId: site.id, id: "cloth_poncho", fields }))).toMatchObject({ ok: false, error: "conflict" });
    const d = await prisma.$transaction((tx) => catalog.setItemEnabled(tx, { actorId: site.id, id: "food_jerky", enabled: false }));
    expect(d).toMatchObject({ ok: true, item: { enabled: false } });
    expect(await audits(catalog.ITEM_AUDIT.disabled)).toHaveLength(1);

    // Settings cap below the jackets' insulation -> publish refused with field-level errors, nothing published.
    const s = await prisma.$transaction((tx) => catalog.readSettings(tx));
    await prisma.$transaction((tx) => catalog.updateSettings(tx, { actorId: site.id, settings: { ...s.settings, maxClothingInsulationC: 2 }, expectedRev: s.rev }));
    const bad = await publish(owner.id);
    expect(bad.status).toBe(422);
    const err = await bad.json();
    expect(err.error).toBe("invalid_catalog");
    expect(err.errors.join("|")).toMatch(/cloth_jacket: insulationC above maxClothingInsulationC 2/);
    expect((await (await getItems()).json()).version).toBe(v1 + 1);
    const s2 = await prisma.$transaction((tx) => catalog.readSettings(tx));
    await prisma.$transaction((tx) => catalog.updateSettings(tx, { actorId: site.id, settings: { ...s2.settings, maxClothingInsulationC: 30 }, expectedRev: s2.rev }));

    const ok = await publish(owner.id, { note: "poncho" });
    expect(ok.status).toBe(200);
    const body = await (await getItems()).json();
    expect(body.version).toBe(v1 + 2);
    expect(body.items).toHaveLength(88);
    expect(body.items[87]).toMatchObject({ id: "cloth_poncho", netIndex: 87, wearable: { waterproofing: 0.8 } });
    expect(body.items.find((i: { id: string }) => i.id === "food_jerky").enabled).toBe(false);
  });
});

describe("rollback (owner only)", () => {
  it("refuses non-owners, bad bodies and unknown versions", async () => {
    for (const as of [null, player.id, site.id, envAdmin.id]) await expectError(await rollback(as, { version: v1 }), 403, "forbidden");
    await expectError(await rollback(owner.id, { version: "1" }), 400, "invalid input");
    await expectError(await rollback(owner.id, { version: 999999 }), 404, "not_found");
  });

  it("republishes an old version as a NEW version, keeps later items disabled, and resets the draft", async () => {
    const res = await rollback(owner.id, { version: v1, note: "back to seed" });
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ ok: true, version: v1 + 3, restoredFrom: v1 });
    const body = await (await getItems()).json();
    expect(body.version).toBe(v1 + 3);
    expect(body.items).toHaveLength(88);
    expect(body.items.find((i: { id: string }) => i.id === "cloth_backpack_large")).toMatchObject({ weightKg: 1.5, container: { w: 4, h: 3 } });
    expect(body.items.find((i: { id: string }) => i.id === "food_jerky").enabled).toBe(true);
    expect(body.items[87]).toMatchObject({ id: "cloth_poncho", enabled: false });

    const pack = await prisma.item.findUniqueOrThrow({ where: { id: "cloth_backpack_large" } });
    expect(pack).toMatchObject({ weightKg: 1.5, rev: 3, publishedRev: 3 });
    const last = await prisma.itemRevision.findFirstOrThrow({ where: { itemId: "cloth_backpack_large" }, orderBy: { rev: "desc" } });
    expect(last).toMatchObject({ action: "rollback", actorId: owner.id });
    expect((await audits(catalog.ITEM_AUDIT.rolledBack)).at(-1)).toMatchObject({ actorId: owner.id, meta: { version: v1 + 3, restoredFrom: v1 } });
    expect((await prisma.catalogVersion.findUniqueOrThrow({ where: { version: v1 + 3 } })).restoredFrom).toBe(v1);
    // Draft equals published now, so publishing again is a no-op; rolling back to the same content too.
    await expectError(await publish(owner.id), 409, "no_changes");
    await expectError(await rollback(owner.id, { version: v1 + 3 }), 409, "no_changes");
    // Older versions stay immutable.
    expect((await prisma.catalogVersion.findUniqueOrThrow({ where: { version: v1 + 1 } })).itemCount).toBe(87);
  });
});
