import { prisma } from "@/lib/db";
import { ONLINE_MS } from "@/lib/servers";
import { activeServerCapabilities, NOT_USED_LABEL, unusedFields } from "./capabilities";
import { catalogHash, draftPayload, latestVersion, rowToItem } from "./catalog";
import { catalogDiff } from "./diff";
import { checkCatalog, type CatalogPayload } from "./schema";

/** Read side of the admin Items pages (server components only). */

/** Optional fields no ONLINE server (heartbeat within ONLINE_MS) reports a capability for. */
export async function unusedOnline(now = Date.now()) {
  return { unused: unusedFields(await activeServerCapabilities(prisma, ONLINE_MS, now)) as string[], notUsedLabel: NOT_USED_LABEL };
}

export async function listItems() {
  const [rows, latest] = await Promise.all([
    prisma.item.findMany({ orderBy: { netIndex: "asc" }, include: { updatedBy: { select: { email: true } } } }),
    latestVersion(prisma),
  ]);
  return {
    latest: latest ? { version: latest.version, publishedAt: latest.publishedAt } : null,
    items: rows.map((r) => ({ ...rowToItem(r), rev: r.rev, pending: r.publishedRev !== r.rev, updatedAt: r.updatedAt, updatedBy: r.updatedBy?.email ?? null })),
  };
}

export async function itemWithHistory(id: string, take = 50) {
  const row = await prisma.item.findUnique({ where: { id } });
  if (!row) return null;
  const revisions = await prisma.itemRevision.findMany({
    where: { itemId: id }, orderBy: { rev: "desc" }, take,
    select: { rev: true, action: true, before: true, after: true, changedFields: true, at: true, actor: { select: { email: true } } },
  });
  return { item: { ...rowToItem(row), rev: row.rev }, pending: row.publishedRev !== row.rev, publishedRev: row.publishedRev, revisions };
}

const payloadOf = (v: { payload: unknown }) => v.payload as CatalogPayload;

/** Publish page: the draft against the live version, the publish-gate result and whether there is anything to publish. */
export async function publishPreview() {
  const [draft, latest] = await Promise.all([draftPayload(prisma), latestVersion(prisma)]);
  const live = latest ? payloadOf(latest) : null;
  const draftHash = catalogHash(draft);
  return {
    draftHash,
    itemCount: draft.items.length,
    latest: latest ? { version: latest.version, hash: latest.hash, publishedAt: latest.publishedAt } : null,
    diff: catalogDiff(live, draft),
    check: draft.items.length ? checkCatalog(draft, live) : { errors: ["the catalog is empty (import the seed first)"], warnings: [] },
    upToDate: !!latest && latest.hash === draftHash,
  };
}

export type VersionRow = { version: number; hash: string; publishedAt: Date; publisher: string | null; itemCount: number; note: string | null; restoredFrom: number | null };

export async function listVersions(take = 100): Promise<VersionRow[]> {
  const rows = await prisma.catalogVersion.findMany({
    orderBy: { version: "desc" }, take,
    select: { version: true, hash: true, publishedAt: true, itemCount: true, note: true, restoredFrom: true, publishedBy: { select: { email: true } } },
  });
  return rows.map(({ publishedBy, ...r }) => ({ ...r, publisher: publishedBy?.email ?? null }));
}

/**
 * One version with its diff against `against` (default: the previous version; "live" = the latest), plus what a
 * rollback to it would change against the live version.
 */
export async function versionView(version: number, against?: number) {
  const v = await prisma.catalogVersion.findUnique({ where: { version }, include: { publishedBy: { select: { email: true } } } });
  if (!v) return null;
  const latest = await latestVersion(prisma);
  const base = against !== undefined
    ? await prisma.catalogVersion.findUnique({ where: { version: against } })
    : await prisma.catalogVersion.findFirst({ where: { version: { lt: version } }, orderBy: { version: "desc" } });
  const payload = payloadOf(v);
  return {
    version: { version: v.version, hash: v.hash, publishedAt: v.publishedAt, publisher: v.publishedBy?.email ?? null, itemCount: v.itemCount, note: v.note, restoredFrom: v.restoredFrom },
    payload,
    against: base ? base.version : null,
    diff: catalogDiff(base ? payloadOf(base) : null, payload),
    latest: latest ? latest.version : null,
    rollbackDiff: latest && latest.version !== v.version ? catalogDiff(payloadOf(latest), payload) : null,
  };
}

export type ServerItemsStatus = { id: string; name: string; online: boolean; applied: number | null; behind: boolean; lastHeartbeatAt: Date | null; catalogCapable: boolean };

/** ACTIVE servers with the catalog version they last reported (heartbeat `items_version`) against the live version. */
export async function serverItemsStatus(current: number, now = Date.now()): Promise<ServerItemsStatus[]> {
  const rows = await prisma.officialServer.findMany({
    where: { status: "ACTIVE" }, orderBy: { name: "asc" }, take: 200,
    select: { id: true, name: true, lastHeartbeatAt: true, itemsVersionApplied: true, capabilities: true },
  });
  return rows.map((r) => ({
    id: r.id, name: r.name, lastHeartbeatAt: r.lastHeartbeatAt, applied: r.itemsVersionApplied,
    online: !!r.lastHeartbeatAt && now - r.lastHeartbeatAt.getTime() <= ONLINE_MS,
    behind: current > 0 && (r.itemsVersionApplied ?? 0) < current,
    catalogCapable: r.capabilities.includes("items.v1"),
  }));
}
