import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { one, type SearchParams } from "@/components/ui";
import { versionView } from "@/lib/items/admin-view";
import { diffSummary } from "@/lib/items/diff";
import { ownerOrNull, requireAdminPage } from "@/lib/session";
import { RollbackButton } from "../../CatalogActions";
import { athens, DiffView } from "../../CatalogViews";

export const metadata: Metadata = { title: "Catalog version" };

export const dynamic = "force-dynamic";

const versionParam = (v: string | undefined) => (v && /^\d{1,9}$/.test(v) ? Number(v) : undefined);

export default async function VersionPage({ params, searchParams }: { params: Promise<{ version: string }>; searchParams: SearchParams }) {
  await requireAdminPage();
  const version = versionParam((await params).version);
  if (!version) notFound();
  const sp = await searchParams;
  const [view, owner] = await Promise.all([versionView(version, versionParam(one(sp.against))), ownerOrNull()]);
  if (!view) notFound();
  const { version: v, payload } = view;

  return (
    <div className="space-y-6">
      <Link href="/admin/items/versions" className="text-sm underline">← Versions</Link>
      <h1 className="text-2xl font-bold uppercase tracking-widest text-amber-500">Version {v.version}{view.latest === v.version && <span className="ml-3 text-base text-green-400">live</span>}</h1>
      <dl className="grid gap-x-6 gap-y-1 text-sm sm:grid-cols-[max-content_1fr]">
        <dt className="text-stone-500">Hash</dt><dd className="break-all font-mono text-xs">{v.hash}</dd>
        <dt className="text-stone-500">Published</dt><dd>{athens(v.publishedAt)} by {v.publisher ?? "system"}</dd>
        <dt className="text-stone-500">Items</dt><dd>{v.itemCount}</dd>
        {v.note && <><dt className="text-stone-500">Note</dt><dd>{v.note}</dd></>}
        {v.restoredFrom && <><dt className="text-stone-500">Rollback</dt><dd>content of <Link className="underline" href={`/admin/items/versions/${v.restoredFrom}`}>v{v.restoredFrom}</Link></dd></>}
      </dl>

      {view.rollbackDiff && view.latest && (
        <section className="space-y-2 rounded border border-stone-800 p-3">
          <h2 className="font-semibold uppercase text-stone-400">Roll back to this version</h2>
          <p className="text-sm text-stone-400">Against live v{view.latest}: {diffSummary(view.rollbackDiff)}. Items added after v{v.version} stay, disabled; ids and netIndex never change.</p>
          {owner ? <RollbackButton version={v.version} latest={view.latest} summary={diffSummary(view.rollbackDiff)} /> : <p className="text-xs text-stone-500">Rollback is owner-only.</p>}
        </section>
      )}

      <section className="space-y-2">
        <h2 className="font-semibold uppercase text-stone-400">{view.against ? `Changes since v${view.against}` : "First version"}</h2>
        <DiffView diff={view.diff} />
      </section>

      <section className="space-y-2">
        <h2 className="font-semibold uppercase text-stone-400">Items in v{v.version}</h2>
        <div className="overflow-x-auto">
          <table className="w-full text-left text-sm">
            <thead className="text-stone-500"><tr><th className="p-2">#</th><th>Item</th><th>Category</th><th>Size</th><th>Weight</th><th>Stack</th><th>State</th></tr></thead>
            <tbody>
              {payload.items.map((i) => (
                <tr key={i.id} className="border-t border-stone-800">
                  <td className="p-2 font-mono text-xs text-stone-500">{i.netIndex}</td>
                  <td>{i.displayName} <span className="font-mono text-xs text-stone-400">{i.id}</span></td>
                  <td>{i.category}</td>
                  <td>{i.size.w}×{i.size.h}</td>
                  <td>{i.weightKg} kg</td>
                  <td>{i.stackMax}</td>
                  <td className={i.enabled ? "text-green-400" : "text-stone-500"}>{i.enabled ? "enabled" : "disabled"}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>
    </div>
  );
}
