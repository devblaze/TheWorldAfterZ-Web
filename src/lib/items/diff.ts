/** Pure catalog-to-catalog diff for the publish preview, the version view and rollback (client and server safe). */
import { changedFields, type CatalogItem, type CatalogPayload } from "./schema";

export type ItemChange = { id: string; netIndex: number; displayName: string; fields: string[] };
export type CatalogDiff = {
  added: ItemChange[]; // in `to`, not in `from`
  removed: ItemChange[]; // in `from`, not in `to` (never valid to publish; shown so the gate's error is visible)
  changed: ItemChange[]; // same id, different contract fields (enabled included)
  disabled: string[]; // subset of changed: enabled true -> false
  enabled: string[]; // subset of changed: enabled false -> true
  settings: string[]; // changed settings paths
  total: number; // added + removed + changed + (settings changed ? 1 : 0)
};

const meta = (it: CatalogItem, fields: string[] = []): ItemChange => ({ id: it.id, netIndex: it.netIndex, displayName: it.displayName, fields });
const rec = (v: unknown) => v as Record<string, unknown>;

/** `from` null = nothing published yet: everything in `to` is added. */
export function catalogDiff(from: Pick<CatalogPayload, "items" | "settings"> | null, to: Pick<CatalogPayload, "items" | "settings">): CatalogDiff {
  const before = new Map((from?.items ?? []).map((it) => [it.id, it]));
  const after = new Map(to.items.map((it) => [it.id, it]));
  const added: ItemChange[] = [];
  const changed: ItemChange[] = [];
  const disabled: string[] = [];
  const enabled: string[] = [];
  for (const it of [...to.items].sort((a, b) => a.netIndex - b.netIndex)) {
    const b = before.get(it.id);
    if (!b) { added.push(meta(it)); continue; }
    const fields = changedFields(rec(b), rec(it));
    if (!fields.length) continue;
    changed.push(meta(it, fields));
    if (b.enabled && !it.enabled) disabled.push(it.id);
    if (!b.enabled && it.enabled) enabled.push(it.id);
  }
  const removed = (from?.items ?? []).filter((it) => !after.has(it.id)).map((it) => meta(it));
  const settings = from ? changedFields(rec(from.settings ?? {}), rec(to.settings ?? {})) : [];
  return { added, removed, changed, disabled, enabled, settings, total: added.length + removed.length + changed.length + (settings.length ? 1 : 0) };
}

/** One-line summary, e.g. "2 added, 3 changed (1 disabled), settings: baseCarryKg". */
export function diffSummary(d: CatalogDiff): string {
  if (!d.total) return "no changes";
  const parts: string[] = [];
  if (d.added.length) parts.push(`${d.added.length} added`);
  if (d.changed.length) {
    const sub = [d.disabled.length && `${d.disabled.length} disabled`, d.enabled.length && `${d.enabled.length} enabled`].filter(Boolean).join(", ");
    parts.push(`${d.changed.length} changed${sub ? ` (${sub})` : ""}`);
  }
  if (d.removed.length) parts.push(`${d.removed.length} removed`);
  if (d.settings.length) parts.push(`settings: ${d.settings.join(", ")}`);
  return parts.join(", ");
}
