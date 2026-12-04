import { Prisma, type Item } from "@prisma/client";
import { sha256 } from "@/lib/crypto";
import {
  canonicalCatalogJson, CatalogItem, CatalogSettings, changedFields, checkCatalog, createViolations, EMPTY_SETTINGS, ITEM_ID, ITEM_LIMITS, ItemFields,
  lockedChanges, SCHEMA_VERSION,
  type CatalogPayload,
} from "./schema";

type Db = Prisma.TransactionClient;

export const ITEM_AUDIT = {
  created: "ITEM_CREATED",
  updated: "ITEM_UPDATED",
  disabled: "ITEM_DISABLED",
  enabled: "ITEM_ENABLED",
  settingsUpdated: "CATALOG_SETTINGS_UPDATED",
  published: "CATALOG_PUBLISHED",
  rolledBack: "CATALOG_ROLLED_BACK",
  seeded: "CATALOG_SEEDED",
} as const;

export type CatalogFail =
  | { ok: false; error: "not_found" | "conflict" | "stale" | "no_changes" | "empty_catalog" | "catalog_not_empty" | "incompatible_schema" | "catalog_full" | "draft_changed" | "version_changed" }
  | { ok: false; error: "locked"; fields: string[] }
  | { ok: false; error: "invalid_catalog"; errors: string[]; warnings: string[] };
const fail = <E extends Exclude<CatalogFail["error"], "invalid_catalog" | "locked">>(error: E) => ({ ok: false as const, error });

