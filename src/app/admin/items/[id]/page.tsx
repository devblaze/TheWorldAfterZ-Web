import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { one, type SearchParams } from "@/components/ui";
import { itemWithHistory, unusedOnline } from "@/lib/items/admin-view";
import { revisionDiff } from "@/lib/items/form";
import { ITEM_ID } from "@/lib/items/schema";
import { ownerOrNull, requireAdminPage } from "@/lib/session";
import { ItemEditor } from "../ItemEditor";
import { ItemToggle } from "../ItemToggle";

export const metadata: Metadata = { title: "Edit item" };

export const dynamic = "force-dynamic";

const displayTime = (date: Date) => new Intl.DateTimeFormat("en-GB", { timeZone: "Europe/Athens", dateStyle: "medium", timeStyle: "medium" }).format(date) + " (Athens)";

export default async function EditItem({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: SearchParams }) {
  await requireAdminPage();
  const { id } = await params;
  if (!ITEM_ID.test(id)) notFound();
  const [data, owner, support, sp] = await Promise.all([itemWithHistory(id), ownerOrNull(), unusedOnline(), searchParams]);
  if (!data) notFound();
  const { item, pending, revisions } = data;

  return (
    <div className="space-y-6">
      <Link href="/admin/items" className="text-sm underline">← Items</Link>
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h1 className="text-2xl font-bold uppercase tracking-widest text-amber-500">{item.displayName}</h1>
        <ItemToggle id={item.id} enabled={item.enabled} />
      </div>
      {one(sp.saved) && (
        <p role="status" className="text-sm text-green-400">
          Saved rev {one(sp.saved)}{one(sp.published) ? `, published as catalog version ${one(sp.published)}` : " as a draft"}.
        </p>
      )}
      {pending && <p className="text-sm text-amber-400">Rev {item.rev} is not published yet{data.publishedRev ? ` (live: rev ${data.publishedRev})` : " (never published)"}.</p>}
      {/* key: a refresh after save/toggle remounts the editor with the new rev */}
      <ItemEditor key={item.rev} item={item} owner={!!owner} {...support} />

      <section className="space-y-2">
        <h2 className="font-semibold uppercase text-stone-400">History</h2>
        <ol className="space-y-3">
          {revisions.map((r) => {
            const rows = revisionDiff(r.before, r.after, r.changedFields);
            return (
              <li key={r.rev} className="rounded border border-stone-800 p-3 text-sm">
                <div><span className="font-semibold">rev {r.rev}</span> · {r.action} · {displayTime(r.at)} · {r.actor?.email ?? "system"}</div>
                {r.action !== "create" && r.action !== "seed" && rows.length > 0 && (
                  <table className="mt-2 w-full text-xs">
                    <thead className="text-stone-400"><tr><th className="text-left">Field</th><th className="text-left">Before</th><th className="text-left">After</th></tr></thead>
                    <tbody>
                      {rows.map((d) => (
                        <tr key={d.path} className="border-t border-stone-800 align-top">
                          <td className="py-1 pr-2 font-mono">{d.path}</td>
                          <td className="py-1 pr-2 font-mono text-red-300 break-all">{d.before}</td>
                          <td className="py-1 font-mono text-green-300 break-all">{d.after}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                )}
                {(r.action === "create" || r.action === "seed") && <div className="text-xs text-stone-400">{r.action === "seed" ? "Imported from the game seed." : "Created."}</div>}
              </li>
            );
          })}
        </ol>
        {revisions.length === 50 && <p className="text-xs text-stone-400">Showing the latest 50 revisions.</p>}
      </section>
    </div>
  );
}
