// Publish UI read side and confirm guards (PR 3): publish preview (diff + checks), expectedDraftHash, versions list,
// per-version view and diff, rollback with expectedLatest, servers behind, and the seed import from an empty catalog.
import { randomBytes } from "node:crypto";
import { NextRequest } from "next/server";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

process.env.AUTH_URL ??= "http://localhost:3000";
process.env.AUTH_SECRET ??= randomBytes(32).toString("hex");
process.env.AUTH_TRUST_HOST ??= "true";
const run = randomBytes(4).toString("hex");
const mail = (label: string) => `${label}-${run}@example.test`;
const savedEnv = { admin: process.env.ADMIN_EMAILS, owner: process.env.OWNER_EMAILS };
process.env.OWNER_EMAILS = mail("owner");
process.env.ADMIN_EMAILS = mail("owner");

let actor: string | null = null;
vi.mock("@/auth", () => ({ auth: async () => (actor ? { user: { id: actor }, issuedPwdAt: 0 } : null) }));

const { prisma } = await import("@/lib/db");
const { sha256 } = await import("@/lib/crypto");
const { adminItemsKey } = await import("@/lib/rate-limit");
const catalog = await import("@/lib/items/catalog");
const view = await import("@/lib/items/admin-view");
const seedRoute = await import("@/app/api/admin/items/seed/route");
const publishRoute = await import("@/app/api/admin/items/publish/route");
const rollbackRoute = await import("@/app/api/admin/items/rollback/route");

const BASE = process.env.AUTH_URL!;
const emails: string[] = [];
const serverIds: string[] = [];
let owner: { id: string }, site: { id: string };
let v1 = 0; // versions are an autoincrement that survives deletes, so tests use offsets from the seed version

async function makeUser(label: string) {
  const email = mail(label);
  emails.push(email);
  return prisma.user.create({ data: { email, passwordHash: "x", role: "ADMIN", emailVerifiedAt: new Date(Date.now() - 1000) }, select: { id: true } });
}
async function makeServer(extra: Record<string, unknown> = {}) {
  const s = await prisma.officialServer.create({
    data: {
      name: `pub ${run} ${serverIds.length}`, region: "eu", host: "play.example.org", port: 7777, gameBuild: "0.59.1", buildFamily: `pub-${run}`, protocolVersion: 3,
      clientPlatforms: ["win-x64"], secretHash: sha256(randomBytes(16).toString("hex")), secretRotatedAt: new Date(), lastHeartbeatAt: new Date(), ...extra,
    },
  });
  serverIds.push(s.id);
  return s.id;
}
async function wipeCatalog() {
  await prisma.catalogVersion.deleteMany({});
  await prisma.item.deleteMany({});
  await prisma.catalogSettings.deleteMany({});
  await prisma.auditLog.deleteMany({ where: { action: { in: Object.values(catalog.ITEM_AUDIT) } } });
}
const rateKeys = () => [owner, site].filter(Boolean).flatMap((u) => [adminItemsKey("mutate", u.id), adminItemsKey("publish", u.id)]);