/** Serializes every catalog write (netIndex allocation, publish, rollback, seed) across connections. */
export async function lockCatalog(tx: Db) {
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext('twaz:item-catalog'))`;
}

const json = (v: unknown) => (v === null ? Prisma.DbNull : (v as Prisma.InputJsonValue));
const audit = (tx: Db, action: string, actorId: string | null, targetId: string | null, meta: Prisma.InputJsonObject) =>
  tx.auditLog.create({ data: { actorId, action, targetId, meta } });

/** The contract object of a stored row (the row was validated on write). */
export function rowToItem(r: Item): CatalogItem {
  return {
    id: r.id, netIndex: r.netIndex, enabled: r.enabled, displayName: r.displayName, description: r.description,
    category: r.category as CatalogItem["category"], weightKg: r.weightKg, stackMax: r.stackMax, size: { w: r.sizeW, h: r.sizeH },
    handsOnly: r.handsOnly, durabilityMax: r.durabilityMax,
    wearable: (r.wearable ?? null) as CatalogItem["wearable"], container: (r.container ?? null) as CatalogItem["container"],
    ammoType: r.ammoType, grantsMod: r.grantsMod as CatalogItem["grantsMod"], effects: (r.effects ?? []) as CatalogItem["effects"],
  };
}

function rowData(f: ItemFields) {
  return {
    displayName: f.displayName, description: f.description, category: f.category, weightKg: f.weightKg, stackMax: f.stackMax,
    sizeW: f.size.w, sizeH: f.size.h, handsOnly: f.handsOnly, durabilityMax: f.durabilityMax, ammoType: f.ammoType, grantsMod: f.grantsMod,
    wearable: json(f.wearable), container: json(f.container), effects: f.effects as Prisma.InputJsonValue,
  };
}

/** The editable fields of a contract item (drops id, netIndex and enabled). */
export function fieldsOf(it: CatalogItem): ItemFields {
  const { displayName, description, category, weightKg, stackMax, size, handsOnly, durabilityMax, wearable, container, ammoType, grantsMod, effects } = it;
  return { displayName, description, category, weightKg, stackMax, size, handsOnly, durabilityMax, wearable, container, ammoType, grantsMod, effects };
}
const same = (a: unknown, b: unknown) => canonicalCatalogJson(a) === canonicalCatalogJson(b);

/** Contract hash: sha256 hex of canonicalCatalogJson({schemaVersion, settings, items}); version and publishedAt are outside it. */
export const catalogHash = (p: CatalogPayload) =>
  sha256(canonicalCatalogJson({ schemaVersion: p.schemaVersion, settings: p.settings, items: [...p.items].sort((a, b) => a.netIndex - b.netIndex) }));

async function lockItem(tx: Db, id: string) {
  const rows = await tx.$queryRaw<{ id: string }[]>`SELECT "id" FROM "Item" WHERE "id" = ${id} FOR UPDATE`;
  return rows.length ? tx.item.findUnique({ where: { id } }) : null;
}

async function revise(tx: Db, o: { item: CatalogItem; rev: number; action: string; before: CatalogItem | null; actorId: string | null }) {
  const fields = changedFields(o.before as Record<string, unknown> | null, o.item as unknown as Record<string, unknown>);
  await tx.itemRevision.create({
    data: { itemId: o.item.id, rev: o.rev, action: o.action, before: json(o.before), after: o.item as unknown as Prisma.InputJsonValue, changedFields: fields, actorId: o.actorId },
  });
  return fields;
}

// ---- Draft edits (site admins) ----

export async function createItem(tx: Db, o: { actorId: string; id: string; enabled?: boolean; fields: ItemFields }) {
  if (!ITEM_ID.test(o.id)) return fail("not_found");
  await lockCatalog(tx);
  const bad = createViolations(o.fields);
  if (bad.length) return { ok: false as const, error: "locked" as const, fields: bad };
  if (await tx.item.findUnique({ where: { id: o.id }, select: { id: true } })) return fail("conflict");
  // netIndex is append-only: max+1 (contiguous 0..N-1 because rows are never deleted), at most 32766 (int16, -1 = empty).
  const max = await tx.item.aggregate({ _max: { netIndex: true } });
  const netIndex = (max._max.netIndex ?? -1) + 1;
  if (netIndex > ITEM_LIMITS.netIndexMax) return fail("catalog_full");
  const row = await tx.item.create({ data: { id: o.id, netIndex, enabled: o.enabled ?? true, ...rowData(o.fields), createdById: o.actorId, updatedById: o.actorId } });
  const item = rowToItem(row);
  await revise(tx, { item, rev: 1, action: "create", before: null, actorId: o.actorId });
  await audit(tx, ITEM_AUDIT.created, o.actorId, o.id, { rev: 1, netIndex });
  return { ok: true as const, item, rev: 1 };
}

export async function updateItem(tx: Db, o: { actorId: string; id: string; expectedRev: number; fields: ItemFields }) {
  if (!ITEM_ID.test(o.id)) return fail("not_found");
  const row = await lockItem(tx, o.id);
  if (!row) return fail("not_found");
  if (row.rev !== o.expectedRev) return { ...fail("stale"), current: rowToItem(row), rev: row.rev };
  const before = rowToItem(row);
  const next: CatalogItem = { ...before, ...o.fields };
  const locked = lockedChanges(before, o.fields);
  if (locked.length) return { ok: false as const, error: "locked" as const, fields: locked };
  if (same(before, next)) return { ok: true as const, item: before, rev: row.rev, changed: [] as string[] };
  const rev = row.rev + 1;
  const updated = await tx.item.update({ where: { id: o.id }, data: { ...rowData(o.fields), rev, updatedById: o.actorId } });
  const item = rowToItem(updated);
  const changed = await revise(tx, { item, rev, action: "update", before, actorId: o.actorId });
  await audit(tx, ITEM_AUDIT.updated, o.actorId, o.id, { rev, changedFields: changed });
  return { ok: true as const, item, rev, changed };
}

export async function setItemEnabled(tx: Db, o: { actorId: string; id: string; enabled: boolean }) {
  if (!ITEM_ID.test(o.id)) return fail("not_found");
  const row = await lockItem(tx, o.id);
  if (!row) return fail("not_found");
  if (row.enabled === o.enabled) return { ok: true as const, item: rowToItem(row), rev: row.rev };
  const before = rowToItem(row);
  const rev = row.rev + 1;
  const item = rowToItem(await tx.item.update({ where: { id: o.id }, data: { enabled: o.enabled, rev, updatedById: o.actorId } }));
  await revise(tx, { item, rev, action: o.enabled ? "enable" : "disable", before, actorId: o.actorId });
  await audit(tx, o.enabled ? ITEM_AUDIT.enabled : ITEM_AUDIT.disabled, o.actorId, o.id, { rev });
  return { ok: true as const, item, rev };
}

export async function readSettings(tx: Db): Promise<{ settings: CatalogSettings; rev: number }> {
  const row = await tx.catalogSettings.findUnique({ where: { id: 1 } });
  return row ? { settings: row.data as CatalogSettings, rev: row.rev } : { settings: EMPTY_SETTINGS, rev: 0 };
}

export async function updateSettings(tx: Db, o: { actorId: string; settings: CatalogSettings; expectedRev: number }) {
  await lockCatalog(tx);
  const cur = await readSettings(tx);
  if (cur.rev !== o.expectedRev) return { ...fail("stale"), current: cur.settings, rev: cur.rev };
  if (cur.settings.baseSlots !== o.settings.baseSlots) return { ok: false as const, error: "locked" as const, fields: ["settings.baseSlots"] };
  if (same(cur.settings, o.settings)) return { ok: true as const, settings: cur.settings, rev: cur.rev };
  const rev = cur.rev + 1;
  const data = o.settings as unknown as Prisma.InputJsonValue;
  await tx.catalogSettings.upsert({ where: { id: 1 }, create: { id: 1, data, rev, updatedById: o.actorId }, update: { data, rev, updatedById: o.actorId } });
  await audit(tx, ITEM_AUDIT.settingsUpdated, o.actorId, null, { rev, changedFields: changedFields(cur.settings, o.settings) });
  return { ok: true as const, settings: o.settings, rev };
}

// ---- Published versions ----

export async function latestVersion(tx: Db) {
  return tx.catalogVersion.findFirst({ orderBy: { version: "desc" } });
}

/** Heartbeat `itemsVersion`: the latest published version, 0 before the first publish. */
export async function latestVersionNumber(tx: Db): Promise<number> {
  return (await tx.catalogVersion.aggregate({ _max: { version: true } }))._max.version ?? 0;
}

/** GET /api/servers/{id}/items body. */
export function serverBody(v: { version: number; hash: string; publishedAt: Date; payload: Prisma.JsonValue }) {
  const p = v.payload as unknown as CatalogPayload;
  return { schemaVersion: p.schemaVersion, version: v.version, hash: v.hash, publishedAt: v.publishedAt.toISOString(), settings: p.settings, items: p.items };
}

export async function draftPayload(tx: Db): Promise<CatalogPayload> {
  const rows = await tx.item.findMany({ orderBy: { netIndex: "asc" } });
  return { schemaVersion: SCHEMA_VERSION, settings: (await readSettings(tx)).settings, items: rows.map(rowToItem) };
}

async function insertVersion(tx: Db, payload: CatalogPayload, o: { actorId: string | null; note: string | null; restoredFrom?: number }) {
  const hash = catalogHash(payload);
  const v = await tx.catalogVersion.create({
    data: {
      schemaVersion: payload.schemaVersion, payload: payload as unknown as Prisma.InputJsonValue, hash, itemCount: payload.items.length,
      note: o.note, restoredFrom: o.restoredFrom ?? null, publishedById: o.actorId,
    },
  });
  return v;
}

/** Owner only (the route checks). Publishes every draft item and the settings as a new immutable version. */
export async function publishCatalog(tx: Db, o: { actorId: string; note: string | null; expectedDraftHash?: string }) {
  await lockCatalog(tx);
  const payload = await draftPayload(tx);
  // The publish page confirms a previewed draft: refuse if someone saved in between (409 draft_changed, re-preview).
  if (o.expectedDraftHash && o.expectedDraftHash !== catalogHash(payload)) return fail("draft_changed");
  if (!payload.items.length) return fail("empty_catalog");
  const latest = await latestVersion(tx);
  const prev = latest ? (latest.payload as unknown as CatalogPayload) : null;
  const check = checkCatalog(payload, prev);
  if (check.errors.length) return { ok: false as const, error: "invalid_catalog" as const, ...check };
  if (latest && latest.hash === catalogHash(payload)) return fail("no_changes");
  const changedItems = (await tx.$queryRaw<{ id: string }[]>`SELECT "id" FROM "Item" WHERE "publishedRev" IS DISTINCT FROM "rev" ORDER BY "netIndex"`).map((r) => r.id);
  const v = await insertVersion(tx, payload, { actorId: o.actorId, note: o.note });
  await tx.$executeRaw`UPDATE "Item" SET "publishedRev" = "rev"`;
  await audit(tx, ITEM_AUDIT.published, o.actorId, String(v.version), { version: v.version, itemCount: v.itemCount, changedItems: changedItems.slice(0, 200) });
  return { ok: true as const, version: v.version, hash: v.hash, itemCount: v.itemCount, warnings: check.warnings };
}

/**
 * Owner only. Publishes the content of an older version as a NEW version (versions only go up, so servers re-pull).
 * Items added after that version stay in the catalog, disabled (ids and netIndex are never removed). The draft is reset
 * to the restored content (one `rollback` revision per changed item), so the next publish does not bring the old edits back.
 */
export async function rollbackCatalog(tx: Db, o: { actorId: string; version: number; note: string | null; expectedLatest?: number }) {
  await lockCatalog(tx);
  const target = await tx.catalogVersion.findUnique({ where: { version: o.version } });
  const latest = await latestVersion(tx);
  if (!target || !latest) return fail("not_found");
  // The rollback dialog confirms against the live version it showed: refuse if a publish happened in between.
  if (o.expectedLatest !== undefined && o.expectedLatest !== latest.version) return fail("version_changed");
  const tp = target.payload as unknown as CatalogPayload;
  const lp = latest.payload as unknown as CatalogPayload;
  if (tp.schemaVersion !== SCHEMA_VERSION) return fail("incompatible_schema");
  const restored = new Map(tp.items.map((it) => [it.id, it]));
  const items = lp.items.map((it) => restored.get(it.id) ?? { ...it, enabled: false });
  for (const it of tp.items) if (!lp.items.some((l) => l.id === it.id)) items.push(it);
  items.sort((a, b) => a.netIndex - b.netIndex);
  const payload: CatalogPayload = { schemaVersion: SCHEMA_VERSION, settings: tp.settings, items };
  const check = checkCatalog(payload, lp);
  if (check.errors.length) return { ok: false as const, error: "invalid_catalog" as const, ...check };
  if (catalogHash(payload) === latest.hash) return fail("no_changes");

  for (const it of items) {
    const row = await lockItem(tx, it.id);
    if (!row) {
      // Only possible if a row vanished outside the app; recreate it so draft and published agree.
      await tx.item.create({ data: { id: it.id, netIndex: it.netIndex, enabled: it.enabled, ...rowData(fieldsOf(it)), rev: 1, publishedRev: 1, createdById: o.actorId, updatedById: o.actorId } });
      await revise(tx, { item: it, rev: 1, action: "rollback", before: null, actorId: o.actorId });
      continue;
    }
    const before = rowToItem(row);
    if (same(before, it)) continue;
    const rev = row.rev + 1;
    await tx.item.update({ where: { id: it.id }, data: { enabled: it.enabled, ...rowData(fieldsOf(it)), rev, updatedById: o.actorId } });
    await revise(tx, { item: it, rev, action: "rollback", before, actorId: o.actorId });
  }
  const cur = await readSettings(tx);
  if (!same(cur.settings, tp.settings)) {
    const data = tp.settings as unknown as Prisma.InputJsonValue;
    await tx.catalogSettings.upsert({ where: { id: 1 }, create: { id: 1, data, rev: cur.rev + 1, updatedById: o.actorId }, update: { data, rev: cur.rev + 1, updatedById: o.actorId } });
  }
  const v = await insertVersion(tx, payload, { actorId: o.actorId, note: o.note, restoredFrom: target.version });
  await tx.$executeRaw`UPDATE "Item" SET "publishedRev" = "rev" WHERE "id" = ANY(${items.map((i) => i.id)}::text[])`;
  await audit(tx, ITEM_AUDIT.rolledBack, o.actorId, String(v.version), { version: v.version, restoredFrom: target.version, itemCount: v.itemCount });
  return { ok: true as const, version: v.version, hash: v.hash, restoredFrom: target.version, warnings: check.warnings };
}

// ---- Seed ----

export type SeedFile = { schemaVersion: number; settings: unknown; items: unknown[]; _sourceRepo?: string; _sourceCommit?: string };

/** Drops provenance keys (leading underscore, e.g. `_source`) at the top level of each item. */
export const stripMeta = (o: unknown) =>
  o && typeof o === "object" && !Array.isArray(o) ? Object.fromEntries(Object.entries(o).filter(([k]) => !k.startsWith("_"))) : o;

export function parseSeed(seed: SeedFile): { ok: true; payload: CatalogPayload } | { ok: false; errors: string[] } {
  if (seed.schemaVersion !== SCHEMA_VERSION) return { ok: false, errors: [`schemaVersion ${seed.schemaVersion} is not ${SCHEMA_VERSION}`] };
  const errors: string[] = [];
  const items: CatalogItem[] = [];
  seed.items.forEach((raw, i) => {
    const r = CatalogItem.safeParse(stripMeta(raw));
    if (r.success) items.push(r.data);
    else errors.push(`#${i}: ${r.error.issues.map((x) => `${x.path.join(".")} ${x.message}`).join("; ")}`);
  });
  const s = CatalogSettings.safeParse(seed.settings);
  if (!s.success) errors.push("settings: invalid");
  if (errors.length) return { ok: false, errors };
  items.sort((a, b) => a.netIndex - b.netIndex);
  const payload = { schemaVersion: SCHEMA_VERSION, settings: s.data!, items };
  const check = checkCatalog(payload, null);
  return check.errors.length ? { ok: false, errors: check.errors } : { ok: true, payload };
}

