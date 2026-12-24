import type { Metadata } from "next";
import Link from "next/link";
import { unusedOnline } from "@/lib/items/admin-view";
import { ownerOrNull, requireAdminPage } from "@/lib/session";
import { ItemEditor } from "../ItemEditor";

export const metadata: Metadata = { title: "New item" };

export const dynamic = "force-dynamic";

export default async function NewItem() {
  await requireAdminPage();
  const [owner, support] = await Promise.all([ownerOrNull(), unusedOnline()]);
  return (
    <div className="space-y-4">
      <Link href="/admin/items" className="text-sm underline">← Items</Link>
      <h1 className="text-2xl font-bold uppercase tracking-widest text-amber-500">New item</h1>
      <p className="text-sm text-stone-400">The id and netIndex are permanent (items are disabled, never deleted). New items have no art in game yet (placeholder tile) and cannot be weapons.</p>
      <ItemEditor item={null} owner={!!owner} {...support} />
    </div>
  );
}
