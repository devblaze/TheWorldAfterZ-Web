import type { Metadata } from "next";
import Link from "next/link";
import { listVersions, serverItemsStatus } from "@/lib/items/admin-view";
import { requireAdminPage } from "@/lib/session";
import { athens, ServersView, shortHash } from "../CatalogViews";

export const metadata: Metadata = { title: "Catalog versions" };

export const dynamic = "force-dynamic";

export default async function VersionsPage() {
  await requireAdminPage();
  const versions = await listVersions();
  const current = versions[0]?.version ?? 0;
  const servers = await serverItemsStatus(current);
  return (
    <div className="space-y-6">
      <Link href="/admin/items" className="text-sm underline">← Items</Link>
      <h1 className="text-2xl font-bold uppercase tracking-widest text-amber-500">Catalog versions</h1>
      <div className="overflow-x-auto">
        <table className="w-full text-left text-sm">
          <thead className="text-stone-500"><tr><th className="p-2">Version</th><th>Hash</th><th>Published</th><th>Publisher</th><th>Items</th><th>Note</th></tr></thead>
          <tbody>
            {versions.map((v) => (
              <tr key={v.version} className="border-t border-stone-800 align-top">
                <td className="p-2">
                  <Link href={`/admin/items/versions/${v.version}`} className="font-semibold hover:text-amber-500">v{v.version}</Link>
                  {v.version === current && <span className="ml-2 text-xs text-green-400">live</span>}
                  {v.restoredFrom && <div className="text-xs text-stone-400">rollback to v{v.restoredFrom}</div>}
                </td>
                <td className="font-mono text-xs" title={v.hash}>{shortHash(v.hash)}</td>
                <td className="text-stone-400">{athens(v.publishedAt)}</td>
                <td>{v.publisher ?? "system"}</td>
                <td>{v.itemCount}</td>
                <td className="text-stone-400">{v.note ?? ""}</td>
              </tr>
            ))}
          </tbody>
        </table>
        {!versions.length && <p className="p-2 text-stone-500">Nothing published yet.</p>}
      </div>
      <section className="space-y-2">
        <h2 className="font-semibold uppercase text-stone-400">Game servers</h2>
        <ServersView servers={servers} current={current} />
      </section>
    </div>
  );
}