/** Owner only. Loads the seed into an EMPTY catalog (no items, no versions) and publishes it as the first version. */
export async function importSeed(tx: Db, o: { actorId: string | null; seed: SeedFile }) {
  const parsed = parseSeed(o.seed);
  if (!parsed.ok) return { ok: false as const, error: "invalid_catalog" as const, errors: parsed.errors, warnings: [] };
  await lockCatalog(tx);
  if ((await tx.item.count()) > 0 || (await tx.catalogVersion.count()) > 0) return fail("catalog_not_empty");
  const { payload } = parsed;
  for (const it of payload.items) {
    await tx.item.create({ data: { id: it.id, netIndex: it.netIndex, enabled: it.enabled, ...rowData(fieldsOf(it)), rev: 1, publishedRev: 1, createdById: o.actorId, updatedById: o.actorId } });
    await revise(tx, { item: it, rev: 1, action: "seed", before: null, actorId: o.actorId });
  }
  const data = payload.settings as unknown as Prisma.InputJsonValue;
  await tx.catalogSettings.upsert({ where: { id: 1 }, create: { id: 1, data, updatedById: o.actorId }, update: { data, updatedById: o.actorId } });
  const v = await insertVersion(tx, payload, { actorId: o.actorId, note: "seed import" });
  await audit(tx, ITEM_AUDIT.seeded, o.actorId, String(v.version), {
    version: v.version, itemCount: v.itemCount, sourceRepo: o.seed._sourceRepo ?? null, sourceCommit: o.seed._sourceCommit ?? null,
  });
  return { ok: true as const, version: v.version, hash: v.hash, itemCount: v.itemCount };
}
