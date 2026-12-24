import type { Metadata } from "next";
import Link from "next/link";
import { button, buttonSecondary, input, one, type SearchParams } from "@/components/ui";
import { listItems, unusedOnline } from "@/lib/items/admin-view";
import { filterItems, parseFilters } from "@/lib/items/form";
import { CATEGORIES } from "@/lib/items/schema";
import seed from "@/lib/items/seed.v1.json";
import { ownerOrNull, requireAdminPage } from "@/lib/session";
import { SeedButton } from "./CatalogActions";

export const metadata: Metadata = { title: "Items" };

const SEED_ITEM_COUNT = seed.items.length;

export const dynamic = "force-dynamic";

const displayTime = (date: Date) => new Intl.DateTimeFormat("en-GB", { timeZone: "Europe/Athens", dateStyle: "medium", timeStyle: "short" }).format(date) + " (Athens)";

export default async function AdminItems({ searchParams }: { searchParams: SearchParams }) {
  await requireAdminPage();
  const sp = await searchParams;
  const f = parseFilters(sp);
  const [{ items, latest }, owner, { unused, notUsedLabel }] = await Promise.all([listItems(), ownerOrNull(), unusedOnline()]);
  const shown = filterItems(items, f);
  const pending = items.filter((i) => i.pending).length;

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h1 className="text-2xl font-bold uppercase tracking-widest text-amber-500">Items</h1>
        <div className="flex flex-wrap gap-2">
          <Link href="/admin/items/versions" className={buttonSecondary}>Versions</Link>
          <Link href="/admin/items/publish" className={buttonSecondary}>{owner ? "Publish" : "Publish preview"}</Link>
          <Link href="/admin/items/new" className={button}>New item</Link>
        </div>
      </div>
      <p className="text-sm text-stone-400">
        {latest ? <>Live catalog: version {latest.version}, published {displayTime(latest.publishedAt)}.</> : <>No catalog published yet: game servers use their baked items.</>}
        {" "}{pending ? <span className="text-amber-400">{pending} item{pending === 1 ? "" : "s"} with unpublished changes.</span> : "No unpublished changes."}
        {!owner && pending > 0 && " An owner publishes them."}
      </p>
      {unused.length > 0 && <p className="text-xs text-stone-500">Marked “{notUsedLabel}” until an online server reports support: {unused.join(", ")}.</p>}
      {one(sp.saved) && <p role="status" className="text-sm text-green-400">Saved.</p>}

      <form className="flex flex-wrap items-end gap-2" role="search">
        <label className="text-sm">Search<input className={`${input} w-56`} name="q" defaultValue={f.q} placeholder="id or name" /></label>
        <label className="text-sm">Category
          <select className={input} name="category" defaultValue={f.category}>
            <option value="">all</option>
            {CATEGORIES.map((c) => <option key={c} value={c}>{c}</option>)}
          </select>
        </label>
        <label className="text-sm">State
          <select className={input} name="enabled" defaultValue={f.enabled}>
            <option value="">all</option><option value="enabled">enabled</option><option value="disabled">disabled</option>
          </select>
        </label>
        <label className="text-sm"><input type="checkbox" name="pending" value="1" defaultChecked={f.pending} /> unpublished only</label>
        <button className={buttonSecondary}>Filter</button>
        <Link href="/admin/items" className="text-sm underline">reset</Link>
      </form>

      <div className="overflow-x-auto">
        <table className="w-full text-left text-sm">
          <thead className="text-stone-500">
            <tr><th className="p-2">#</th><th>Item</th><th>Category</th><th>Size</th><th>Weight</th><th>Stack</th><th>State</th><th>Last change</th></tr>
          </thead>
          <tbody>
            {shown.map((i) => (
              <tr key={i.id} className="border-t border-stone-800 align-top">
                <td className="p-2 font-mono text-xs text-stone-500">{i.netIndex}</td>
                <td className="p-2">
                  <Link href={`/admin/items/${i.id}`} className="font-semibold hover:text-amber-500">{i.displayName}</Link>
                  <div className="font-mono text-xs text-stone-400">{i.id}</div>
                </td>
                <td>{i.category}</td>
                <td>{i.size.w}×{i.size.h}{i.container ? <div className="text-xs text-stone-400">holds {i.container.w}×{i.container.h}</div> : null}</td>
                <td>{i.weightKg} kg</td>
                <td>{i.stackMax}</td>
                <td>
                  <span className={i.enabled ? "text-green-400" : "text-stone-500"}>{i.enabled ? "enabled" : "disabled"}</span>
                  {i.pending && <div className="text-xs text-amber-400">unpublished (rev {i.rev})</div>}
                </td>
                <td className="text-xs text-stone-400">{displayTime(i.updatedAt)}{i.updatedBy ? <div>{i.updatedBy}</div> : null}</td>
              </tr>
            ))}
          </tbody>
        </table>
        {!items.length && (
          <div className="space-y-2 p-2 text-stone-500">
            <p>The catalog is empty: game servers use their baked items. {owner ? "Import the game seed to start." : "An owner imports the game seed first."}</p>
            {owner && <SeedButton itemCount={SEED_ITEM_COUNT} />}
          </div>
        )}
        {items.length > 0 && !shown.length && <p className="p-2 text-stone-500">No items match.</p>}
        <p className="p-2 text-xs text-stone-500">{shown.length} of {items.length} items.</p>
      </div>
    </div>
  );
}
