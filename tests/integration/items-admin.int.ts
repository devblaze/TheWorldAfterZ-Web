// Admin Items (PR 2): create/update/disable/enable routes, Save-and-publish (owner only), stale saves, game-rule locks,
// the per-user rate limit, the pinned catalog hash end to end, capability labels and the history read side.
// Real handlers against the Postgres at DATABASE_URL. The catalog is global, so this file empties it first.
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
const { SERVER_LIMITS } = await import("@/lib/servers");
const { ADMIN_ITEM_LIMITS, adminItemsKey } = await import("@/lib/rate-limit");
const catalog = await import("@/lib/items/catalog");
const { unusedOnline, listItems, itemWithHistory } = await import("@/lib/items/admin-view");
const { fromForm, revisionDiff, toForm } = await import("@/lib/items/form");
const seedRoute = await import("@/app/api/admin/items/seed/route");
const publishRoute = await import("@/app/api/admin/items/publish/route");
const createRoute = await import("@/app/api/admin/items/route");
const updateRoute = await import("@/app/api/admin/items/[id]/route");
const disableRoute = await import("@/app/api/admin/items/[id]/disable/route");
const enableRoute = await import("@/app/api/admin/items/[id]/enable/route");
const itemsRoute = await import("@/app/api/servers/[id]/items/route");

const BASE = process.env.AUTH_URL!;
const SEED_HASH = "d88460bd67fcb1aea4c801b01c0469af9817566657798467abe6e1dd7953253a";
const emails: string[] = [];
const serverIds: string[] = [];
type User = { id: string };

async function makeUser(label: string, role: "ADMIN" | "PLAYER" = "PLAYER"): Promise<User> {
  const email = mail(label);
  emails.push(email);
  return prisma.user.create({ data: { email, passwordHash: "x", role, emailVerifiedAt: new Date(Date.now() - 1000) }, select: { id: true } });
}
async function makeServer(extra: Record<string, unknown> = {}) {
  const secret = randomBytes(32).toString("base64url");
  const s = await prisma.officialServer.create({
    data: {
      name: `items-admin ${run} ${serverIds.length}`, region: "eu", host: "play.example.org", port: 7777, gameBuild: "0.59.1", buildFamily: `ia-${run}`, protocolVersion: 3,
      clientPlatforms: ["win-x64"], secretHash: sha256(secret), secretRotatedAt: new Date(), lastHeartbeatAt: new Date(), instanceNonce: "n".repeat(20), ...extra,
    },
  });
  serverIds.push(s.id);
  return { id: s.id, secret };
}
async function wipeCatalog() {
  await prisma.catalogVersion.deleteMany({});
  await prisma.item.deleteMany({});
  await prisma.catalogSettings.deleteMany({});
  await prisma.auditLog.deleteMany({ where: { action: { in: Object.values(catalog.ITEM_AUDIT) } } });
}

let owner: User, site: User, site2: User, player: User;
const users = () => [owner, site, site2, player].filter(Boolean);
const rateKeys = () => [
  ...users().flatMap((u) => [adminItemsKey("mutate", u.id), adminItemsKey("publish", u.id)]),
  ...serverIds.map((id) => `${SERVER_LIMITS.items.prefix}:${id}`),
];

