import { prisma } from "@/lib/db";
import { ONLINE_MS } from "@/lib/servers";
import { activeServerCapabilities, NOT_USED_LABEL, unusedFields } from "./capabilities";
import { latestVersion, rowToItem } from "./catalog";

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
