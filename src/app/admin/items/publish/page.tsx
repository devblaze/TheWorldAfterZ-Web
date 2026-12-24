import type { Metadata } from "next";
import Link from "next/link";
import { Notice } from "@/components/ui";
import { publishPreview, serverItemsStatus } from "@/lib/items/admin-view";
import { diffSummary } from "@/lib/items/diff";
import { ownerOrNull, requireAdminPage } from "@/lib/session";
import { PublishButton } from "../CatalogActions";
import { athens, CheckView, DiffView, ServersView, shortHash } from "../CatalogViews";

export const metadata: Metadata = { title: "Publish catalog" };

export const dynamic = "force-dynamic";

/** Publish preview: draft vs live diff and the publish-gate result, then an owner-only confirm. Site admins see it read-only. */
export default async function PublishPage() {
  await requireAdminPage();
  const [p, owner] = await Promise.all([publishPreview(), ownerOrNull()]);
  const servers = await serverItemsStatus(p.latest?.version ?? 0);
  const summary = diffSummary(p.diff);

  return (
    <div className="space-y-6">
      <Link href="/admin/items" className="text-sm underline">← Items</Link>
      <h1 className="text-2xl font-bold uppercase tracking-widest text-amber-500">Publish catalog</h1>
      <p className="text-sm text-stone-400">
        Live: {p.latest ? <>version {p.latest.version} · {shortHash(p.latest.hash)} · {athens(p.latest.publishedAt)}</> : "nothing published (servers use baked items)"}.
        {" "}Draft: {p.itemCount} items · {shortHash(p.draftHash)}.
      </p>
      {!owner && <Notice>Publishing is owner-only. This preview is read-only for you.</Notice>}

      <section className="space-y-2">
        <h2 className="font-semibold uppercase text-stone-400">Draft vs live</h2>
        <DiffView diff={p.diff} emptyText={p.latest ? "The draft equals the live version: nothing to publish." : "No items yet."} />
      </section>
      <section className="space-y-2">
        <h2 className="font-semibold uppercase text-stone-400">Publish checks</h2>
        <CheckView {...p.check} />
      </section>
      {owner && (
        <section className="space-y-2">
          <h2 className="font-semibold uppercase text-stone-400">Confirm</h2>
          <PublishButton draftHash={p.draftHash} summary={summary} disabled={p.upToDate || p.check.errors.length > 0 || !p.itemCount} />
          {p.upToDate && <p className="text-xs text-stone-500">Nothing to publish.</p>}
        </section>
      )}
      <section className="space-y-2">
        <h2 className="font-semibold uppercase text-stone-400">Game servers</h2>
        <ServersView servers={servers} current={p.latest?.version ?? 0} />
      </section>
      <Link href="/admin/items/versions" className="text-sm underline">All versions →</Link>
    </div>
  );
}
