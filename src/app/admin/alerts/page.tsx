import type { Metadata } from "next";
import Link from "next/link";
import { one, type SearchParams } from "@/components/ui";
import { prisma } from "@/lib/db";
import { ALERT_LIST_MAX, listAlerts, unacknowledgedAlertCount } from "@/lib/server-alerts";
import { requireAdminPage } from "@/lib/session";
import { AckButton } from "./AckButton";

export const metadata: Metadata = { title: "Server alerts" };

export const dynamic = "force-dynamic";

const displayTime = (date: Date) => new Intl.DateTimeFormat("en-GB", {
  timeZone: "Europe/Athens", dateStyle: "medium", timeStyle: "short",
}).format(date) + " (Athens)";

export default async function AdminAlerts({ searchParams }: { searchParams: SearchParams }) {
  await requireAdminPage();
  const unacknowledgedOnly = one((await searchParams).filter) === "unacknowledged";
  const [alerts, open] = await Promise.all([listAlerts(prisma, { unacknowledgedOnly }), unacknowledgedAlertCount(prisma)]);
  const link = "hover:text-amber-500 underline";

  return (
    <div className="space-y-6">
      <h1 className="text-2xl font-bold uppercase tracking-widest text-amber-500">Server alerts</h1>
      <p className="text-sm text-stone-400">
        {open} unacknowledged · showing {unacknowledgedOnly ? "unacknowledged" : "all"}, newest first (at most {ALERT_LIST_MAX}) ·{" "}
        {unacknowledgedOnly
          ? <Link className={link} href="/admin/alerts">Show all</Link>
          : <Link className={link} href="/admin/alerts?filter=unacknowledged">Only unacknowledged</Link>}
      </p>
      <div className="overflow-x-auto">
        <table className="w-full text-left text-sm">
          <thead className="text-stone-400">
            <tr><th className="p-2">Server</th><th>Alert</th><th>Received</th><th>Details</th><th>Acknowledged</th></tr>
          </thead>
          <tbody>
            {alerts.map((a) => (
              <tr key={a.id} className="border-t border-stone-800 align-top">
                <td className="p-2">
                  <div className="font-semibold">{a.server.name}</div>
                  <div className="font-mono text-xs text-stone-400">{a.serverId}</div>
                </td>
                <td className="p-2">
                  <div className={a.severity === "critical" ? "font-semibold text-red-400" : ""}>{a.severity} · <span className="font-mono">{a.code}</span></div>
                  <div className="break-words">{a.message}</div>
                </td>
                <td className="p-2 text-stone-400">{displayTime(a.createdAt)}</td>
                <td className="p-2">
                  <dl className="grid grid-cols-[auto_1fr] gap-x-2 font-mono text-xs">
                    {Object.entries((a.payload ?? {}) as Record<string, unknown>).map(([k, v]) => (
                      <div key={k} className="contents"><dt className="text-stone-400">{k}</dt><dd className="break-all">{String(v)}</dd></div>
                    ))}
                  </dl>
                </td>
                <td className="p-2">
                  {a.acknowledgedAt
                    ? <span className="text-stone-400">{displayTime(a.acknowledgedAt)} by {a.acknowledgedBy?.email ?? "deleted user"}</span>
                    : <AckButton id={a.id} />}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
        {!alerts.length && <p className="p-2 text-stone-400">No alerts.</p>}
      </div>
    </div>
  );
}
