import Link from "next/link";
import type { ServerItemsStatus } from "@/lib/items/admin-view";
import { diffSummary, type CatalogDiff, type ItemChange } from "@/lib/items/diff";

export const athens = (date: Date) => new Intl.DateTimeFormat("en-GB", { timeZone: "Europe/Athens", dateStyle: "medium", timeStyle: "short" }).format(date) + " (Athens)";
export const shortHash = (h: string) => h.slice(0, 12);

function Group({ title, items, tone }: { title: string; items: ItemChange[]; tone: string }) {
  if (!items.length) return null;
  return (
    <details open={items.length <= 20}>
      <summary className={`cursor-pointer text-sm font-semibold uppercase ${tone}`}>{title} ({items.length})</summary>
      <ul className="mt-1 space-y-1 text-sm">
        {items.map((c) => (
          <li key={c.id}>
            <Link href={`/admin/items/${c.id}`} className="font-mono hover:text-amber-500">{c.id}</Link>
            <span className="text-stone-400"> #{c.netIndex} {c.displayName}</span>
            {c.fields.length > 0 && <span className="ml-2 font-mono text-xs text-stone-400">{c.fields.join(", ")}</span>}
          </li>
        ))}
      </ul>
    </details>
  );
}

export function DiffView({ diff, emptyText = "No differences." }: { diff: CatalogDiff; emptyText?: string }) {
  if (!diff.total) return <p className="text-sm text-stone-400">{emptyText}</p>;
  return (
    <div className="space-y-3">
      <p className="text-sm">{diffSummary(diff)}</p>
      <Group title="Added" items={diff.added} tone="text-green-400" />
      <Group title="Changed" items={diff.changed} tone="text-amber-400" />
      <Group title="Removed" items={diff.removed} tone="text-red-400" />
      {diff.settings.length > 0 && <p className="text-sm"><span className="font-semibold uppercase text-amber-400">Settings</span> <span className="font-mono text-xs">{diff.settings.join(", ")}</span></p>}
    </div>
  );
}

export function CheckView({ errors, warnings }: { errors: string[]; warnings: string[] }) {
  return (
    <div className="space-y-2 text-sm">
      {errors.length ? (
        <div role="alert" className="rounded border border-red-800 bg-red-950/60 p-3 text-red-200">
          <p className="font-semibold">{errors.length} error{errors.length === 1 ? "" : "s"}: publishing is blocked until fixed.</p>
          <ul className="mt-1 list-disc pl-5">{errors.slice(0, 50).map((e) => <li key={e}>{e}</li>)}</ul>
        </div>
      ) : <p className="text-green-400">Publish checks pass.</p>}
      {warnings.length > 0 && (
        <div className="rounded border border-amber-800 p-3 text-amber-100">
          <p className="font-semibold">{warnings.length} warning{warnings.length === 1 ? "" : "s"} (do not block):</p>
          <ul className="mt-1 list-disc pl-5">{warnings.slice(0, 50).map((w) => <li key={w}>{w}</li>)}</ul>
        </div>
      )}
    </div>
  );
}

export function ServersView({ servers, current }: { servers: ServerItemsStatus[]; current: number }) {
  if (!servers.length) return <p className="text-sm text-stone-400">No active servers.</p>;
  const behind = servers.filter((s) => s.behind);
  return (
    <div className="space-y-2">
      <p className="text-sm">{current ? (behind.length ? <span className="text-amber-400">{behind.length} of {servers.length} active servers are behind v{current}.</span> : <span className="text-green-400">All active servers report v{current}.</span>) : "Nothing published yet."}</p>
      <table className="w-full text-left text-sm">
        <thead className="text-stone-500"><tr><th className="p-2">Server</th><th>Status</th><th>Catalog</th><th>Last heartbeat</th></tr></thead>
        <tbody>
          {servers.map((s) => (
            <tr key={s.id} className="border-t border-stone-800">
              <td className="p-2">{s.name}</td>
              <td className={s.online ? "text-green-400" : "text-stone-500"}>{s.online ? "online" : "offline"}</td>
              <td className={s.behind ? "text-amber-400" : "text-stone-300"}>
                {s.applied === null ? (s.catalogCapable ? "not reported" : "baked items (no catalog support reported)") : `v${s.applied}`}
                {s.behind && s.applied !== null && ` (behind v${current})`}
              </td>
              <td className="text-stone-400">{s.lastHeartbeatAt ? athens(s.lastHeartbeatAt) : "never"}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