beforeAll(async () => {
  await wipeCatalog();
  owner = await makeUser("owner", "ADMIN");
  site = await makeUser("site", "ADMIN");
  site2 = await makeUser("site2", "ADMIN");
  player = await makeUser("player");
  actor = owner.id;
  const r = await seedRoute.POST(req("/api/admin/items/seed", { confirm: "SEED" }));
  expect(r.status).toBe(200);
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
const req = (path: string, body?: unknown, raw?: string) =>
  new NextRequest(new URL(path, BASE), { method: "POST", headers: { "content-type": "application/json" }, body: raw ?? (body === undefined ? undefined : JSON.stringify(body)) });
const post = (h: Handler, path: string, as: string | null, body?: unknown, params: Record<string, string> = {}, raw?: string) => {
  actor = as;
  return (h as unknown as (r: Request, c: unknown) => Promise<Response>)(req(path, body, raw), { params: Promise.resolve(params) });
};
const create = (as: string | null, body: unknown) => post(createRoute.POST, "/api/admin/items", as, body);
const update = (as: string | null, id: string, body: unknown) => post(updateRoute.POST, `/api/admin/items/${id}`, as, body, { id });
const disable = (as: string | null, id: string) => post(disableRoute.POST, `/api/admin/items/${id}/disable`, as, undefined, { id });
const enable = (as: string | null, id: string) => post(enableRoute.POST, `/api/admin/items/${id}/enable`, as, undefined, { id });
const draftHash = () => prisma.$transaction(async (tx) => catalog.catalogHash(await catalog.draftPayload(tx)));
const publish = async (as: string | null, body: Record<string, unknown> = {}) => post(publishRoute.POST, "/api/admin/items/publish", as, { expectedDraftHash: await draftHash(), ...body });
const current = async (id: string) => {
  const r = await prisma.item.findUniqueOrThrow({ where: { id } });
  return { fields: catalog.fieldsOf(catalog.rowToItem(r)), rev: r.rev };
};
const expectError = async (res: Response, status: number, error: string) => {
  expect(res.status).toBe(status);
  const b = await res.json();
  expect(b.error).toBe(error);
  return b;
};
const rice = {
  displayName: "Rice Bag", description: "Dry rice.\nBoil first.", category: "food", weightKg: 1, stackMax: 5, size: { w: 1, h: 2 }, handsOnly: false,
  durabilityMax: null, ammoType: null, grantsMod: null, effects: [{ type: "food", amount: 40 }], wearable: null, container: null,
};
const getItems = async (s: { id: string; secret: string }) => {
  actor = null;
  return itemsRoute.GET(new NextRequest(new URL(`/api/servers/${s.id}/items`, BASE), { headers: { authorization: `TwazServer ${s.id}.${s.secret}` } }) as never, { params: Promise.resolve({ id: s.id }) } as never);
};

describe("pinned catalog hash, end to end", () => {
  it("the served hash of the imported seed equals the game's value at 51e23691 (TWAZ-112, PR #183)", async () => {
    const s = await makeServer();
    const body = await (await getItems(s)).json();
    expect(body.hash).toBe(SEED_HASH);
    expect(body.settings).toEqual({ barePockets: { w: 2, h: 2 }, maxClothingInsulationC: 30, baseCarryKg: 25, baseSlots: 18 });
    expect(body.items.find((i: { id: string }) => i.id === "cloth_nvg").description).not.toMatch(/^'/);
    expect(body.items.find((i: { id: string }) => i.id === "food_jerky").effects).toEqual([{ type: "food", amount: 20 }, { type: "water", amount: -5 }]);
  });
});

describe("access: site admins edit drafts, owners publish", () => {
  it("refuses anonymous users and players on every mutation route", async () => {
    for (const as of [null, player.id]) {
      await expectError(await create(as, { id: "food_x1", fields: rice }), 403, "forbidden");
      await expectError(await update(as, "food_canned", { expectedRev: 1, fields: (await current("food_canned")).fields }), 403, "forbidden");
      await expectError(await disable(as, "food_canned"), 403, "forbidden");
      await expectError(await enable(as, "food_canned"), 403, "forbidden");
    }
  });

  it("Save-and-publish is owner only: a site admin's publish:true is 403 and saves nothing", async () => {
    const { fields, rev } = await current("food_jerky");
    await expectError(await update(site.id, "food_jerky", { expectedRev: rev, fields: { ...fields, weightKg: 0.2 }, publish: true }), 403, "forbidden");
    expect((await current("food_jerky")).rev).toBe(rev);
    await expectError(await create(site.id, { id: "food_x2", fields: rice, publish: true }), 403, "forbidden");
    expect(await prisma.item.count({ where: { id: "food_x2" } })).toBe(0);
  });
});

describe("create", () => {
  it("creates a draft at netIndex max+1 (site admin), not visible to servers until published", async () => {
    const res = await create(site.id, { id: "food_rice_bag", fields: rice });
    expect(res.status).toBe(200);
    const b = await res.json();
    expect(b).toMatchObject({ ok: true, rev: 1, published: null, item: { id: "food_rice_bag", netIndex: 68, enabled: true, description: "Dry rice.\nBoil first." } });
    await expectError(await create(site.id, { id: "food_rice_bag", fields: rice }), 409, "conflict");
  });

  it("returns field-level issues for invalid input", async () => {
    const b = await expectError(await create(site.id, { id: "Bad Id", fields: { ...rice, stackMax: 1000, weightKg: "x", displayName: "x".repeat(49), effects: [{ type: "food", amount: 101 }] } }), 400, "invalid input");
    const paths = b.issues.map((i: { path: string }) => i.path);
    expect(paths).toEqual(expect.arrayContaining(["id", "fields.stackMax", "fields.weightKg", "fields.displayName", "fields.effects.0.amount"]));
    await expectError(await post(createRoute.POST, "/api/admin/items", site.id, undefined, {}, "{not json"), 400, "invalid input");
  });

  it("refuses new weapons and a non-zero legacy slotBonus (422 locked, marked on the field)", async () => {
    const pistol = (await current("weapon_pistol")).fields;
    const w = await expectError(await create(site.id, { id: "weapon_new", fields: pistol }), 422, "locked");
    expect(w.issues).toEqual([{ path: "fields.category", message: expect.any(String) }]);
    const coat = { ...rice, category: "clothing", effects: [], wearable: { slot: "body", insulationC: 2, waterproofing: null, wetnessAbsorption: 3, carryBonusKg: 0, slotBonus: 2 } };
    expect((await expectError(await create(site.id, { id: "cloth_coat2", fields: coat }), 422, "locked")).fields).toEqual(["wearable.slotBonus"]);
    // wetnessAbsorption >= 0 is accepted (reserved, ignored by the game in v1).
    expect((await create(site.id, { id: "cloth_coat2", fields: { ...coat, wearable: { ...coat.wearable, slotBonus: 0 } } })).status).toBe(200);
  });
});

describe("update", () => {
  it("saves a draft and answers 409 stale with the current version for an old expectedRev", async () => {
    const { fields, rev } = await current("food_canned");
    const ok = await update(site.id, "food_canned", { expectedRev: rev, fields: { ...fields, weightKg: 0.55 } });
    expect(ok.status).toBe(200);
    expect(await ok.json()).toMatchObject({ ok: true, rev: rev + 1, changed: ["weightKg"], published: null });
    // site2 still holds the old rev.
    const stale = await expectError(await update(site2.id, "food_canned", { expectedRev: rev, fields: { ...fields, stackMax: 3 } }), 409, "stale");
    expect(stale).toMatchObject({ rev: rev + 1, current: { id: "food_canned", weightKg: 0.55 } });
    expect((await current("food_canned")).fields.stackMax).toBe(fields.stackMax);
    // An unchanged save is a no-op (no new rev).
    expect(await (await update(site.id, "food_canned", { expectedRev: rev + 1, fields: { ...fields, weightKg: 0.55 } })).json()).toMatchObject({ rev: rev + 1, changed: [] });
    await expectError(await update(site.id, "no_such_item", { expectedRev: 1, fields }), 404, "not_found");
  });

  it("weapons: size, weight, stack, durability and ammoType save; anything else is 422 locked", async () => {
    const { fields, rev } = await current("weapon_rifle_hunting");
    const ok = await update(site.id, "weapon_rifle_hunting", { expectedRev: rev, fields: { ...fields, weightKg: 4.2, durabilityMax: 800, size: { w: 5, h: 1 } } });
    expect(ok.status).toBe(200);
    const b = await expectError(await update(site.id, "weapon_rifle_hunting", { expectedRev: rev + 1, fields: { ...fields, weightKg: 4.2, durabilityMax: 800, size: { w: 5, h: 1 }, category: "tool", displayName: "Stick" } }), 422, "locked");
    expect(b.fields).toEqual(expect.arrayContaining(["category", "displayName"]));
    expect(b.issues.map((i: { path: string }) => i.path)).toEqual(expect.arrayContaining(["fields.category", "fields.displayName"]));
    expect((await current("weapon_rifle_hunting")).rev).toBe(rev + 1);
  });

  it("hydration: -5 / +10 save as the water effect, empty or 0 omits it, 0 / 101 / -101 are 400 and change nothing", async () => {
    const water = async (id: string) => (await current(id)).fields.effects.find((e) => e.type === "water");
    const { fields, rev } = await current("med_painkillers");
    const save = (hydration: string, r: number) => update(site.id, "med_painkillers", { expectedRev: r, fields: fromForm({ ...toForm(fields), hydration }) });
    expect((await save("-5", rev)).status).toBe(200);
    expect(await water("med_painkillers")).toEqual({ type: "water", amount: -5 });
    expect((await save("10", rev + 1)).status).toBe(200);
    expect((await current("med_painkillers")).fields.effects).toEqual([{ type: "water", amount: 10 }, { type: "heal", amount: 8 }]);
    for (const amount of [0, 101, -101]) {
      const b = await expectError(await update(site.id, "med_painkillers", { expectedRev: rev + 2, fields: { ...fields, effects: [...fields.effects, { type: "water", amount }] } }), 400, "invalid input");
      expect(b.issues.map((i: { path: string }) => i.path)).toContain(`fields.effects.${fields.effects.length}.amount`);
    }
    expect((await current("med_painkillers")).rev).toBe(rev + 2);
    expect(await water("med_painkillers")).toEqual({ type: "water", amount: 10 });
    expect((await save("0", rev + 2)).status).toBe(200);
    expect(await water("med_painkillers")).toBeUndefined();
    expect(await (await save("", rev + 3)).json()).toMatchObject({ rev: rev + 3, changed: [] });
    const meat = await current("food_meat_raw");
    expect(meat.fields.effects).toEqual([{ type: "food", amount: 25 }, { type: "water", amount: 4 }]);
    expect((await update(site.id, "food_meat_raw", { expectedRev: meat.rev, fields: fromForm({ ...toForm(meat.fields), hydration: "" }) })).status).toBe(200);
    expect((await current("food_meat_raw")).fields.effects).toEqual([{ type: "food", amount: 25 }]);
    expect((await update(site.id, "food_meat_raw", { expectedRev: meat.rev + 1, fields: fromForm({ ...toForm(meat.fields), hydration: "4" }) })).status).toBe(200);
    expect((await current("food_meat_raw")).fields.effects).toEqual([{ type: "food", amount: 25 }, { type: "water", amount: 4 }]);
  });

  it("wearable.slotBonus is read-only", async () => {
    const id = (await prisma.item.findFirstOrThrow({ where: { wearable: { path: ["slotBonus"], gt: 0 } } })).id;
    const { fields, rev } = await current(id);
    const b = await expectError(await update(site.id, id, { expectedRev: rev, fields: { ...fields, wearable: { ...fields.wearable!, slotBonus: fields.wearable!.slotBonus + 1 } } }), 422, "locked");
    expect(b.fields).toEqual(["wearable.slotBonus"]);
  });

  it("settings.baseSlots is read-only", async () => {
    const s = await prisma.$transaction((tx) => catalog.readSettings(tx));
    const r = await prisma.$transaction((tx) => catalog.updateSettings(tx, { actorId: site.id, settings: { ...s.settings, baseSlots: 20 }, expectedRev: s.rev }));
    expect(r).toMatchObject({ ok: false, error: "locked", fields: ["settings.baseSlots"] });
  });
});

describe("Save-and-publish (owner)", () => {
  it("saves and publishes in one transaction; servers see the new version", async () => {
    const s = await makeServer();
    const before = await (await getItems(s)).json();
    const { fields, rev } = await current("food_jerky");
    const res = await update(owner.id, "food_jerky", { expectedRev: rev, fields: { ...fields, weightKg: 0.21 }, publish: true, note: "lighter jerky" });
    expect(res.status).toBe(200);
    const b = await res.json();
    expect(b).toMatchObject({ ok: true, rev: rev + 1, published: { ok: true, version: before.version + 1 } });
    const after = await (await getItems(s)).json();
    expect(after.version).toBe(before.version + 1);
    expect(after.items.find((i: { id: string }) => i.id === "food_jerky").weightKg).toBe(0.21);
    expect(after.items.find((i: { id: string }) => i.id === "food_rice_bag")).toMatchObject({ netIndex: 68 }); // pending drafts ride along
    expect((await prisma.$queryRaw<{ n: bigint }[]>`SELECT count(*) AS n FROM "Item" WHERE "publishedRev" IS DISTINCT FROM "rev"`)[0].n).toBe(BigInt(0));
  });

  it("an edit that breaks a publish check (battery durability) saves nothing and answers 422 with the reason", async () => {
    const { fields, rev } = await current("tool_flashlight_tactical");
    const b = await expectError(await update(owner.id, "tool_flashlight_tactical", { expectedRev: rev, fields: { ...fields, durabilityMax: 900 }, publish: true }), 422, "invalid_catalog");
    expect(b.errors.join("|")).toMatch(/tool_flashlight_tactical: durabilityMax must stay 1000/);
    expect((await current("tool_flashlight_tactical")).rev).toBe(rev);
    // As a plain draft it saves, and the next publish is blocked until fixed.
    expect((await update(site.id, "tool_flashlight_tactical", { expectedRev: rev, fields: { ...fields, durabilityMax: 900 } })).status).toBe(200);
    expect((await expectError(await publish(owner.id), 422, "invalid_catalog")).errors.join()).toMatch(/durabilityMax must stay 1000/);
    expect((await update(site.id, "tool_flashlight_tactical", { expectedRev: rev + 1, fields })).status).toBe(200);
  });
});

describe("disable / enable", () => {
  it("toggles as draft revisions with audit entries", async () => {
    const d = await disable(site.id, "food_canned_large");
    expect(d.status).toBe(200);
    expect(await d.json()).toMatchObject({ ok: true, item: { enabled: false } });
    expect((await enable(site.id, "food_canned_large")).status).toBe(200);
    const actions = (await prisma.itemRevision.findMany({ where: { itemId: "food_canned_large" }, orderBy: { rev: "asc" } })).map((r) => r.action);
    expect(actions).toEqual(["seed", "disable", "enable"]);
    expect(await prisma.auditLog.count({ where: { action: { in: [catalog.ITEM_AUDIT.disabled, catalog.ITEM_AUDIT.enabled] }, targetId: "food_canned_large", actorId: site.id } })).toBe(2);
    await expectError(await disable(site.id, "missing_item"), 404, "not_found");
  });
});

describe("per-user rate limit on admin item routes", () => {
  // The limiter uses fixed 60 s windows; freeze Date 30 s into the current minute so the run can't straddle a reset.
  // Only Date is faked, so Prisma and async I/O keep real timers.
  const inOneWindow = async (body: () => Promise<void>) => {
    const now = Date.now();
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(now - (now % 60_000) + 30_000);
    try {
      await body();
    } finally {
      vi.useRealTimers();
    }
  };

  it(`allows ${ADMIN_ITEM_LIMITS.mutate.account} mutations a minute per user, then 429 with Retry-After; other users are unaffected`, () => inOneWindow(async () => {
    for (let i = 0; i < ADMIN_ITEM_LIMITS.mutate.account; i++) {
      // Invalid bodies count too (the gate runs before validation).
      expect((await create(site.id, { id: "x" })).status).toBe(400);
    }
    const res = await create(site.id, { id: "food_x3", fields: rice });
    await expectError(res, 429, "rate_limited");
    expect(Number(res.headers.get("retry-after"))).toBeGreaterThan(0);
    await expectError(await disable(site.id, "food_canned"), 429, "rate_limited");
    expect(await prisma.item.count({ where: { id: "food_x3" } })).toBe(0);
    expect((await disable(site2.id, "food_rice_bag")).status).toBe(200);
  }));

  it(`allows ${ADMIN_ITEM_LIMITS.publish.account} publishes a minute per owner (publish, Save-and-publish)`, () => inOneWindow(async () => {
    for (let i = 0; i < ADMIN_ITEM_LIMITS.publish.account; i++) expect([200, 409]).toContain((await publish(owner.id)).status);
    await expectError(await publish(owner.id), 429, "rate_limited");
    const { fields, rev } = await current("food_canned");
    await expectError(await update(owner.id, "food_canned", { expectedRev: rev, fields, publish: true }), 429, "rate_limited");
    // Plain draft saves still have room in the mutate bucket.
    expect((await update(owner.id, "food_canned", { expectedRev: rev, fields })).status).toBe(200);
  }));
});

describe("read side: capability labels, list and history", () => {
  it("labels the optional fields until an ONLINE server reports the capability", async () => {
    await prisma.officialServer.updateMany({ where: { id: { in: serverIds } }, data: { capabilities: [] } });
    expect((await unusedOnline()).unused).toEqual(["wearable.waterproofing", "wearable.wetnessAbsorption", "container.maxWeightKg"]);
    await makeServer({ capabilities: ["items.container_max_weight"], lastHeartbeatAt: new Date(Date.now() - 10 * 60_000) }); // offline
    expect((await unusedOnline()).unused).toContain("container.maxWeightKg");
    await makeServer({ capabilities: ["items.v1", "items.waterproofing"] });
    expect((await unusedOnline()).unused).toEqual(["wearable.wetnessAbsorption", "container.maxWeightKg"]);
    await makeServer({ capabilities: ["items.wetness_absorption"], status: "DISABLED" });
    expect((await unusedOnline()).unused).toContain("wearable.wetnessAbsorption");
  });

  it("lists items with pending flags and shows per-revision diffs", async () => {
    const { items, latest } = await listItems();
    expect(items).toHaveLength(70);
    expect(latest?.version).toBeGreaterThan(1);
    expect(items.find((i) => i.id === "food_canned")?.pending).toBe(false); // last saved unchanged (no-op) after a publish
    expect(items.filter((i) => i.pending).map((i) => i.id)).toEqual([]);
    expect((await disable(site.id, "food_jerky")).status).toBe(200);
    expect((await listItems()).items.filter((i) => i.pending).map((i) => i.id)).toEqual(["food_jerky"]);
    const h = await itemWithHistory("food_canned");
    expect(h?.revisions[0].rev).toBe(h?.item.rev);
    const upd = h!.revisions.find((r) => r.changedFields.includes("weightKg"))!;
    expect(revisionDiff(upd.before, upd.after, upd.changedFields)).toEqual([{ path: "weightKg", before: expect.any(String), after: "0.55" }]);
    expect(await itemWithHistory("nope_nope")).toBeNull();
  });
});