beforeAll(async () => {
  await wipeCatalog();
  // Only this file's servers exist as ACTIVE during it, so the "servers behind" view is deterministic.
  owner = await makeUser("owner");
  site = await makeUser("site");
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

const post = (h: (r: Request) => Promise<Response>, path: string, as: string | null, body?: unknown) => {
  actor = as;
  return h(new NextRequest(new URL(path, BASE), { method: "POST", headers: { "content-type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body) }));
};
// The confirm fields are REQUIRED by the routes; the helpers fill them from the current state unless the test overrides them.
const draftHash = () => prisma.$transaction(async (tx) => catalog.catalogHash(await catalog.draftPayload(tx)));
const liveVersion = () => prisma.$transaction((tx) => catalog.latestVersionNumber(tx));
const publish = async (as: string | null, body: Record<string, unknown> = {}) => post(publishRoute.POST, "/api/admin/items/publish", as, { expectedDraftHash: await draftHash(), ...body });
const rollback = async (as: string | null, body: Record<string, unknown>) => post(rollbackRoute.POST, "/api/admin/items/rollback", as, { confirmVersion: body.version, expectedLatest: await liveVersion(), ...body });
const edit = async (id: string, patch: Record<string, unknown>) => {
  const r = await prisma.item.findUniqueOrThrow({ where: { id } });
  const fields = { ...catalog.fieldsOf(catalog.rowToItem(r)), ...patch } as never;
  return prisma.$transaction((tx) => catalog.updateItem(tx, { actorId: site.id, id, expectedRev: r.rev, fields }));
};

describe("empty catalog", () => {
  it("the preview blocks publishing and shows nothing live; versions are empty", async () => {
    const p = await view.publishPreview();
    expect(p).toMatchObject({ itemCount: 0, latest: null, upToDate: false });
    expect(p.check.errors.join()).toMatch(/empty/);
    expect(await view.listVersions()).toEqual([]);
  });

  it("the seed button's route is owner only, then imports version 1", async () => {
    const s = await post(seedRoute.POST as never, "/api/admin/items/seed", site.id, { confirm: "SEED" });
    expect(s.status).toBe(403);
    const ok = await post(seedRoute.POST as never, "/api/admin/items/seed", owner.id, { confirm: "SEED" });
    expect(ok.status).toBe(200);
    const [v] = await view.listVersions();
    v1 = v.version;
    expect(v).toMatchObject({ itemCount: 87, publisher: mail("owner"), restoredFrom: null });
    expect(v.hash).toBe("062356206817d4b8e924a4e15898dd2ae9505a94e2f4639ec97650204355f9cb"); // game d19e76b92 (Gitea PR #7)
  });
});

describe("publish preview and confirm", () => {
  it("is up to date right after the seed", async () => {
    const p = await view.publishPreview();
    expect(p.upToDate).toBe(true);
    expect(p.diff.total).toBe(0);
    expect(p.draftHash).toBe(p.latest!.hash);
  });

  it("shows the draft diff and the publish-gate errors before confirming", async () => {
    await edit("food_canned", { weightKg: 0.55 });
    await edit("cloth_nvg", { durabilityMax: 900 });
    const p = await view.publishPreview();
    expect(p.upToDate).toBe(false);
    expect(p.diff.changed.map((c) => [c.id, c.fields])).toEqual(expect.arrayContaining([["food_canned", ["weightKg"]], ["cloth_nvg", ["durabilityMax"]]]));
    expect(p.check.errors.join()).toMatch(/cloth_nvg: durabilityMax must stay 1000/);
    await edit("cloth_nvg", { durabilityMax: 1000 });
    expect((await view.publishPreview()).check.errors).toEqual([]);
  });

  it("refuses a publish whose previewed draft hash is stale (409 draft_changed), then publishes the confirmed one", async () => {
    const p = await view.publishPreview();
    await edit("food_jerky", { stackMax: 7 });
    const stale = await publish(owner.id, { expectedDraftHash: p.draftHash });
    expect(stale.status).toBe(409);
    expect((await stale.json()).error).toBe("draft_changed");
    expect((await view.listVersions())).toHaveLength(1);
    const fresh = await view.publishPreview();
    const ok = await publish(owner.id, { expectedDraftHash: fresh.draftHash, note: "canned + jerky" });
    expect(ok.status).toBe(200);
    expect(await ok.json()).toMatchObject({ version: v1 + 1, hash: fresh.draftHash });
    expect((await publish(owner.id, { expectedDraftHash: "zz" })).status).toBe(400);
    expect((await publish(site.id, { expectedDraftHash: fresh.draftHash })).status).toBe(403);
  });
});

describe("versions and per-version view", () => {
  it("lists versions newest first with hash, time, publisher, item count and note", async () => {
    const vs = await view.listVersions();
    expect(vs.map((v) => v.version)).toEqual([v1 + 1, v1]);
    expect(vs[0]).toMatchObject({ itemCount: 87, publisher: mail("owner"), note: "canned + jerky" });
    expect(vs[0].publishedAt).toBeInstanceOf(Date);
  });

  it("diffs a version against the previous one (or a chosen one) and previews a rollback against live", async () => {
    const v2 = await view.versionView(v1 + 1);
    expect(v2!.against).toBe(v1);
    expect(v2!.diff.changed.map((c) => c.id).sort()).toEqual(["food_canned", "food_jerky"]);
    expect(v2!.rollbackDiff).toBeNull(); // live
    const first = await view.versionView(v1);
    expect(first!.against).toBeNull();
    expect(first!.diff.added).toHaveLength(87);
    expect(first!.rollbackDiff!.changed.map((c) => c.id).sort()).toEqual(["food_canned", "food_jerky"]);
    expect((await view.versionView(v1, v1 + 1))!.diff.changed).toHaveLength(2);
    expect(await view.versionView(v1 + 99)).toBeNull();
  });
});

describe("rollback confirm", () => {
  it("refuses when a publish happened since the dialog loaded (409 version_changed)", async () => {
    const r = await rollback(owner.id, { version: v1, expectedLatest: v1 });
    expect(r.status).toBe(409);
    expect((await r.json()).error).toBe("version_changed");
    expect(await view.listVersions()).toHaveLength(2);
  });

  it("rolls back with the right expectedLatest and the preview matched the result", async () => {
    const before = (await view.versionView(v1))!.rollbackDiff!;
    const r = await rollback(owner.id, { version: v1, expectedLatest: v1 + 1, note: "undo" });
    expect(r.status).toBe(200);
    expect(await r.json()).toMatchObject({ version: v1 + 2, restoredFrom: v1 });
    const v3 = await view.versionView(v1 + 2);
    expect(v3!.diff.changed.map((c) => c.id).sort()).toEqual(before.changed.map((c) => c.id).sort());
    expect(v3!.version.restoredFrom).toBe(v1);
    expect((await view.publishPreview()).upToDate).toBe(true);
  });
});

describe("servers behind", () => {
  it("marks ACTIVE servers below the live version, with online state and catalog support", async () => {
    const upToDate = await makeServer({ itemsVersionApplied: v1 + 2, capabilities: ["items.v1"] });
    const behind = await makeServer({ itemsVersionApplied: v1 + 1, capabilities: ["items.v1"], lastHeartbeatAt: new Date(Date.now() - 3600e3) });
    const baked = await makeServer({ itemsVersionApplied: null });
    const disabled = await makeServer({ status: "DISABLED", itemsVersionApplied: v1 });
    const rows = (await view.serverItemsStatus(v1 + 2)).filter((s) => serverIds.includes(s.id));
    const by = new Map(rows.map((r) => [r.id, r]));
    expect(by.get(upToDate)).toMatchObject({ behind: false, online: true, applied: v1 + 2, catalogCapable: true });
    expect(by.get(behind)).toMatchObject({ behind: true, online: false, applied: v1 + 1 });
    expect(by.get(baked)).toMatchObject({ behind: true, applied: null, catalogCapable: false });
    expect(by.has(disabled)).toBe(false);
    expect((await view.serverItemsStatus(0)).every((s) => !s.behind)).toBe(true);
  });
});

describe("typed confirms are enforced on the server", () => {
  const raw = (h: (r: Request) => Promise<Response>, path: string, as: string | null, body: unknown) => post(h, path, as, body);
  const expect400 = async (res: Response) => {
    expect(res.status).toBe(400);
    expect((await res.json()).error).toBe("invalid input");
  };

  it("rollback needs confirmVersion equal to the target and the expected live version, else 400 and nothing changes", async () => {
    const before = await view.listVersions();
    const live = await liveVersion();
    const target = before[before.length - 1].version;
    const path = "/api/admin/items/rollback";
    await expect400(await raw(rollbackRoute.POST, path, owner.id, { version: target, expectedLatest: live }));
    await expect400(await raw(rollbackRoute.POST, path, owner.id, { version: target, confirmVersion: target + 1, expectedLatest: live }));
    await expect400(await raw(rollbackRoute.POST, path, owner.id, { version: target, confirmVersion: String(target), expectedLatest: live }));
    await expect400(await raw(rollbackRoute.POST, path, owner.id, { version: target, confirmVersion: target }));
    await expect400(await raw(rollbackRoute.POST, path, owner.id, {}));
    expect(await view.listVersions()).toHaveLength(before.length);
    // Non-owners still get 403 before any body check.
    expect((await raw(rollbackRoute.POST, path, site.id, {})).status).toBe(403);
  });

  it("publish needs expectedDraftHash, else 400 and nothing is published", async () => {
    await edit("food_jerky", { stackMax: 9 });
    const before = await view.listVersions();
    await expect400(await raw(publishRoute.POST, "/api/admin/items/publish", owner.id, {}));
    await expect400(await raw(publishRoute.POST, "/api/admin/items/publish", owner.id, { note: "no hash" }));
    expect(await view.listVersions()).toHaveLength(before.length);
    expect((await publish(owner.id)).status).toBe(200);
  });

  it("the seed needs the body confirm SEED, else 400 and nothing is imported", async () => {
    await wipeCatalog();
    const path = "/api/admin/items/seed";
    await expect400(await raw(seedRoute.POST as never, path, owner.id, undefined));
    await expect400(await raw(seedRoute.POST as never, path, owner.id, {}));
    await expect400(await raw(seedRoute.POST as never, path, owner.id, { confirm: "seed" }));
    await expect400(await raw(seedRoute.POST as never, path, owner.id, { confirm: "SEED", extra: 1 }));
    expect(await prisma.item.count()).toBe(0);
    expect((await raw(seedRoute.POST as never, path, site.id, {})).status).toBe(403);
    expect((await raw(seedRoute.POST as never, path, owner.id, { confirm: "SEED" })).status).toBe(200);
    expect(await prisma.item.count()).toBe(87);
  });
});

describe("hydration publish checks", () => {
  it("a draft whose water amount is 0 or out of range cannot be published; the seed's hydration publishes as is", async () => {
    const [live] = await view.listVersions();
    expect(live.hash).toBe("062356206817d4b8e924a4e15898dd2ae9505a94e2f4639ec97650204355f9cb");
    for (const amount of [0, 101, -101]) {
      await edit("food_jerky", { effects: [{ type: "food", amount: 20 }, { type: "water", amount }] });
      expect((await view.publishPreview()).check.errors.join()).toMatch(/food_jerky: effects\.1\.amount/);
      const r = await publish(owner.id);
      expect(r.status).toBe(422);
      expect((await r.json()).error).toBe("invalid_catalog");
    }
    expect(await view.listVersions()).toHaveLength(1);
    await edit("food_jerky", { effects: [{ type: "food", amount: 20 }, { type: "water", amount: -5 }] });
    expect(await view.publishPreview()).toMatchObject({ upToDate: true, check: { errors: [] } });
  });
});
